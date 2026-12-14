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
    tr,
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
    /// Diske en son yazdığımız ya da diskten okuduğumuz sürüm.
    nonce: String,
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b)
        .map_err(|e| Error::msg(tr!("Rastgele sayı üretilemedi: {e}", "Could not generate random data: {e}")))?;
    Ok(b)
}

fn derive(password: &str, h: &Header) -> Result<Zeroizing<[u8; 32]>> {
    if h.version != 1 || h.kdf != "argon2id" || h.mem_kib > MAX_MEM_KIB || h.iterations > 20 || h.parallelism > 16 {
        return Err(Error::msg(tr!("Kasa biçimi desteklenmiyor", "Unsupported vault format")));
    }
    let salt = B64.decode(&h.salt).map_err(|_| Error::msg(tr!("Kasa dosyası bozuk", "The vault file is damaged")))?;
    let params = Params::new(h.mem_kib, h.iterations, h.parallelism, Some(32))
        .map_err(|_| Error::msg(tr!("Kasa parametreleri geçersiz", "Invalid vault parameters")))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|_| Error::msg(tr!("Anahtar türetilemedi", "Could not derive the key")))?;
    Ok(key)
}

fn aad(h: &Header) -> Vec<u8> {
    format!("halat:{}:{}:{}:{}:{}:{}", h.version, h.kdf, h.mem_kib, h.iterations, h.parallelism, h.salt).into_bytes()
}

fn check_password(password: &str) -> Result<()> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(Error::msg(tr!(
            "Parola en az {MIN_PASSWORD} karakter olmalı",
            "The password must have at least {MIN_PASSWORD} characters"
        )));
    }
    Ok(())
}

fn new_key(password: &str) -> Result<(Header, Zeroizing<[u8; 32]>)> {
    check_password(password)?;
    let header = Header {
        version: 1,
        kdf: "argon2id".into(),
        mem_kib: 64 * 1024,
        iterations: 3,
        parallelism: 1,
        salt: B64.encode(random::<16>()?),
    };
    let key = derive(password, &header)?;
    Ok((header, key))
}

struct Opened {
    open: Open,
    nonce: String,
}

fn read(path: &Path, password: &str) -> Result<Opened> {
    let bad = || Error::msg(tr!("Kasa dosyası bozuk", "The vault file is damaged"));
    let file: File = serde_json::from_slice(&fs::read(path)?).map_err(|_| bad())?;
    let key = derive(password, &file.header)?;
    let nonce = B64.decode(&file.nonce).map_err(|_| bad())?;
    let nonce: [u8; 24] = nonce.try_into().map_err(|_| bad())?;
    let ct = B64.decode(&file.ciphertext).map_err(|_| bad())?;
    let plain = XChaCha20Poly1305::new((&*key).into())
        .decrypt(&XNonce::from(nonce), Payload { msg: &ct, aad: &aad(&file.header) })
        .map_err(|_| {
            Error::msg(tr!("Parola yanlış ya da dosya değiştirilmiş", "Wrong password, or the file was modified"))
        })?;
    let plain = Zeroizing::new(plain);
    let data = serde_json::from_slice(&plain).map_err(|_| bad())?;
    Ok(Opened { open: Open { header: file.header, key, data }, nonce: file.nonce })
}

/// Yedek dosyası kasayla aynı biçimdedir, ama ayrı bir parolayla şifrelenir.
pub fn export(path: &Path, password: &str, data: &Data) -> Result<()> {
    let (header, key) = new_key(password)?;
    write(path, &header, &key, data).map(|_| ())
}

pub fn import(path: &Path, password: &str) -> Result<Data> {
    Ok(read(path, password)?.open.data)
}

impl Vault {
    pub fn new(path: PathBuf) -> Self {
        Self { path, open: None, nonce: String::new() }
    }

    pub fn exists(&self) -> bool {
        self.path.exists()
    }

    pub fn is_unlocked(&self) -> bool {
        self.open.is_some()
    }

    pub fn create(&mut self, password: &str) -> Result<()> {
        if self.exists() {
            return Err(Error::msg(tr!("Kasa zaten var", "A vault already exists")));
        }
        let (header, key) = new_key(password)?;
        let open = Open { header, key, data: Data::default() };
        self.nonce = write(&self.path, &open.header, &open.key, &open.data)?;
        self.open = Some(open);
        Ok(())
    }

    pub fn unlock(&mut self, password: &str) -> Result<()> {
        let r = read(&self.path, password)?;
        self.open = Some(r.open);
        self.nonce = r.nonce;
        Ok(())
    }

    pub fn change_password(&mut self, current: &str, new: &str) -> Result<()> {
        self.check_unchanged()?;
        // Dosyayı çözebilmek mevcut parolanın doğru olduğunu kanıtlar.
        let data = read(&self.path, current)?.open.data;
        let (header, key) = new_key(new)?;
        self.nonce = write(&self.path, &header, &key, &data)?;
        self.open = Some(Open { header, key, data });
        Ok(())
    }

    pub fn lock(&mut self) {
        self.open = None;
    }

    pub fn data(&self) -> Result<&Data> {
        self.open.as_ref().map(|o| &o.data).ok_or_else(|| Error::msg(tr!("Kasa kilitli", "The vault is locked")))
    }

    /// Başka bir Halat penceresi kasayı değiştirdiyse onun değişikliklerinin üstüne yazma.
    fn check_unchanged(&self) -> Result<()> {
        let on_disk = fs::read(&self.path).ok().and_then(|b| serde_json::from_slice::<File>(&b).ok());
        if on_disk.is_some_and(|f| f.nonce == self.nonce) {
            return Ok(());
        }
        Err(Error::msg(tr!(
            "Kasa başka bir Halat penceresinde değişti. Güncel veriler için kasayı kilitleyip yeniden aç.",
            "The vault was changed by another Halat window. Lock and unlock it to load the latest data."
        )))
    }

    /// Değişikliği önce diske yazar; yazma başarısızsa bellekteki veri değişmez.
    pub fn update<T>(&mut self, f: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let mut next = self.data()?.clone();
        let out = f(&mut next)?;
        self.check_unchanged()?;
        if let Some(open) = self.open.as_mut() {
            self.nonce = write(&self.path, &open.header, &open.key, &next)?;
            open.data = next;
        }
        Ok(out)
    }
}

/// Dosyayı yazar ve kullanılan nonce'u döner (dış değişiklikleri fark etmek için).
fn write(path: &Path, header: &Header, key: &[u8; 32], data: &Data) -> Result<String> {
    let plain = Zeroizing::new(serde_json::to_vec(data).map_err(|e| Error::msg(e.to_string()))?);
    let nonce = random::<24>()?;
    let ct = XChaCha20Poly1305::new(key.into())
        .encrypt(&XNonce::from(nonce), Payload { msg: &plain, aad: &aad(header) })
        .map_err(|_| Error::msg(tr!("Kasa şifrelenemedi", "Could not encrypt the vault")))?;
    let nonce = B64.encode(nonce);
    let file = File { header: header.clone(), nonce: nonce.clone(), ciphertext: B64.encode(ct) };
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
    Ok(nonce)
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
            jump_host: String::new(),
            startup: String::new(),
            keepalive_secs: None,
            overrides: Default::default(),
            protocol: Default::default(),
            baud: 0,
            forward_agent: false,
            proxy: String::new(),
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

    #[test]
    fn password_change_and_backup() {
        let (d, p) = temp();
        let mut v = Vault::new(p.clone());
        v.create("dogru-parola-123").unwrap();
        v.update(|d| {
            d.hosts.push(host());
            Ok(())
        })
        .unwrap();
        assert!(v.change_password("yanlis-parola", "yeni-parola-456").is_err());
        v.change_password("dogru-parola-123", "yeni-parola-456").unwrap();
        v.lock();
        assert!(v.unlock("dogru-parola-123").is_err());
        v.unlock("yeni-parola-456").unwrap();

        let b = d.path().join("yedek.halat");
        export(&b, "yedek-parola-789", v.data().unwrap()).unwrap();
        assert!(import(&b, "yeni-parola-456").is_err());
        assert_eq!(import(&b, "yedek-parola-789").unwrap().hosts.len(), 1);
    }

    #[test]
    fn second_window_cannot_overwrite_changes() {
        let (_d, p) = temp();
        let mut a = Vault::new(p.clone());
        a.create("dogru-parola-123").unwrap();
        let mut b = Vault::new(p);
        b.unlock("dogru-parola-123").unwrap();
        let add = |d: &mut Data| {
            d.hosts.push(host());
            Ok(())
        };
        a.update(add).unwrap();
        assert!(b.update(add).is_err());
        b.unlock("dogru-parola-123").unwrap();
        b.update(add).unwrap();
        assert_eq!(b.data().unwrap().hosts.len(), 2);
    }

    #[test]
    fn v01_data_still_loads() {
        let old = r#"{"hosts":[{"id":"1","name":"a","address":"b","port":22,"user":"c","auth":{"kind":"password"}}],
                      "known_hosts":{},"settings":{"agentSocket":"","bwPath":"","fontSize":16,"autoLockMinutes":5}}"#;
        let d: Data = serde_json::from_str(old).unwrap();
        assert_eq!((d.settings.font_size, d.settings.keepalive_secs), (16, 30));
        assert!(d.hosts[0].jump_host.is_empty() && d.prefs.is_null());
    }
}
