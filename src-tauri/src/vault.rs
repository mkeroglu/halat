//! Yerel şifreli kasa: ana parola -> Argon2id -> XChaCha20-Poly1305.
//! Başlık (KDF parametreleri ve tuz) AAD olarak doğrulanır; her yazmada yeni nonce üretilir.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{
    error::{Error, Result},
    model::Data,
};

pub const MIN_PASSWORD: usize = 10;
const MAX_MEM_KIB: u32 = 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
struct Header {
    version: u8,
    kdf: String,
    mem_kib: u32,
    iterations: u32,
    parallelism: u32,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct File {
    header: Header,
    nonce: String,
    ciphertext: String,
}

struct Open {
    header: Header,
    key: Zeroizing<[u8; 32]>,
    data: Data,
}

pub struct Vault {
    path: PathBuf,
    open: Option<Open>,
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| Error::msg(format!("Rastgele sayı üretilemedi: {e}")))?;
    Ok(b)
}

fn derive(password: &str, h: &Header) -> Result<Zeroizing<[u8; 32]>> {
    if h.version != 1 || h.kdf != "argon2id" || h.mem_kib > MAX_MEM_KIB || h.iterations > 20 {
        return Err(Error::msg("Kasa biçimi desteklenmiyor"));
    }
    let salt = B64.decode(&h.salt).map_err(|_| Error::msg("Kasa dosyası bozuk"))?;
    let params = Params::new(h.mem_kib, h.iterations, h.parallelism, Some(32))
        .map_err(|_| Error::msg("Kasa parametreleri geçersiz"))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|_| Error::msg("Anahtar türetilemedi"))?;
    Ok(key)
}

fn aad(h: &Header) -> Vec<u8> {
    format!("halat:{}:{}:{}:{}:{}:{}", h.version, h.kdf, h.mem_kib, h.iterations, h.parallelism, h.salt).into_bytes()
}

impl Vault {
    pub fn new(path: PathBuf) -> Self {
        Self { path, open: None }
    }

    pub fn exists(&self) -> bool {
        self.path.exists()
    }

    pub fn is_unlocked(&self) -> bool {
        self.open.is_some()
    }

    pub fn create(&mut self, password: &str) -> Result<()> {
        if self.exists() {
            return Err(Error::msg("Kasa zaten var"));
        }
        if password.chars().count() < MIN_PASSWORD {
            return Err(Error::msg(format!("Ana parola en az {MIN_PASSWORD} karakter olmalı")));
        }
        let header = Header {
            version: 1,
            kdf: "argon2id".into(),
            mem_kib: 64 * 1024,
            iterations: 3,
            parallelism: 1,
            salt: B64.encode(random::<16>()?),
        };
        let key = derive(password, &header)?;
        let open = Open { header, key, data: Data::default() };
        write(&self.path, &open.header, &open.key, &open.data)?;
        self.open = Some(open);
        Ok(())
    }

    pub fn unlock(&mut self, password: &str) -> Result<()> {
        let bad = || Error::msg("Kasa dosyası bozuk");
        let file: File = serde_json::from_slice(&fs::read(&self.path)?).map_err(|_| bad())?;
        let key = derive(password, &file.header)?;
        let nonce = B64.decode(&file.nonce).map_err(|_| bad())?;
        let ct = B64.decode(&file.ciphertext).map_err(|_| bad())?;
        let nonce: [u8; 24] = nonce.try_into().map_err(|_| bad())?;
        let plain = XChaCha20Poly1305::new((&*key).into())
            .decrypt(&XNonce::from(nonce), Payload { msg: &ct, aad: &aad(&file.header) })
            .map_err(|_| Error::msg("Ana parola yanlış ya da kasa değiştirilmiş"))?;
        let plain = Zeroizing::new(plain);
        let data = serde_json::from_slice(&plain).map_err(|_| bad())?;
        self.open = Some(Open { header: file.header, key, data });
        Ok(())
    }

    pub fn lock(&mut self) {
        self.open = None;
    }

    pub fn data(&self) -> Result<&Data> {
        self.open.as_ref().map(|o| &o.data).ok_or_else(|| Error::msg("Kasa kilitli"))
    }

    /// Değişikliği önce diske yazar; yazma başarısızsa bellekteki veri değişmez.
    pub fn update<T>(&mut self, f: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let open = self.open.as_mut().ok_or_else(|| Error::msg("Kasa kilitli"))?;
        let mut next = open.data.clone();
        let out = f(&mut next)?;
        write(&self.path, &open.header, &open.key, &next)?;
        open.data = next;
        Ok(out)
    }
}

fn write(path: &Path, header: &Header, key: &[u8; 32], data: &Data) -> Result<()> {
    let plain = Zeroizing::new(serde_json::to_vec(data).map_err(|e| Error::msg(e.to_string()))?);
    let nonce = random::<24>()?;
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(&XNonce::from(nonce), Payload { msg: &plain, aad: &aad(header) })
        .map_err(|_| Error::msg("Kasa şifrelenemedi"))?;
    let file = File { header: header.clone(), nonce: B64.encode(nonce), ciphertext: B64.encode(ct) };
    let body = serde_json::to_vec_pretty(&file).map_err(|e| Error::msg(e.to_string()))?;

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    // Yarım yazılmış kasa kalmasın: geçici dosyaya yaz, sonra yerine taşı.
    let tmp = path.with_extension("tmp");
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    f.write_all(&body)?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Auth, Host};

    fn temp() -> (tempfile::TempDir, PathBuf) {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("vault.json");
        (d, p)
    }

    fn host() -> Host {
        Host {
            id: "1".into(),
            name: "gizli-sunucu".into(),
            address: "10.1.2.3".into(),
            port: 22,
            user: "core".into(),
            group: String::new(),
            tags: vec![],
            color: String::new(),
            auth: Auth::Password,
        }
    }

    #[test]
    fn roundtrip_and_nothing_in_plaintext() {
        let (_d, p) = temp();
        let mut v = Vault::new(p.clone());
        v.create("dogru-parola-123").unwrap();
        v.update(|d| {
            d.hosts.push(host());
            Ok(())
        })
        .unwrap();
        v.lock();
        assert!(v.data().is_err());

        let raw = fs::read_to_string(&p).unwrap();
        assert!(!raw.contains("gizli-sunucu") && !raw.contains("10.1.2.3"));

        assert!(v.unlock("yanlis-parola-123").is_err());
        v.unlock("dogru-parola-123").unwrap();
        assert_eq!(v.data().unwrap().hosts[0].name, "gizli-sunucu");
    }

    #[test]
    fn tampered_header_is_rejected() {
        let (_d, p) = temp();
        let mut v = Vault::new(p.clone());
        v.create("dogru-parola-123").unwrap();
        v.lock();
        let mut f: File = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
        f.header.iterations = 1;
        fs::write(&p, serde_json::to_vec(&f).unwrap()).unwrap();
        assert!(v.unlock("dogru-parola-123").is_err());
    }

    #[test]
    fn weak_password_and_overwrite_are_rejected() {
        let (_d, p) = temp();
        let mut v = Vault::new(p.clone());
        assert!(v.create("kisa").is_err());
        assert!(!p.exists());
        v.create("dogru-parola-123").unwrap();
        assert!(Vault::new(p).create("baska-parola-123").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let (_d, p) = temp();
        Vault::new(p.clone()).create("dogru-parola-123").unwrap();
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
