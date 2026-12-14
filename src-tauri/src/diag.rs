//! Tanı günlüğü: hataları ve oturum kapanış sebeplerini yerel bir dosyaya yazar.
//! Sır yazılmaz: yalnızca kullanıcıya gösterilen hata metinleri (bkz. error.rs) ve olaylar.
//! Dosya 512 KB'yi geçince bir öncekine taşınır; en fazla ~1 MB yer kaplar.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

static FILE: OnceLock<PathBuf> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());
const LIMIT: u64 = 512 * 1024;

pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let _ = FILE.set(dir.join("halat.log"));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log("panic", &info.to_string());
        previous(info);
    }));
    log(
        "info",
        &format!("Halat {} başladı ({} {})", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH),
    );
}

pub fn path() -> Option<&'static PathBuf> {
    FILE.get()
}

/// Gün/saat, harici kütüphane olmadan UTC olarak.
fn now() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rem) = ((secs / 86400) as i64, secs % 86400);
    // Howard Hinnant'ın civil_from_days algoritması
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z", rem / 3600, rem / 60 % 60, rem % 60)
}

pub fn log(level: &str, message: &str) {
    let Some(file) = FILE.get() else { return };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if fs::metadata(file).map(|m| m.len() > LIMIT).unwrap_or(false) {
        let _ = fs::rename(file, file.with_extension("log.1"));
    }
    // Tek satırda kalsın; çok uzun metin günlüğü doldurmasın.
    let message: String = message.replace(['\r', '\n'], " ").chars().take(2000).collect();
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(f, "{} {level:5} {message}", now());
    }
}

/// Son `n` satır.
pub fn tail(n: usize) -> String {
    let Some(file) = FILE.get() else { return String::new() };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let text = fs::read_to_string(file).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[cfg(test)]
mod tests {
    #[test]
    fn date_is_utc_civil() {
        let s = super::now();
        assert_eq!(s.len(), 20);
        assert!(s.starts_with("20"));
    }
}
