//! russh istemcisi: sunucu anahtarı kontrolü, kimlik doğrulama, PTY döngüsü.

use std::{borrow::Cow, sync::Arc, time::Duration};

use russh::{
    client::{self, AuthResult, ChannelOpenHandle, Handle, KeyboardInteractiveAuthResponse as Kbd, Msg},
    keys::{
        decode_secret_key, Error as KeyError, HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey,
        PublicKeyOrCertificate,
    },
    Channel, ChannelMsg, ChannelOpenFailure, Disconnect, MethodKind,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    sync::mpsc,
};
use zeroize::Zeroizing;

use crate::{
    agent,
    bw::Secret,
    error::{Error, Result},
    model::{Auth, Host},
    proxy,
    session::{Cmd, Event, Field, Ui},
    tr, tunnel, App,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const ATTEMPTS: usize = 3;
const MAX_HOPS: usize = 8;

pub fn known_key(address: &str, port: u16) -> String {
    format!("{}:{port}", address.trim().to_lowercase())
}

pub struct Client {
    app: Arc<App>,
    ui: Ui,
    target: String,
    /// Uzak tünelde gelen bağlantıların iletileceği yerel adres
    forward_to: Option<(String, u16)>,
    /// Agent iletimi açıksa agent adresi. Yalnızca hedef sunucu için dolu.
    agent: Option<String>,
}

/// Jump host'lar dahil kurulu bağlantı. Son eleman hedef sunucudur.
pub struct Conn {
    chain: Vec<Handle<Client>>,
}

impl Conn {
    pub fn handle(&self) -> &Handle<Client> {
        // `connect` boş zincirle Conn üretmez.
        &self.chain[self.chain.len() - 1]
    }

    pub async fn close(&self) {
        for h in self.chain.iter().rev() {
            let _ = h.disconnect(Disconnect::ByApplication, "", "").await;
        }
    }
}

impl client::Handler for Client {
    type Error = Error;

    async fn check_server_key(&mut self, offered: &PublicKeyOrCertificate) -> Result<bool> {
        let key = offered.public_key();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let known = self.app.vault().data()?.known_hosts.get(&self.target).cloned();

        if let Some(known) = known {
            let trusted = PublicKey::from_openssh(&known).map_err(|_| {
                Error::msg(tr!("Kayıtlı sunucu anahtarı okunamadı", "Could not read the saved host key"))
            })?;
            if trusted.key_data() == key.key_data() {
                return Ok(true);
            }
            let (target, expected) = (&self.target, trusted.fingerprint(HashAlg::Sha256));
            return Err(Error::msg(tr!(
                "SUNUCU ANAHTARI DEĞİŞMİŞ: {target}. Araya girme saldırısı olabilir, bağlantı engellendi. Beklenen: {expected}  Gelen: {fingerprint}. Sunucu yeniden kurulduysa, sunucu düzenleme ekranından kayıtlı anahtarı unut.",
                "HOST KEY CHANGED: {target}. This could be a man-in-the-middle attack, so the connection was blocked. Expected: {expected}  Received: {fingerprint}. If the server was reinstalled, forget its saved key in the host editor."
            )));
        }

        let algorithm = key.algorithm().to_string();
        if !self.ui.confirm_host_key(self.target.clone(), algorithm, fingerprint).await {
            return Err(Error::msg(tr!("Sunucu anahtarı onaylanmadı", "The host key was not accepted")));
        }
        let line = PublicKey::new(key.key_data().clone(), "")
            .to_openssh()
            .map_err(|_| Error::msg(tr!("Sunucu anahtarı kaydedilemedi", "Could not save the host key")))?;
        let target = self.target.clone();
        self.app.vault().update(|d| {
            d.known_hosts.insert(target, line);
            Ok(())
        })?;
        Ok(true)
    }

    /// Sunucudaki `ssh` komutu anahtar isteyince yerel agent'a iletilir. İstemediysek reddedilir.
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        let Some(socket) = self.agent.clone() else {
            reply.reject(ChannelOpenFailure::AdministrativelyProhibited).await;
            return Ok(());
        };
        tokio::spawn(async move {
            match agent::raw(&socket).await {
                Ok(mut agent) => {
                    reply.accept().await;
                    let mut stream = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut agent).await;
                }
                Err(_) => reply.reject(ChannelOpenFailure::ConnectFailed).await,
            }
        });
        Ok(())
    }

    /// Yalnızca istediğimiz uzak tünelin bağlantıları kabul edilir.
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        _connected_address: &str,
        _connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        let Some((host, port)) = self.forward_to.clone() else {
            reply.reject(ChannelOpenFailure::AdministrativelyProhibited).await;
            return Ok(());
        };
        tokio::spawn(async move {
            match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host.as_str(), port))).await {
                Ok(Ok(tcp)) => {
                    reply.accept().await;
                    tunnel::pump(channel, tcp).await;
                }
                _ => reply.reject(ChannelOpenFailure::ConnectFailed).await,
            }
        });
        Ok(())
    }
}

/// Oturumun tüm ömrü: bağlan, doğrula, kabuğu çalıştır, kapanışı bildir.
pub async fn run(
    app: Arc<App>,
    id: u32,
    host: Host,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    ui: Ui,
    mut size: (u16, u16),
) {
    let result = async {
        let Some(conn) = connect(&app, &host, &ui, None, &mut rx, &mut size).await? else {
            return Ok(None);
        };
        let conn = Arc::new(conn);
        app.sessions.set_conn(id, conn.clone());
        let result = shell(&conn, rx, &ui, size, &host).await;
        conn.close().await;
        result
    }
    .await;

    ui.closed(match result {
        Ok(reason) => reason,
        Err(e) => Some(e.to_string()),
    });
}

/// Bağlanırken kapatma isteğini de dinler. Kullanıcı vazgeçerse `None` döner.
pub async fn connect(
    app: &Arc<App>,
    host: &Host,
    ui: &Ui,
    forward_to: Option<(String, u16)>,
    rx: &mut mpsc::UnboundedReceiver<Cmd>,
    size: &mut (u16, u16),
) -> Result<Option<Conn>> {
    let work = establish(app, host, ui, forward_to);
    tokio::pin!(work);
    loop {
        tokio::select! {
            r = &mut work => return r.map(Some),
            cmd = rx.recv() => match cmd {
                Some(Cmd::Resize(c, r)) => *size = (c, r),
                Some(Cmd::Data(_)) => {}
                Some(Cmd::Close) | None => return Ok(None),
            },
        }
    }
}

/// Hedeften geriye doğru jump host zincirini çıkarır: [ilk atlama, ..., hedef]
pub fn route(hosts: &[Host], target: &Host) -> Result<Vec<Host>> {
    let mut path = vec![target.clone()];
    while let Some(id) = path.last().map(|h| h.jump_host.clone()).filter(|id| !id.is_empty()) {
        if path.iter().any(|h| h.id == id) || path.len() >= MAX_HOPS {
            return Err(Error::msg(tr!(
                "Jump host zinciri kendine dönüyor",
                "The jump host chain loops back on itself"
            )));
        }
        let hop = hosts.iter().find(|h| h.id == id).cloned();
        path.push(hop.ok_or_else(|| {
            Error::msg(tr!(
                "Seçili jump host silinmiş. Sunucuyu düzenle.",
                "The jump host was deleted. Edit this host."
            ))
        })?);
    }
    path.reverse();
    Ok(path)
}

async fn establish(app: &Arc<App>, host: &Host, ui: &Ui, mut forward_to: Option<(String, u16)>) -> Result<Conn> {
    let (path, settings) = {
        let vault = app.vault();
        let data = vault.data()?;
        (route(&data.hosts, host)?, data.settings.clone())
    };
    let last = path.len() - 1;
    // Vekil yalnızca ilk sunucuya bağlanırken kullanılır; sonrası SSH içinden gider.
    let first = &path[0];
    let proxy = proxy::parse(if first.proxy.trim().is_empty() { &settings.proxy } else { &first.proxy })?;
    let mut conn = Conn { chain: vec![] };
    for (i, hop) in path.iter().enumerate() {
        let mut ui = ui.clone();
        if last > 0 {
            ui.context = hop.name.clone();
        }
        let target = known_key(&hop.address, hop.port);
        let name = if last > 0 { format!("{} ({}/{})", hop.name, i + 1, last + 1) } else { target.clone() };
        ui.status(tr!("Bağlanılıyor: {name}", "Connecting: {name}"));
        let forward = if i == last { forward_to.take() } else { None };
        let agent = (i == last && hop.forward_agent).then(|| settings.agent_socket.clone());
        let client = Client { app: app.clone(), ui: ui.clone(), target: target.clone(), forward_to: forward, agent };

        let timed_out =
            || Error::msg(tr!("{target} yanıt vermedi (zaman aşımı)", "{target} did not respond (timed out)"));
        let failed =
            |e: String| Error::msg(tr!("{target} adresine bağlanılamadı: {e}", "Could not connect to {target}: {e}"));
        let address = hop.address.trim();
        let mut handle = match conn.chain.last() {
            None => {
                let socket = proxy::connect(proxy.as_ref(), address, hop.port).await?;
                handshake(app, hop, socket, client).await?
            }
            Some(via) => {
                let open = via.channel_open_direct_tcpip(address, hop.port.into(), "127.0.0.1", 0);
                let channel = tokio::time::timeout(CONNECT_TIMEOUT, open)
                    .await
                    .map_err(|_| timed_out())?
                    .map_err(|e| failed(e.to_string()))?;
                handshake(app, hop, channel.into_stream(), client).await?
            }
        };
        ui.status(tr!("Kimlik doğrulanıyor: {name}", "Authenticating: {name}"));
        if let Err(e) = authenticate(&mut handle, app, hop, &ui).await {
            // Zincirde hatanın hangi sunucuya ait olduğu belli olsun.
            return Err(if last > 0 { Error::msg(format!("{}: {e}", hop.name)) } else { e });
        }
        conn.chain.push(handle);
    }
    Ok(conn)
}

async fn handshake<S>(app: &Arc<App>, host: &Host, stream: S, client: Client) -> Result<Handle<Client>>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (known, default_keepalive) = {
        let vault = app.vault();
        let data = vault.data()?;
        (data.known_hosts.get(&client.target).cloned(), data.settings.keepalive_secs)
    };
    let keepalive = host.keepalive_secs.unwrap_or(default_keepalive);
    let mut config = client::Config {
        keepalive_interval: (keepalive > 0).then(|| Duration::from_secs(keepalive.into())),
        ..Default::default()
    };
    // Kayıtlı anahtarın algoritmasını öne al: sunucu yeni tür anahtar eklerse yanlış alarm olmasın.
    if let Some(alg) = known.and_then(|k| PublicKey::from_openssh(&k).ok()).map(|k| k.algorithm()) {
        let mut keys = config.preferred.key.to_vec();
        // RSA'nın imza türleri (sha2-512/256) aynı anahtarı kullanır.
        keys.sort_by_key(|k| !(*k == alg || (k.clone().is_rsa() && alg.clone().is_rsa())));
        config.preferred.key = Cow::Owned(keys);
    }
    client::connect_stream(Arc::new(config), stream, client).await
}

async fn authenticate(h: &mut Handle<Client>, app: &Arc<App>, host: &Host, ui: &Ui) -> Result<()> {
    let user = host.user.trim().to_owned();
    let need_user = || Error::msg(tr!("Kullanıcı adı boş", "The username is empty"));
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
            let pem = Zeroizing::new(tokio::fs::read_to_string(path).await.map_err(|e| {
                Error::msg(tr!("Anahtar dosyası okunamadı ({path}): {e}", "Could not read the key file ({path}): {e}"))
            })?);
            let key = decode_key(&pem, path, ui).await?;
            // OpenSSH gibi: anahtarın yanında sertifika varsa (id_ed25519-cert.pub) onunla giriş yapılır.
            let cert_path = format!("{path}-cert.pub");
            let r = if std::path::Path::new(&cert_path).exists() {
                let cert = russh::keys::load_openssh_certificate(&cert_path).map_err(|e| {
                    Error::msg(tr!(
                        "Sertifika okunamadı ({cert_path}): {e}",
                        "Could not read the certificate ({cert_path}): {e}"
                    ))
                })?;
                ui.status(tr!("Sertifikayla kimlik doğrulanıyor", "Authenticating with certificate"));
                let hash = rsa_hash(h, key.algorithm().is_rsa()).await?;
                h.authenticate_openssh_cert(&user, PrivateKeyWithHashAlg::new(Arc::new(key), hash), cert).await?
            } else {
                with_key(h, &user, key).await?
            };
            finish(h, &user, r, None, ui).await
        }
        Auth::Bitwarden { item_id, item_name } => {
            ui.status(tr!("Bitwarden kaydı okunuyor: {item_name}", "Reading Bitwarden item: {item_name}"));
            let path = app.vault().data()?.settings.bw_path.clone();
            let secret = app.bw.lock().await.secret(&path, item_id).await?;
            ui.status(tr!("Kimlik doğrulanıyor", "Authenticating"));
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
            let mut last = Error::msg(tr!("Parola kabul edilmedi", "The password was not accepted"));
            for n in 0..ATTEMPTS {
                let address = &host.address;
                let title = if n == 0 {
                    format!("{user}@{address}")
                } else {
                    tr!(
                        "Parola kabul edilmedi, yeniden dene: {user}@{address}",
                        "Password not accepted, try again: {user}@{address}"
                    )
                };
                let pw = ui.ask_secret(title, &tr!("Parola", "Password")).await?;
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
        other => {
            return other.map_err(|e| {
                Error::msg(tr!("Anahtar çözümlenemedi ({name}): {e}", "Could not parse the key ({name}): {e}"))
            })
        }
    }
    for _ in 0..ATTEMPTS {
        let pass = ui
            .ask_secret(tr!("Şifreli anahtar: {name}", "Encrypted key: {name}"), &tr!("Anahtar parolası", "Passphrase"))
            .await?;
        if let Ok(key) = decode_secret_key(pem, Some(&pass)) {
            return Ok(key);
        }
    }
    Err(Error::msg(tr!("Anahtar parolası yanlış", "Wrong key passphrase")))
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
    ui.status(tr!("SSH agent anahtarları alınıyor", "Loading SSH agent keys"));
    let mut agent = agent::connect(&socket).await?;
    let mut ids = agent.request_identities().await?;
    if let Some(fp) = wanted.filter(|f| !f.is_empty()) {
        ids.retain(|id| agent::fingerprint(id) == fp);
        if ids.is_empty() {
            return Err(Error::msg(tr!(
                "Seçilen anahtar agent'ta yok. Bitwarden kilitli olabilir.",
                "The selected key is not in the agent. Bitwarden may be locked."
            )));
        }
    }
    let mut last = None;
    for id in ids {
        let key = id.public_key().into_owned();
        let name = if id.comment().is_empty() { agent::fingerprint(&id) } else { id.comment().to_owned() };
        ui.status(tr!("Agent onayı bekleniyor: {name}", "Waiting for agent approval: {name}"));
        let hash = rsa_hash(h, key.algorithm().is_rsa()).await?;
        match h.authenticate_publickey_with(user, key, hash, &mut agent).await {
            Ok(r @ (AuthResult::Success | AuthResult::Failure { partial_success: true, .. })) => return Ok(r),
            Ok(r) => last = Some(r),
            Err(e) => {
                return Err(Error::msg(tr!(
                    "Agent imza vermedi ({name}): {e}",
                    "The agent refused to sign ({name}): {e}"
                )))
            }
        }
        if h.is_closed() {
            return Err(Error::msg(tr!(
                "Sunucu çok fazla anahtar denemesi nedeniyle bağlantıyı kapattı. Sunucu ayarından tek bir agent anahtarı seç.",
                "The server closed the connection after too many key attempts. Choose one agent key in the host settings."
            )));
        }
    }
    last.ok_or_else(|| {
        Error::msg(tr!(
            "SSH agent'ta anahtar yok. Bitwarden kilitli olabilir.",
            "The SSH agent has no keys. Bitwarden may be locked."
        ))
    })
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
        let pw = ui
            .ask_secret(
                tr!("Sunucu ek olarak parola istiyor", "The server also requires a password"),
                &tr!("Parola", "Password"),
            )
            .await?;
        if h.authenticate_password(user, pw.as_str()).await?.success() {
            return Ok(());
        }
    }
    let methods: Vec<String> = remaining_methods.iter().map(|m| <&str>::from(m).to_owned()).collect();
    let methods = methods.join(", ");
    Err(Error::msg(tr!(
        "Kimlik doğrulama reddedildi. Sunucunun kabul ettikleri: {methods}",
        "Authentication was rejected. The server accepts: {methods}"
    )))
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
            Kbd::Failure { .. } => {
                return Err(Error::msg(tr!("Kimlik doğrulama reddedildi", "Authentication was rejected")))
            }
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
            let title = if title.is_empty() {
                tr!("Sunucu doğrulama istiyor", "The server requests verification")
            } else {
                title.join(" · ")
            };
            let fields = prompts.iter().map(|p| Field { label: p.prompt.clone(), echo: p.echo }).collect();
            ui.ask(title, fields).await?.iter().map(|a| a.to_string()).collect()
        };
        step = h.authenticate_keyboard_interactive_respond(answers).await?;
    }
}

async fn shell(
    conn: &Conn,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    ui: &Ui,
    (cols, rows): (u16, u16),
    host: &Host,
) -> Result<Option<String>> {
    let startup = host.startup.as_str();
    let mut ch = conn.handle().channel_open_session().await?;
    if host.forward_agent {
        ch.agent_forward(false).await?;
    }
    ch.request_pty(true, "xterm-256color", cols.into(), rows.into(), 0, 0, &[]).await?;
    ch.request_shell(true).await?;
    let _ = ui.events.send(Event::Connected);
    if !startup.trim().is_empty() {
        ch.data_bytes(format!("{}\r", startup.trim_end()).into_bytes()).await?;
    }

    let mut ended = false;
    loop {
        tokio::select! {
            // Arayüz geride kaldıysa kanaldan okuma; SSH penceresi sunucuyu yavaşlatır.
            msg = async { ui.flow.ready().await; ch.wait().await } => match msg {
                Some(ChannelMsg::Data { data }) => ui.output(&data),
                Some(ChannelMsg::ExtendedData { data, .. }) => ui.output(&data),
                Some(ChannelMsg::Failure) => return Err(Error::msg(tr!("Sunucu terminal açmayı reddetti", "The server refused to open a terminal"))),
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
    Ok((!ended).then(|| tr!("Bağlantı koptu", "Connection lost")))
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

    /// russh özellikleri bir güncellemede düşerse eski sunuculara bağlanılamaz; bunu yakala.
    #[test]
    fn legacy_and_modern_algorithms_are_compiled_in() {
        let p = russh::Preferred::default();
        let names = |v: &[_]| v.iter().map(|x: &russh::kex::Name| x.as_ref().to_owned()).collect::<Vec<_>>();
        let kex = names(&p.kex);
        for k in ["curve25519-sha256", "mlkem768x25519-sha256", "diffie-hellman-group14-sha256"] {
            assert!(kex.iter().any(|x| x == k), "{k} yok: {kex:?}");
        }
        let ciphers: Vec<String> = p.cipher.iter().map(|c| c.as_ref().to_owned()).collect();
        for c in ["chacha20-poly1305@openssh.com", "aes256-gcm@openssh.com", "aes256-ctr", "aes128-ctr"] {
            assert!(ciphers.iter().any(|x| x == c), "{c} yok: {ciphers:?}");
        }
        let keys: Vec<String> = p.key.iter().map(|k| k.to_string()).collect();
        for k in ["ssh-ed25519", "ecdsa-sha2-nistp256", "rsa-sha2-512"] {
            assert!(keys.iter().any(|x| x == k), "{k} yok: {keys:?}");
        }
    }

    #[test]
    fn known_hosts_key_is_normalized() {
        assert_eq!(known_key(" Bastion.LAB ", 2222), "bastion.lab:2222");
    }

    fn hop(id: &str, jump: &str) -> Host {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "address": id, "port": 22, "user": "u",
            "auth": {"kind": "password"}, "jumpHost": jump
        }))
        .unwrap()
    }

    #[test]
    fn jump_route_is_ordered_and_loops_are_rejected() {
        let hosts = [hop("a", ""), hop("b", "a"), hop("c", "b"), hop("x", "y"), hop("y", "x"), hop("z", "yok")];
        let ids = |i: usize| route(&hosts, &hosts[i]).map(|r| r.iter().map(|h| h.id.clone()).collect::<Vec<_>>());
        assert_eq!(ids(2).unwrap(), ["a", "b", "c"]);
        assert_eq!(ids(0).unwrap(), ["a"]);
        assert!(ids(3).is_err());
        assert!(ids(5).is_err());
    }
}
