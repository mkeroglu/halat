use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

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
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Boşsa Bitwarden soketi otomatik bulunur.
    pub agent_socket: String,
    /// Boşsa PATH içindeki `bw` kullanılır.
    pub bw_path: String,
    pub font_size: u16,
    /// 0 = otomatik kilit kapalı.
    pub auto_lock_minutes: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self { agent_socket: String::new(), bw_path: String::new(), font_size: 14, auto_lock_minutes: 30 }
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
}
