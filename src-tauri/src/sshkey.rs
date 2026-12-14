//! SSH anahtarı üretme ve sunucunun authorized_keys dosyasına ekleme (ssh-copy-id gibi).

use std::path::{Path, PathBuf};

use russh::keys::{
    decode_secret_key,
    ssh_key::{private::Ed25519Keypair, LineEnding},
    PrivateKey, PublicKey,
};
use serde::Serialize;
use zeroize::Zeroizing;

use crate::{
    error::{Error, Result},
    remote,
    ssh::Conn,
    tr,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    pub path: PathBuf,
    pub public: String,
}

fn write_private(path: &Path, pem: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    let mut f = o.open(path)?;
    // Üzerine yazılan dosyanın izni de daraltılsın.
    #[cfg(unix)]
    f.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    f.write_all(pem.as_bytes())?;
    f.sync_all()
}

/// Ed25519 anahtar üretir. Parola boş değilse özel anahtar OpenSSH biçiminde şifrelenir.
pub fn generate(path: &Path, comment: &str, passphrase: &str) -> Result<Generated> {
    let mut seed = Zeroizing::new([0u8; 32]);
    getrandom::fill(seed.as_mut()).map_err(|e| Error::msg(e.to_string()))?;
    let mut key = PrivateKey::from(Ed25519Keypair::from_seed(&seed));
    key.set_comment(clean_comment(comment));
    let fail =
        |e: russh::keys::ssh_key::Error| Error::msg(tr!("Anahtar üretilemedi: {e}", "Could not create the key: {e}"));
    let key =
        if passphrase.is_empty() { key } else { key.encrypt(&mut getrandom::SysRng, passphrase).map_err(fail)? };
    let pem = key.to_openssh(LineEnding::LF).map_err(fail)?;
    let public = key.public_key().to_openssh().map_err(fail)?;
    let save = |e: std::io::Error| {
        let p = path.display();
        Error::msg(tr!("Anahtar kaydedilemedi ({p}): {e}", "Could not save the key ({p}): {e}"))
    };
    write_private(path, &pem).map_err(save)?;
    std::fs::write(pub_path(path), format!("{public}\n")).map_err(save)?;
    Ok(Generated { path: path.to_owned(), public })
}

fn pub_path(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".pub");
    PathBuf::from(p)
}

/// Açıklama yalnızca güvenli karakterlerle kalır; uzak kabukta komut olarak yorumlanamaz.
fn clean_comment(c: &str) -> String {
    c.chars().filter(|c| c.is_ascii_alphanumeric() || "@._-+".contains(*c)).take(64).collect()
}

/// Açık anahtar satırını doğrular ve yeniden üretir. Kabuk için güvenli olduğu garanti edilir.
pub fn normalize(line: &str) -> Result<String> {
    let mut key = PublicKey::from_openssh(line.trim()).map_err(|_| {
        Error::msg(tr!(
            "Bu bir SSH açık anahtarı değil. ssh-ed25519 AAAA... ile başlayan satırı kullan.",
            "This is not an SSH public key. Use the line that starts with ssh-ed25519 AAAA..."
        ))
    })?;
    key.set_comment(clean_comment(key.comment().as_str_lossy()));
    let out = key.to_openssh().map_err(|e| Error::msg(e.to_string()))?;
    debug_assert!(!out.contains('\'') && !out.contains('\n'));
    Ok(out)
}

/// .pub dosyasını, ya da şifresiz özel anahtardan açık anahtarı okur.
pub fn read_public(path: &Path) -> Result<String> {
    let read = |p: &Path| std::fs::read_to_string(p).ok();
    let text = if path.extension().is_some_and(|e| e == "pub") { read(path) } else { read(&pub_path(path)) };
    if let Some(t) = text {
        return normalize(&t);
    }
    let pem = Zeroizing::new(read(path).unwrap_or_default());
    match decode_secret_key(&pem, None) {
        Ok(k) => Ok(k.public_key().to_openssh().map_err(|e| Error::msg(e.to_string()))?),
        Err(_) => Err(Error::msg(tr!(
            "Açık anahtar okunamadı. Yanındaki .pub dosyasını seç.",
            "Could not read the public key. Choose the matching .pub file."
        ))),
    }
}

/// Anahtarı terminalin bağlantısı üzerinden ~/.ssh/authorized_keys'e ekler.
/// Döner: true = eklendi, false = zaten vardı.
pub async fn install(conn: &Conn, line: &str) -> Result<bool> {
    let line = normalize(line)?;
    // Anahtarın kendisini karşılaştır; açıklaması farklı aynı anahtar ikinci kez eklenmesin.
    let body: String = line.split(' ').take(2).collect::<Vec<_>>().join(" ");
    let script = format!(
        "sh -c 'umask 077; mkdir -p ~/.ssh && f=~/.ssh/authorized_keys && touch $f || exit 3
if grep -qF \"{body}\" $f; then echo HALAT_EXISTS; exit 0; fi
if [ -s $f ] && [ -n \"$(tail -c 1 $f)\" ]; then echo >> $f; fi
echo \"{line}\" >> $f && chmod 700 ~/.ssh && chmod 600 $f || exit 4
command -v restorecon >/dev/null 2>&1 && restorecon -R ~/.ssh >/dev/null 2>&1
echo HALAT_ADDED'"
    );
    let (out, _) = remote::exec(conn, &script).await?;
    if out.contains("HALAT_ADDED") {
        Ok(true)
    } else if out.contains("HALAT_EXISTS") {
        Ok(false)
    } else {
        Err(Error::msg(tr!(
            "Anahtar eklenemedi. Sunucuda ~/.ssh yazılabilir mi? Çıktı: {out}",
            "Could not add the key. Is ~/.ssh writable on the server? Output: {out}"
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_key_round_trips_and_is_private() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("id_test");
        let g = generate(&p, "me@pc'; rm -rf /", "").unwrap();
        assert!(g.public.starts_with("ssh-ed25519 AAAA"));
        assert!(g.public.ends_with(" me@pcrm-rf"), "{}", g.public);
        assert_eq!(read_public(&p).unwrap(), g.public);
        assert!(decode_secret_key(&std::fs::read_to_string(&p).unwrap(), None).is_ok());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let enc = dir.path().join("id_enc");
        generate(&enc, "x", "gizli-parola").unwrap();
        let pem = std::fs::read_to_string(&enc).unwrap();
        assert!(decode_secret_key(&pem, None).is_err());
        // Şifreli anahtar dosyaları açılabilmeli (russh key-encryption özelliği).
        assert!(decode_secret_key(&pem, Some("gizli-parola")).is_ok());
    }

    #[test]
    fn rejects_non_keys() {
        assert!(normalize("echo hi; rm -rf ~").is_err());
        assert!(normalize("ssh-ed25519 'AAAA").is_err());
    }
}
