//! Bitwarden CLI (`bw`) sarmalayıcısı.
//! - BW_SESSION yalnızca bu süreçte, bellekte tutulur ve alt sürece ortam değişkeniyle verilir.
//! - Parola ve token hiçbir zaman komut satırı argümanı olmaz (süreç listesinde görünürdü).
//! - Arayüze yalnızca kayıt adı/kullanıcı adı döner; sırlar Rust tarafında kalır.

use std::{process::Stdio, time::Duration};

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use zeroize::{Zeroize, Zeroizing};

use crate::{
    error::{Error, Result},
    tr,
};

const TIMEOUT: Duration = Duration::from_secs(60);
const PW_ENV: &str = "HALAT_BW_PASSWORD";

#[derive(Default)]
pub struct Bw {
    session: Option<Zeroizing<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    /// "unauthenticated" | "locked" | "unlocked"
    pub status: String,
    pub server_url: Option<String>,
    pub user_email: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemSummary {
    pub id: String,
    pub name: String,
    pub username: Option<String>,
    /// "login" | "sshKey"
    pub kind: &'static str,
}

pub enum Secret {
    Password { username: Option<String>, password: Zeroizing<String> },
    PrivateKey(Zeroizing<String>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatus {
    status: String,
    server_url: Option<String>,
    user_email: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: u8,
    login: Option<Login>,
    ssh_key: Option<SshKey>,
}

#[derive(Deserialize)]
struct Login {
    username: Option<String>,
    password: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshKey {
    private_key: Option<String>,
}

impl Drop for Login {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

impl Drop for SshKey {
    fn drop(&mut self) {
        self.private_key.zeroize();
    }
}

impl Item {
    fn summary(&self) -> Option<ItemSummary> {
        let kind = match self.kind {
            1 => "login",
            5 => "sshKey",
            _ => return None,
        };
        Some(ItemSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            username: self.login.as_ref().and_then(|l| l.username.clone()),
            kind,
        })
    }

    fn into_secret(mut self) -> Result<Secret> {
        if let Some(key) = self.ssh_key.as_mut().and_then(|k| k.private_key.take()) {
            return Ok(Secret::PrivateKey(Zeroizing::new(key)));
        }
        if let Some(login) = self.login.as_mut() {
            if let Some(pw) = login.password.take() {
                return Ok(Secret::Password { username: login.username.take(), password: Zeroizing::new(pw) });
            }
        }
        Err({
            let name = &self.name;
            Error::msg(tr!(
                "Bitwarden kaydında parola ya da SSH anahtarı yok: {name}",
                "The Bitwarden item has no password or SSH key: {name}"
            ))
        })
    }
}

fn program(configured: &str) -> Result<std::path::PathBuf> {
    let name = if configured.trim().is_empty() { "bw" } else { configured.trim() };
    // which, Windows'ta npm ile gelen bw.cmd dosyasını da bulur.
    which::which(name).map_err(|_| Error::msg(tr!("Bitwarden CLI (bw) bulunamadı", "Bitwarden CLI (bw) was not found")))
}

/// bw'yi çalıştırır. stdin kapalıdır, bu yüzden beklenmedik bir soru süreci asılı bırakmaz.
async fn run(bw_path: &str, args: &[&str], env: &[(&str, &str)]) -> Result<Zeroizing<Vec<u8>>> {
    let mut cmd = Command::new(program(bw_path)?);
    cmd.args(args)
        .env_remove("BW_SESSION")
        .env("BW_NOINTERACTION", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let out = tokio::time::timeout(TIMEOUT, cmd.output())
        .await
        .map_err(|_| Error::msg(tr!("Bitwarden CLI zaman aşımına uğradı", "Bitwarden CLI timed out")))??;
    let stdout = Zeroizing::new(out.stdout);
    if out.status.success() {
        return Ok(stdout);
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("bilinmeyen hata");
    Err(Error::msg(format!("Bitwarden: {}", line.trim())))
}

fn parse<T: for<'a> Deserialize<'a>>(out: &[u8]) -> Result<T> {
    serde_json::from_slice(out)
        .map_err(|_| Error::msg(tr!("Bitwarden CLI çıktısı okunamadı", "Could not read the Bitwarden CLI output")))
}

impl Bw {
    fn session(&self) -> Result<Zeroizing<String>> {
        self.session.clone().ok_or_else(|| {
            Error::msg(tr!(
                "Bitwarden CLI kilitli. Sol alttan kilidini aç.",
                "Bitwarden CLI is locked. Unlock it from the bottom left."
            ))
        })
    }

    fn store(&mut self, out: &[u8]) -> Result<()> {
        let token = std::str::from_utf8(out).unwrap_or("").trim();
        if token.is_empty() || token.contains(char::is_whitespace) {
            return Err(Error::msg(tr!(
                "Bitwarden oturum anahtarı alınamadı",
                "Could not get a Bitwarden session key"
            )));
        }
        self.session = Some(Zeroizing::new(token.to_owned()));
        Ok(())
    }

    /// Yalnızca bellekteki token'ı siler; ağ ya da süreç gerektirmez.
    pub fn forget(&mut self) {
        self.session = None;
    }

    pub async fn status(&mut self, path: &str) -> Status {
        let mut s = Status {
            installed: program(path).is_ok(),
            status: "unauthenticated".into(),
            server_url: None,
            user_email: None,
            error: None,
        };
        if !s.installed {
            return s;
        }
        let session = self.session.clone();
        let env: Vec<(&str, &str)> = session.iter().map(|t| ("BW_SESSION", t.as_str())).collect();
        match run(path, &["status"], &env).await.and_then(|o| parse::<RawStatus>(&o)) {
            Ok(raw) => {
                if raw.status != "unlocked" {
                    self.session = None;
                }
                s.status = raw.status;
                s.server_url = raw.server_url;
                s.user_email = raw.user_email;
            }
            Err(e) => s.error = Some(e.to_string()),
        }
        s
    }

    pub async fn login(&mut self, path: &str, email: &str, password: &str, code: Option<&str>) -> Result<()> {
        let email = email.trim();
        if email.is_empty() || email.starts_with('-') {
            return Err(Error::msg(tr!("Geçerli bir e-posta gir", "Enter a valid email address")));
        }
        let mut args = vec!["login", email, "--passwordenv", PW_ENV, "--raw"];
        if let Some(c) = code.map(str::trim).filter(|c| !c.is_empty()) {
            if !c.chars().all(|ch| ch.is_ascii_digit()) {
                return Err(Error::msg(tr!(
                    "Doğrulama kodu yalnızca rakam olmalı",
                    "The verification code must contain only digits"
                )));
            }
            args.extend(["--method", "0", "--code", c]);
        }
        let out = run(path, &args, &[(PW_ENV, password)]).await?;
        self.store(&out)
    }

    pub async fn unlock(&mut self, path: &str, password: &str) -> Result<()> {
        let out =
            run(path, &["unlock", "--passwordenv", PW_ENV, "--raw"], &[(PW_ENV, password)]).await.map_err(|e| {
                // Bazı bw sürümleri yanlış parolada yalnızca şifre çözme hatası yazar.
                let text = e.to_string().to_lowercase();
                if text.contains("decryption") || text.contains("invalid master password") {
                    Error::msg(tr!("Bitwarden ana parolası yanlış", "Wrong Bitwarden master password"))
                } else {
                    e
                }
            })?;
        self.store(&out)
    }

    pub async fn lock(&mut self, path: &str) -> Result<()> {
        self.forget();
        run(path, &["lock"], &[]).await.map(|_| ())
    }

    pub async fn logout(&mut self, path: &str) -> Result<()> {
        self.forget();
        run(path, &["logout"], &[]).await.map(|_| ())
    }

    pub async fn sync(&self, path: &str) -> Result<()> {
        let t = self.session()?;
        run(path, &["sync"], &[("BW_SESSION", &t)]).await.map(|_| ())
    }

    pub async fn set_server(&self, path: &str, url: &str) -> Result<()> {
        let url = url.trim();
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err(Error::msg(tr!(
                "Sunucu adresi https:// ile başlamalı",
                "The server address must start with https://"
            )));
        }
        run(path, &["config", "server", url], &[]).await.map(|_| ())
    }

    pub async fn search(&self, path: &str, query: &str) -> Result<Vec<ItemSummary>> {
        let t = self.session()?;
        let query = format!("--search={query}");
        let out = run(path, &["list", "items", &query], &[("BW_SESSION", &t)]).await?;
        let items: Vec<Item> = parse(&out)?;
        Ok(items.iter().filter_map(Item::summary).take(50).collect())
    }

    pub async fn secret(&self, path: &str, id: &str) -> Result<Secret> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') || id.starts_with('-') {
            return Err(Error::msg(tr!("Bitwarden kayıt kimliği geçersiz", "Invalid Bitwarden item ID")));
        }
        let t = self.session()?;
        let out = run(path, &["get", "item", id], &[("BW_SESSION", &t)]).await?;
        parse::<Item>(&out)?.into_secret()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_and_ssh_items_are_parsed() {
        let items: Vec<Item> = parse(
            br#"[{"id":"a","name":"db","type":1,"login":{"username":"root","password":"s3cret"}},
                 {"id":"b","name":"key","type":5,"sshKey":{"privateKey":"PEM","publicKey":"x"}},
                 {"id":"c","name":"note","type":2}]"#,
        )
        .unwrap();
        let sums: Vec<_> = items.iter().filter_map(Item::summary).collect();
        assert_eq!(sums.len(), 2);
        assert!(!serde_json::to_string(&sums).unwrap().contains("s3cret"));

        let mut it = items.into_iter();
        match it.next().unwrap().into_secret().unwrap() {
            Secret::Password { username, password } => {
                assert_eq!(username.as_deref(), Some("root"));
                assert_eq!(&*password, "s3cret");
            }
            _ => panic!("parola bekleniyordu"),
        }
        assert!(matches!(it.next().unwrap().into_secret().unwrap(), Secret::PrivateKey(k) if &*k == "PEM"));
        assert!(it.next().unwrap().into_secret().is_err());
    }

    #[test]
    fn token_must_be_a_single_word() {
        let mut bw = Bw::default();
        assert!(bw.store(b"? Master password: [hidden]").is_err());
        assert!(bw.store(b"").is_err());
        bw.store(b"abc==\n").unwrap();
        assert_eq!(bw.session().unwrap().as_str(), "abc==");
        bw.forget();
        assert!(bw.session().is_err());
    }
}
