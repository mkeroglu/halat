use serde::{Serialize, Serializer};

/// Arayüze gösterilebilen hata. Sır içermemelidir.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Msg(String),
    #[error("Dosya hatası: {0}")]
    Io(#[from] std::io::Error),
    #[error("SSH hatası: {0}")]
    Ssh(#[from] russh::Error),
    #[error("Anahtar hatası: {0}")]
    Key(#[from] russh::keys::Error),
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
