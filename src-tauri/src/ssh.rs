//! russh istemcisi: sunucu anahtarı kontrolü, kimlik doğrulama, PTY döngüsü.

use std::{borrow::Cow, sync::Arc, time::Duration};

use russh::{
    client::{self, AuthResult, Handle, KeyboardInteractiveAuthResponse as Kbd},
    keys::{decode_secret_key, Error as KeyError, HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate},
    ChannelMsg, Disconnect, MethodKind,
};
use tokio::{net::TcpStream, sync::mpsc};
use zeroize::Zeroizing;

use crate::{
    agent,
    bw::Secret,
    error::{Error, Result},
    model::{Auth, Host},
    session::{Cmd, Event, Field, Ui},
    App,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const ATTEMPTS: usize = 3;

pub fn known_key(address: &str, port: u16) -> String {
    format!("{}:{port}", address.trim().to_lowercase())
}

struct Client {
    app: Arc<App>,
    ui: Ui,
    target: String,
}

impl client::Handler for Client {
    type Error = Error;

    async fn check_server_key(&mut self, offered: &PublicKeyOrCertificate) -> Result<bool> {
        let key = offered.public_key();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let known = self.app.vault().data()?.known_hosts.get(&self.target).cloned();

        if let Some(known) = known {
            let trusted = PublicKey::from_openssh(&known)
                .map_err(|_| Error::msg("Kayıtlı sunucu anahtarı okunamadı"))?;
            if trusted.key_data() == key.key_data() {
                return Ok(true);
            }
            return Err(Error::msg(format!(
                "SUNUCU ANAHTARI DEĞİŞMİŞ: {}. Araya girme saldırısı olabilir, bağlantı engellendi. \
                 Beklenen: {}  Gelen: {fingerprint}. Sunucu yeniden kurulduysa, sunucu düzenleme \
                 ekranından kayıtlı anahtarı unut.",
                self.target,
                trusted.fingerprint(HashAlg::Sha256)
            )));
        }

        let algorithm = key.algorithm().to_string();
        if !self.ui.confirm_host_key(self.target.clone(), algorithm, fingerprint).await {
            return Err(Error::msg("Sunucu anahtarı onaylanmadı"));
        }
        let line = PublicKey::new(key.key_data().clone(), "")
            .to_openssh()
            .map_err(|_| Error::msg("Sunucu anahtarı kaydedilemedi"))?;
        let target = self.target.clone();
        self.app.vault().update(|d| {
            d.known_hosts.insert(target, line);
            Ok(())
        })?;
        Ok(true)
    }
}

/// Oturumun tüm ömrü: bağlan, doğrula, kabuğu çalıştır, kapanışı bildir.
pub async fn run(
    app: Arc<App>,
    host: Host,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    ui: Ui,
    mut size: (u16, u16),
) {
    let result = async {
        let handle = {
            let work = establish(&app, &host, &ui);
            tokio::pin!(work);
            loop {
                tokio::select! {
                    r = &mut work => break r?,
                    cmd = rx.recv() => match cmd {
                        Some(Cmd::Resize(c, r)) => size = (c, r),
                        Some(Cmd::Data(_)) => {}
                        Some(Cmd::Close) | None => return Ok(None),
                    },
                }
            }
        };
        shell(&handle, rx, &ui, size).await
    }
    .await;

    ui.closed(match result {
        Ok(reason) => reason,
        Err(e) => Some(e.to_string()),
    });
}

async fn establish(app: &Arc<App>, host: &Host, ui: &Ui) -> Result<Handle<Client>> {
    let target = known_key(&host.address, host.port);
    ui.status(format!("{target} adresine bağlanılıyor"));

    let socket = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host.address.trim(), host.port)))
        .await
        .map_err(|_| Error::msg(format!("{target} yanıt vermedi (zaman aşımı)")))?
        .map_err(|e| Error::msg(format!("{target} adresine bağlanılamadı: {e}")))?;
    let _ = socket.set_nodelay(true);

    let mut config = client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        ..Default::default()
    };
    // Kayıtlı anahtarın algoritmasını öne al: sunucu yeni tür anahtar eklerse yanlış alarm olmasın.
    let known = app.vault().data()?.known_hosts.get(&target).cloned();
    if let Some(alg) = known.and_then(|k| PublicKey::from_openssh(&k).ok()).map(|k| k.algorithm()) {
        let mut keys = config.preferred.key.to_vec();
        // RSA'nın imza türleri (sha2-512/256) aynı anahtarı kullanır.
        keys.sort_by_key(|k| !(*k == alg || (k.clone().is_rsa() && alg.clone().is_rsa())));
        config.preferred.key = Cow::Owned(keys);
    }

    let client = Client { app: app.clone(), ui: ui.clone(), target };
    let mut handle = client::connect_stream(Arc::new(config), socket, client).await?;
    ui.status("Kimlik doğrulanıyor");
    authenticate(&mut handle, app, host, ui).await?;
    Ok(handle)
}

async fn authenticate(h: &mut Handle<Client>, app: &Arc<App>, host: &Host, ui: &Ui) -> Result<()> {
    let user = host.user.trim().to_owned();
    let need_user = || Error::msg("Kullanıcı adı boş");
    match &host.auth {
        Auth::Agent { fingerprint } => {
            if user.is_empty() {
                return Err(need_user());
            }
            let r = with_agent(h, app, &user, fingerprint.as_deref(), ui).await?;
            finish(h, &user, r, None, ui).await
        }
        Auth::KeyFile { path } => {
            if user.is_empty() {
                return Err(need_user());
            }
            let pem = Zeroizing::new(
                tokio::fs::read_to_string(path)
                    .await
                    .map_err(|e| Error::msg(format!("Anahtar dosyası okunamadı ({path}): {e}")))?,
            );
            let key = decode_key(&pem, path, ui).await?;
            let r = with_key(h, &user, key).await?;
            finish(h, &user, r, None, ui).await
        }
        Auth::Bitwarden { item_id, item_name } => {
            ui.status(format!("Bitwarden kaydı okunuyor: {item_name}"));
            let path = app.vault().data()?.settings.bw_path.clone();
            let secret = app.bw.lock().await.secret(&path, item_id).await?;
            ui.status("Kimlik doğrulanıyor");
            match secret {
                Secret::PrivateKey(pem) => {
                    if user.is_empty() {
                        return Err(need_user());
                    }
                    let key = decode_key(&pem, item_name, ui).await?;
                    let r = with_key(h, &user, key).await?;
                    finish(h, &user, r, None, ui).await
                }
                Secret::Password { username, password } => {
                    let user = if user.is_empty() { username.ok_or_else(need_user)? } else { user };
                    let r = h.authenticate_password(&user, password.as_str()).await?;
                    finish(h, &user, r, Some(password), ui).await
                }
            }
        }
        Auth::Password => {
            if user.is_empty() {
                return Err(need_user());
            }
            let mut last = Error::msg("Parola kabul edilmedi");
            for n in 0..ATTEMPTS {
                let title = if n == 0 {
                    format!("{user}@{}", host.address)
                } else {
                    format!("Parola kabul edilmedi, yeniden dene: {user}@{}", host.address)
                };
                let pw = ui.ask_secret(title, "Parola").await?;
                let r = h.authenticate_password(&user, pw.as_str()).await?;
                match finish(h, &user, r, Some(pw), ui).await {
                    Err(e) if !h.is_closed() && matches!(e, Error::Msg(_)) => last = e,
                    other => return other,
                }
            }
            Err(last)
        }
    }
}

async fn decode_key(pem: &str, name: &str, ui: &Ui) -> Result<PrivateKey> {
    match decode_secret_key(pem, None) {
        Err(KeyError::KeyIsEncrypted) => {}
        other => return other.map_err(|e| Error::msg(format!("Anahtar çözümlenemedi ({name}): {e}"))),
    }
    for _ in 0..ATTEMPTS {
        let pass = ui.ask_secret(format!("Şifreli anahtar: {name}"), "Anahtar parolası").await?;
        if let Ok(key) = decode_secret_key(pem, Some(&pass)) {
            return Ok(key);
        }
    }
    Err(Error::msg("Anahtar parolası yanlış"))
}

async fn rsa_hash(h: &Handle<Client>, is_rsa: bool) -> Result<Option<HashAlg>> {
    if !is_rsa {
        return Ok(None);
    }
    // Sunucu bildirmezse SHA-1 yerine SHA-512 kullan.
    Ok(h.best_supported_rsa_hash().await?.unwrap_or(Some(HashAlg::Sha512)))
}

async fn with_key(h: &mut Handle<Client>, user: &str, key: PrivateKey) -> Result<AuthResult> {
    let hash = rsa_hash(h, key.algorithm().is_rsa()).await?;
    Ok(h.authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await?)
}

async fn with_agent(
    h: &mut Handle<Client>,
    app: &Arc<App>,
    user: &str,
    wanted: Option<&str>,
    ui: &Ui,
) -> Result<AuthResult> {
    let socket = app.vault().data()?.settings.agent_socket.clone();
    ui.status("SSH agent anahtarları alınıyor");
    let mut agent = agent::connect(&socket).await?;
    let mut ids = agent.request_identities().await?;
    if let Some(fp) = wanted.filter(|f| !f.is_empty()) {
        ids.retain(|id| agent::fingerprint(id) == fp);
        if ids.is_empty() {
            return Err(Error::msg("Seçilen anahtar agent'ta yok. Bitwarden kilitli olabilir."));
        }
    }
    let mut last = None;
    for id in ids {
        let key = id.public_key().into_owned();
        let name = if id.comment().is_empty() { agent::fingerprint(&id) } else { id.comment().to_owned() };
        ui.status(format!("Agent onayı bekleniyor: {name}"));
        let hash = rsa_hash(h, key.algorithm().is_rsa()).await?;
        match h.authenticate_publickey_with(user, key, hash, &mut agent).await {
            Ok(r @ (AuthResult::Success | AuthResult::Failure { partial_success: true, .. })) => return Ok(r),
            Ok(r) => last = Some(r),
            Err(e) => return Err(Error::msg(format!("Agent imza vermedi ({name}): {e}"))),
        }
        if h.is_closed() {
            return Err(Error::msg(
                "Sunucu çok fazla anahtar denemesi nedeniyle bağlantıyı kapattı. Sunucu ayarından tek bir agent anahtarı seç.",
            ));
        }
    }
    last.ok_or_else(|| Error::msg("SSH agent'ta anahtar yok. Bitwarden kilitli olabilir."))
}

/// İlk yöntem yetmediyse (2FA ya da yalnızca keyboard-interactive kabul eden sunucu) devam eder.
async fn finish(
    h: &mut Handle<Client>,
    user: &str,
    first: AuthResult,
    password: Option<Zeroizing<String>>,
    ui: &Ui,
) -> Result<()> {
    let AuthResult::Failure { remaining_methods, partial_success } = first else {
        return Ok(());
    };
    let offers = |m: MethodKind| remaining_methods.contains(&m);

    if offers(MethodKind::KeyboardInteractive) && (partial_success || password.is_some()) {
        // Parola ilk adımda kabul edildiyse tekrar gönderme.
        return interactive(h, user, password.filter(|_| !partial_success), ui).await;
    }
    if partial_success && offers(MethodKind::Password) {
        let pw = ui.ask_secret("Sunucu ek olarak parola istiyor", "Parola").await?;
        if h.authenticate_password(user, pw.as_str()).await?.success() {
            return Ok(());
        }
    }
    let methods: Vec<String> = remaining_methods.iter().map(|m| <&str>::from(m).to_owned()).collect();
    Err(Error::msg(format!("Kimlik doğrulama reddedildi. Sunucunun kabul ettikleri: {}", methods.join(", "))))
}

/// Kayıtlı parola yalnızca gerçekten parola soran tek gizli alana yazılır; OTP alanına asla.
fn is_password_prompt(label: &str, echo: bool) -> bool {
    let l = label.to_lowercase();
    !echo && (l.contains("password") || l.contains("parola")) && !l.contains("one-time") && !l.contains("otp")
}

async fn interactive(
    h: &mut Handle<Client>,
    user: &str,
    mut password: Option<Zeroizing<String>>,
    ui: &Ui,
) -> Result<()> {
    let mut step = h.authenticate_keyboard_interactive_start(user, None).await?;
    loop {
        let (name, instructions, prompts) = match step {
            Kbd::Success => return Ok(()),
            Kbd::Failure { .. } => return Err(Error::msg("Kimlik doğrulama reddedildi")),
            Kbd::InfoRequest { name, instructions, prompts } => (name, instructions, prompts),
        };
        let auto = match prompts.as_slice() {
            [p] if is_password_prompt(&p.prompt, p.echo) => password.take(),
            _ => None,
        };
        let answers = if prompts.is_empty() {
            vec![]
        } else if let Some(pw) = auto {
            vec![pw.to_string()]
        } else {
            let title = [name.trim(), instructions.trim()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>();
            let title = if title.is_empty() { "Sunucu doğrulama istiyor".into() } else { title.join(" · ") };
            let fields = prompts.iter().map(|p| Field { label: p.prompt.clone(), echo: p.echo }).collect();
            ui.ask(title, fields).await?.iter().map(|a| a.to_string()).collect()
        };
        step = h.authenticate_keyboard_interactive_respond(answers).await?;
    }
}

async fn shell(
    handle: &Handle<Client>,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    ui: &Ui,
    (cols, rows): (u16, u16),
) -> Result<Option<String>> {
    let mut ch = handle.channel_open_session().await?;
    ch.request_pty(true, "xterm-256color", cols.into(), rows.into(), 0, 0, &[]).await?;
    ch.request_shell(true).await?;
    let _ = ui.events.send(Event::Connected);

    let mut ended = false;
    loop {
        tokio::select! {
            // Arayüz geride kaldıysa kanaldan okuma; SSH penceresi sunucuyu yavaşlatır.
            msg = async { ui.flow.ready().await; ch.wait().await } => match msg {
                Some(ChannelMsg::Data { data }) => ui.output(&data),
                Some(ChannelMsg::ExtendedData { data, .. }) => ui.output(&data),
                Some(ChannelMsg::Failure) => return Err(Error::msg("Sunucu terminal açmayı reddetti")),
                Some(ChannelMsg::ExitStatus { .. } | ChannelMsg::ExitSignal { .. }) => ended = true,
                Some(ChannelMsg::Close) => { ended = true; break }
                None => break,
                _ => {}
            },
            cmd = rx.recv() => match cmd {
                Some(Cmd::Data(d)) => ch.data_bytes(d).await?,
                Some(Cmd::Resize(c, r)) => ch.window_change(c.into(), r.into(), 0, 0).await?,
                Some(Cmd::Close) | None => { ended = true; break }
            },
        }
    }
    let _ = handle.disconnect(Disconnect::ByApplication, "", "").await;
    Ok((!ended).then(|| "Bağlantı koptu".to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_password_never_goes_to_otp() {
        assert!(is_password_prompt("Password: ", false));
        assert!(is_password_prompt("(root@db) Password:", false));
        assert!(!is_password_prompt("Verification code: ", false));
        assert!(!is_password_prompt("One-time password: ", false));
        assert!(!is_password_prompt("OTP password", false));
        assert!(!is_password_prompt("Password: ", true));
    }

    #[test]
    fn known_hosts_key_is_normalized() {
        assert_eq!(known_key(" Bastion.LAB ", 2222), "bastion.lab:2222");
    }
}
