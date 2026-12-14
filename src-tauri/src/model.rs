use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Kimlik yöntemi. Hiçbir seçenek sırrın kendisini taşımaz, yalnızca referans tutar.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Auth {
    /// SSH agent (öncelikle Bitwarden). Parmak izi verilirse yalnızca o anahtar denenir.
    #[serde(rename_all = "camelCase")]
    Agent {
        #[serde(default)]
        fingerprint: Option<String>,
    },
    /// Bitwarden kaydı: oturum açma (parola) ya da SSH anahtarı.
    #[serde(rename_all = "camelCase")]
    Bitwarden { item_id: String, item_name: String },
    /// Diskteki anahtar dosyasının yolu. Şifreliyse parolası her seferinde sorulur.
    KeyFile { path: String },
    /// Parola her bağlantıda sorulur.
    Password,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    #[default]
    Ssh,
    /// Şifresiz; yalnızca ağ cihazları ve eski sistemler için.
    Telnet,
    /// Adres aygıttır (COM3, /dev/ttyUSB0), hız `baud`.
    Serial,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub address: String,
    pub port: u16,
    pub user: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub color: String,
    pub auth: Auth,
    /// Önce bağlanılacak sunucunun kimliği (jump host). Boşsa doğrudan bağlanılır.
    #[serde(default)]
    pub jump_host: String,
    /// Kabuk açılınca yazılacak komut.
    #[serde(default)]
    pub startup: String,
    /// Boşsa genel ayar kullanılır; 0 = kapalı.
    #[serde(default)]
    pub keepalive_secs: Option<u32>,
    /// Görünüm ve güvenlik ayarları. Yalnızca arayüz yorumlar.
    #[serde(default)]
    pub overrides: Value,
    #[serde(default)]
    pub protocol: Protocol,
    /// Seri port hızı
    #[serde(default)]
    pub baud: u32,
    /// Agent'ı sunucuya iletir (ssh -A). Sunucunun root'u anahtarlarını kullanabilir; yalnızca güvendiğin sunucuda aç.
    #[serde(default)]
    pub forward_agent: bool,
    /// Boşsa genel ayar; "direct" = vekil kullanma.
    #[serde(default)]
    pub proxy: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TunnelKind {
    /// Yerel port -> sunucunun ulaştığı adres
    Local,
    /// Sunucudaki port -> bu bilgisayarın ulaştığı adres
    Remote,
    /// Yerel SOCKS5 vekil sunucusu
    Dynamic,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tunnel {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub host_id: String,
    pub kind: TunnelKind,
    pub bind_address: String,
    pub bind_port: u16,
    #[serde(default)]
    pub target_host: String,
    #[serde(default)]
    pub target_port: u16,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Boşsa Bitwarden soketi otomatik bulunur.
    pub agent_socket: String,
    /// Boşsa PATH içindeki `bw` kullanılır.
    pub bw_path: String,
    /// v0.1 alanı. Artık arayüz ayarlarında (prefs) tutulur; eski kasalardan okunur.
    pub font_size: u16,
    /// 0 = otomatik kilit kapalı.
    pub auto_lock_minutes: u32,
    /// 0 = kapalı.
    pub keepalive_secs: u32,
    /// Boşsa PATH içindeki `oc`, yoksa `kubectl` kullanılır.
    pub oc_path: String,
    /// Boşsa uygulama veri klasöründeki `logs` kullanılır.
    pub log_dir: String,
    /// Boşsa PATH içindeki `docker`, yoksa `podman` kullanılır.
    pub docker_path: String,
    /// socks5://... ya da http://... ; boşsa doğrudan bağlanılır.
    pub proxy: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            agent_socket: String::new(),
            bw_path: String::new(),
            font_size: 14,
            auto_lock_minutes: 30,
            keepalive_secs: 30,
            oc_path: String::new(),
            log_dir: String::new(),
            docker_path: String::new(),
            proxy: String::new(),
        }
    }
}

/// Kasanın şifrelenmiş içeriği.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Data {
    pub hosts: Vec<Host>,
    /// "adres:port" -> OpenSSH biçiminde güvenilen sunucu anahtarı
    pub known_hosts: BTreeMap<String, String>,
    pub settings: Settings,
    pub tunnels: Vec<Tunnel>,
    /// Arayüz ayarları: tema, kısayol, grup, snippet, düzen. Yalnızca arayüz yorumlar.
    pub prefs: Value,
}
