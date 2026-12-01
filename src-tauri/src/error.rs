use serde::{Serialize, Serializer};

use crate::tr;

/// Arayüze gösterilebilen hata. Sır içermemelidir.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Msg(String),
    #[error("{p}: {0}", p = tr!("Dosya hatası", "File error"))]
    Io(#[from] std::io::Error),
    #[error("{p}: {0}", p = tr!("SSH hatası", "SSH error"))]
    Ssh(#[from] russh::Error),
    #[error("{p}: {0}", p = tr!("Anahtar hatası", "Key error"))]
    Key(#[from] russh::keys::Error),
    #[error("SFTP: {0}")]
    Sftp(#[from] russh_sftp::client::error::Error),
}

impl Error {
    pub fn msg(s: impl Into<String>) -> Self {
        Error::Msg(s.into())
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
