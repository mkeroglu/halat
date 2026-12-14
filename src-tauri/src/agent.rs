//! SSH agent bağlantısı. Özel anahtar agent'ta kalır; Halat yalnızca imza ister.
//! Sıra: ayardaki adres -> Bitwarden'ın bilinen adresleri -> sistem agent'ı.

use std::time::Duration;

use russh::keys::{
    agent::{
        client::{AgentClient, AgentStream},
        AgentIdentity,
    },
    HashAlg,
};
use serde::Serialize;

use crate::{
    error::{Error, Result},
    tr,
};

pub type Client = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

#[derive(Clone, Serialize)]
pub struct Endpoint {
    pub path: String,
    /// "custom" | "bitwarden" | "system"
    pub source: &'static str,
}

#[derive(Serialize)]
pub struct KeyInfo {
    /// OpenSSH açık anahtar satırı (sunucuya eklemek için)
    pub public: String,
    pub comment: String,
    pub algorithm: String,
    pub fingerprint: String,
}

#[derive(Serialize)]
pub struct Status {
    pub endpoint: Option<Endpoint>,
    pub keys: Vec<KeyInfo>,
    pub error: Option<String>,
}

#[cfg(unix)]
fn discover() -> Option<Endpoint> {
    // Deb/rpm/AppImage, Flatpak, Snap ve macOS App Store kurulumlarının soket yolları
    const BITWARDEN: [&str; 4] = [
        ".bitwarden-ssh-agent.sock",
        ".var/app/com.bitwarden.desktop/data/.bitwarden-ssh-agent.sock",
        "snap/bitwarden/current/.bitwarden-ssh-agent.sock",
        "Library/Containers/com.bitwarden.desktop/Data/.bitwarden-ssh-agent.sock",
    ];
    if let Some(home) = std::env::var_os("HOME") {
        for rel in BITWARDEN {
            let p = std::path::Path::new(&home).join(rel);
            if p.exists() {
                return Some(Endpoint { path: p.to_string_lossy().into_owned(), source: "bitwarden" });
            }
        }
    }
    let path = std::env::var("SSH_AUTH_SOCK").ok().filter(|p| !p.is_empty())?;
    let source = if path.contains("bitwarden") { "bitwarden" } else { "system" };
    Some(Endpoint { path, source })
}

#[cfg(windows)]
fn discover() -> Option<Endpoint> {
    // Bitwarden, Windows'ta OpenSSH agent'ın standart boru adını kullanır;
    // hangisinin dinlediği addan anlaşılamaz.
    Some(Endpoint { path: r"\\.\pipe\openssh-ssh-agent".into(), source: "system" })
}

pub fn endpoint(custom: &str) -> Option<Endpoint> {
    let custom = custom.trim();
    if custom.is_empty() {
        return discover();
    }
    Some(Endpoint { path: custom.into(), source: "custom" })
}

pub async fn connect(custom: &str) -> Result<Client> {
    let ep = endpoint(custom).ok_or_else(|| {
        Error::msg(tr!(
            "SSH agent bulunamadı. Bitwarden'da Ayarlar > SSH Agent seçeneğini aç.",
            "No SSH agent found. In Bitwarden, turn on Settings > Enable SSH agent."
        ))
    })?;
    #[cfg(unix)]
    let client = AgentClient::connect_uds(&ep.path).await;
    #[cfg(windows)]
    let client = AgentClient::connect_named_pipe(&ep.path).await;
    client.map(|c| c.dynamic()).map_err(|e| {
        let path = &ep.path;
        Error::msg(tr!("SSH agent'a bağlanılamadı ({path}): {e}", "Could not connect to the SSH agent ({path}): {e}"))
    })
}

/// Agent iletimi için ham bağlantı: baytlar olduğu gibi aktarılır.
pub async fn raw(custom: &str) -> std::io::Result<Box<dyn AgentStream + Send + Unpin>> {
    let ep = endpoint(custom).ok_or_else(|| std::io::Error::from(std::io::ErrorKind::NotFound))?;
    #[cfg(unix)]
    return Ok(Box::new(tokio::net::UnixStream::connect(&ep.path).await?));
    #[cfg(windows)]
    return Ok(Box::new(tokio::net::windows::named_pipe::ClientOptions::new().open(&ep.path)?));
}

pub fn fingerprint(id: &AgentIdentity) -> String {
    id.public_key().fingerprint(HashAlg::Sha256).to_string()
}

/// Yalnızca bağlanılabildiğini denetler, anahtar istemez. Kilitli Bitwarden anahtar istenince
/// kendi penceresini öne getirip kilit açma ister; açılışta bunu tetiklememek gerekir.
pub async fn probe(custom: &str) -> Status {
    let result = tokio::time::timeout(Duration::from_secs(3), connect(custom))
        .await
        .unwrap_or_else(|_| Err(Error::msg(tr!("SSH agent yanıt vermedi", "The SSH agent did not respond"))));
    Status { endpoint: endpoint(custom), keys: vec![], error: result.err().map(|e| e.to_string()) }
}

pub async fn status(custom: &str) -> Status {
    let list = async { Ok::<_, Error>(connect(custom).await?.request_identities().await?) };
    // Kilitli Bitwarden yanıt vermeden kullanıcıyı bekleyebilir; arayüzü bekletme.
    let result = tokio::time::timeout(Duration::from_secs(4), list).await.unwrap_or_else(|_| {
        Err(Error::msg(tr!(
            "SSH agent yanıt vermedi. Bitwarden kilitli olabilir.",
            "The SSH agent did not respond. Bitwarden may be locked."
        )))
    });
    let (keys, error) = match result {
        Ok(ids) => (
            ids.iter()
                .map(|id| KeyInfo {
                    public: id.public_key().to_openssh().unwrap_or_default(),
                    comment: id.comment().to_owned(),
                    algorithm: id.public_key().algorithm().to_string(),
                    fingerprint: fingerprint(id),
                })
                .collect(),
            None,
        ),
        Err(e) => (vec![], Some(e.to_string())),
    };
    Status { endpoint: endpoint(custom), keys, error }
}
