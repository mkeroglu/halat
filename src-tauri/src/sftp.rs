//! SFTP: terminalin SSH bağlantısını kullanır, yeniden kimlik doğrulama istemez.
//!
//! Sunucudan gelen dosya adlarına güvenilmez. Yerel bilgisayara yazmadan önce `safe_name`
//! klasör dışına çıkabilecek adları reddeder. İndirilen dosya `.part` olarak yazılır,
//! tamamlanınca yerine taşınır ve var olan bir dosyanın üstüne yazılmaz.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use futures_util::{stream::FuturesOrdered, StreamExt};
use russh_sftp::{
    client::{error::Error as SftpError, RawSftpSession},
    protocol::{FileAttributes, OpenFlags, SftpHandle, StatusCode},
};
use serde::Serialize;
use tauri::ipc::Channel as IpcChannel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    error::{Error, Result},
    ssh::Conn,
    tr,
};

const CHUNK: usize = 32 * 1024;
/// Aynı anda bekleyen istek sayısı. Tek tek istemek gecikmeli hatlarda çok yavaştır.
const WINDOW: usize = 32;
const TEXT_LIMIT: u64 = 2 * 1024 * 1024;
const MAX_DEPTH: usize = 64;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    pub link: bool,
    pub size: u64,
    pub modified: u32,
    pub mode: u32,
}

#[derive(Serialize)]
pub struct Listing {
    pub path: String,
    pub entries: Vec<Entry>,
}

#[derive(Serialize)]
pub struct TextFile {
    pub text: String,
    pub modified: u32,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Progress {
    Update { file: String, done: u64, total: u64 },
    Done,
    Failed { error: String },
}

pub struct Sftp {
    raw: RawSftpSession,
}

pub fn join(dir: &str, name: &str) -> String {
    format!("{}/{name}", dir.trim_end_matches('/'))
}

/// Sunucudan gelen ad yerel diskte tek bir dosya adı olarak güvenli mi?
fn safe_name(name: &str) -> Result<&str> {
    let stem = name.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let numbered =
        |p: &str| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n != "0" && n.as_bytes()[0].is_ascii_digit());
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT");
    let windows_bad =
        cfg!(windows) && (reserved || name.ends_with(['.', ' ']) || name.contains([':', '*', '?', '"', '<', '>', '|']));
    let bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
        || windows_bad;
    if bad {
        let shown = name.escape_default().to_string();
        return Err(Error::msg(tr!(
            "Güvenli olmayan dosya adı atlandı: {shown}",
            "Unsafe file name rejected: {shown}"
        )));
    }
    Ok(name)
}

/// Var olan dosyanın üstüne yazmamak için "ad (1).uzantı" biçiminde boş bir ad bulur.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if first.symlink_metadata().is_err() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    (1..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| p.symlink_metadata().is_err()).unwrap_or(first)
}

fn is_eof(e: &SftpError) -> bool {
    matches!(e, SftpError::Status(s) if s.status_code == StatusCode::Eof)
}

struct Reporter<'a> {
    out: &'a IpcChannel<Progress>,
    cancel: &'a AtomicBool,
    file: String,
    done: u64,
    total: u64,
    last: Instant,
}

impl Reporter<'_> {
    fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(Error::msg(tr!("Aktarım iptal edildi", "Transfer cancelled")));
        }
        Ok(())
    }

    fn start(&mut self, file: &str) {
        self.file = file.to_owned();
        self.send();
    }

    fn add(&mut self, n: usize) -> Result<()> {
        self.done += n as u64;
        if self.last.elapsed().as_millis() >= 100 {
            self.send();
        }
        self.check()
    }

    fn send(&mut self) {
        self.last = Instant::now();
        let total = self.total.max(self.done);
        let _ = self.out.send(Progress::Update { file: self.file.clone(), done: self.done, total });
    }
}

impl Sftp {
    pub async fn open(conn: &Conn) -> Result<Self> {
        let ch = conn.handle().channel_open_session().await?;
        ch.request_subsystem(true, "sftp").await?;
        let raw = RawSftpSession::new(ch.into_stream());
        raw.set_timeout(30);
        raw.init().await?;
        Ok(Self { raw })
    }

    async fn realpath(&self, path: &str) -> Result<String> {
        let path = if path.is_empty() { "." } else { path };
        let name = self.raw.realpath(path).await?;
        let first = name.files.into_iter().next();
        first.map(|f| f.filename.to_string()).ok_or_else(|| Error::msg(tr!("Klasör bulunamadı", "Folder not found")))
    }

    async fn read_dir(&self, path: &str) -> Result<Vec<Entry>> {
        let handle = self.raw.opendir(path).await?.handle;
        let mut out = vec![];
        let result = loop {
            match self.raw.readdir(handle.clone()).await {
                Ok(batch) => out.extend(batch.files.into_iter().filter_map(|f| {
                    let name = f.filename.to_string();
                    (name != "." && name != "..").then(|| Entry {
                        dir: f.attrs.is_dir(),
                        link: f.attrs.is_symlink(),
                        size: f.attrs.size.unwrap_or(0),
                        modified: f.attrs.mtime.unwrap_or(0),
                        mode: f.attrs.permissions.unwrap_or(0) & 0o7777,
                        name,
                    })
                })),
                Err(e) if is_eof(&e) => break Ok(()),
                Err(e) => break Err(e),
            }
        };
        let _ = self.raw.close(handle).await;
        result?;
        Ok(out)
    }

    pub async fn list(&self, path: &str) -> Result<Listing> {
        let path = self.realpath(path).await?;
        let mut entries = self.read_dir(&path).await?;
        // Klasöre giden bağlantılar da açılabilsin.
        for e in entries.iter_mut().filter(|e| e.link).take(200) {
            if let Ok(a) = self.raw.stat(join(&path, &e.name)).await {
                e.dir = a.attrs.is_dir();
                e.size = a.attrs.size.unwrap_or(0);
            }
        }
        Ok(Listing { path, entries })
    }

    pub async fn mkdir(&self, path: &str) -> Result<()> {
        self.raw.mkdir(path, FileAttributes::empty()).await?;
        Ok(())
    }

    pub async fn rename(&self, from: &str, to: &str) -> Result<()> {
        // SFTP v3 rename var olan hedefin üstüne yazmaz.
        self.raw.rename(from, to).await?;
        Ok(())
    }

    /// Sembolik bağlantıların hedefine dokunmaz, yalnızca bağlantıyı siler.
    pub async fn delete(&self, path: &str) -> Result<()> {
        if !self.raw.lstat(path).await?.attrs.is_dir() {
            self.raw.remove(path).await?;
            return Ok(());
        }
        let mut stack = vec![path.to_owned()];
        let mut dirs = vec![];
        while let Some(dir) = stack.pop() {
            for e in self.read_dir(&dir).await? {
                let child = join(&dir, &e.name);
                if e.dir && !e.link {
                    stack.push(child);
                } else {
                    self.raw.remove(child).await?;
                }
            }
            dirs.push(dir);
        }
        for dir in dirs.iter().rev() {
            self.raw.rmdir(dir.as_str()).await?;
        }
        Ok(())
    }

    pub async fn read_text(&self, path: &str) -> Result<TextFile> {
        let attrs = self.raw.stat(path).await?.attrs;
        if attrs.size.unwrap_or(0) > TEXT_LIMIT {
            return Err(Error::msg(tr!(
                "Dosya düzenlemek için çok büyük (en fazla 2 MB)",
                "The file is too large to edit (2 MB limit)"
            )));
        }
        let handle = self.raw.open(path, OpenFlags::READ, FileAttributes::empty()).await?.handle;
        let mut bytes = Vec::new();
        let result = loop {
            match self.raw.read(handle.clone(), bytes.len() as u64, CHUNK as u32).await {
                Ok(d) if d.data.is_empty() || bytes.len() as u64 > TEXT_LIMIT => break Ok(()),
                Ok(d) => bytes.extend_from_slice(&d.data),
                Err(e) if is_eof(&e) => break Ok(()),
                Err(e) => break Err(e),
            }
        };
        let _ = self.raw.close(handle).await;
        result?;
        let text = String::from_utf8(bytes)
            .ok()
            .filter(|t| !t.contains('\0'))
            .ok_or_else(|| Error::msg(tr!("Bu bir UTF-8 metin dosyası değil", "This is not a UTF-8 text file")))?;
        Ok(TextFile { text, modified: attrs.mtime.unwrap_or(0) })
    }

    /// Dosyayı yerinde yazar: sahibi ve izinleri korunur. Açıldıktan sonra değiştiyse yazmaz.
    pub async fn write_text(&self, path: &str, text: &str, modified: u32) -> Result<u32> {
        if self.raw.stat(path).await?.attrs.mtime.unwrap_or(0) != modified {
            return Err(Error::msg(tr!(
                "Dosya sen düzenlerken sunucuda değişti, kaydedilmedi",
                "The file changed on the server while you were editing, so it was not saved"
            )));
        }
        let flags = OpenFlags::WRITE | OpenFlags::TRUNCATE;
        let handle = self.raw.open(path, flags, FileAttributes::empty()).await?.handle;
        let mut result = Ok(());
        for (i, chunk) in text.as_bytes().chunks(CHUNK).enumerate() {
            if let Err(e) = self.raw.write(handle.clone(), (i * CHUNK) as u64, chunk.to_vec()).await {
                result = Err(e);
                break;
            }
        }
        let closed = self.raw.close(handle).await;
        result?;
        closed?;
        Ok(self.raw.stat(path).await?.attrs.mtime.unwrap_or(0))
    }

    async fn read_chunk(&self, handle: &SftpHandle, offset: u64, len: usize) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(len);
        while out.len() < len {
            match self.raw.read(handle.clone(), offset + out.len() as u64, (len - out.len()) as u32).await {
                Ok(d) if d.data.is_empty() => break,
                Ok(d) => out.extend_from_slice(&d.data),
                Err(e) if is_eof(&e) => break,
                Err(e) => return Err(e.into()),
            }
        }
        out.truncate(len);
        Ok(out)
    }

    async fn download_file(&self, remote: &str, dir: &Path, name: &str, r: &mut Reporter<'_>) -> Result<()> {
        let handle = self.raw.open(remote, OpenFlags::READ, FileAttributes::empty()).await?.handle;
        let part = free_path(dir, &format!("{name}.part"));
        let result = async {
            let mut opts = tokio::fs::OpenOptions::new();
            let mut file = opts.write(true).create_new(true).open(&part).await?;
            let mut pending = FuturesOrdered::new();
            let (mut offset, mut finished) = (0u64, false);
            loop {
                while !finished && pending.len() < WINDOW {
                    pending.push_back(self.read_chunk(&handle, offset, CHUNK));
                    offset += CHUNK as u64;
                }
                let Some(chunk) = pending.next().await else { break };
                let chunk = chunk?;
                // Kısa okuma dosya sonudur; önceden istenen sonraki parçalar boş gelir.
                if finished {
                    continue;
                }
                finished = chunk.len() < CHUNK;
                file.write_all(&chunk).await?;
                r.add(chunk.len())?;
            }
            file.sync_all().await?;
            Ok::<_, Error>(())
        }
        .await;
        let _ = self.raw.close(handle).await;
        if let Err(e) = result {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e);
        }
        tokio::fs::rename(&part, free_path(dir, name)).await?;
        Ok(())
    }

    async fn download_tree(&self, paths: &[String], dest: &Path, r: &mut Reporter<'_>) -> Result<()> {
        // (uzak yol, yerel klasör, ad, boyut)
        let mut files = vec![];
        let mut stack = vec![];
        for path in paths {
            let name = path.trim_end_matches('/').rsplit('/').next().unwrap_or("");
            stack.push((path.clone(), dest.to_path_buf(), safe_name(name)?.to_owned(), true, 0));
        }
        while let Some((remote, dir, name, top, depth)) = stack.pop() {
            r.check()?;
            // En üstteki bağlantıyı kullanıcı seçti; klasör içindeki bağlantılar izlenmez (döngü riski).
            let attrs =
                if top { self.raw.stat(remote.as_str()).await? } else { self.raw.lstat(remote.as_str()).await? }.attrs;
            if attrs.is_dir() {
                if depth >= MAX_DEPTH {
                    return Err(Error::msg(tr!("Klasörler çok derin", "Folders are nested too deeply")));
                }
                let local = if top { free_path(&dir, &name) } else { dir.join(&name) };
                tokio::fs::create_dir(&local).await?;
                for e in self.read_dir(&remote).await?.into_iter().filter(|e| !e.link) {
                    let child = safe_name(&e.name)?.to_owned();
                    stack.push((join(&remote, &child), local.clone(), child, false, depth + 1));
                }
            } else if attrs.is_regular() {
                r.total += attrs.size.unwrap_or(0);
                files.push((remote, dir, name));
            }
        }
        for (remote, dir, name) in files {
            r.start(&name);
            self.download_file(&remote, &dir, &name, r).await?;
        }
        Ok(())
    }

    async fn upload_file(&self, local: &Path, remote: &str, r: &mut Reporter<'_>) -> Result<()> {
        let mut file = tokio::fs::File::open(local).await?;
        let flags = OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE;
        let handle = self.raw.open(remote, flags, FileAttributes::empty()).await?.handle;
        let result = async {
            let mut pending = FuturesOrdered::new();
            let (mut offset, mut finished) = (0u64, false);
            loop {
                while !finished && pending.len() < WINDOW {
                    let mut buf = Vec::with_capacity(CHUNK);
                    (&mut file).take(CHUNK as u64).read_to_end(&mut buf).await?;
                    if buf.is_empty() {
                        finished = true;
                        break;
                    }
                    let n = buf.len();
                    let write = self.raw.write(handle.clone(), offset, buf);
                    pending.push_back(async move { write.await.map(|_| n) });
                    offset += n as u64;
                }
                let Some(n) = pending.next().await else { break };
                r.add(n?)?;
            }
            Ok::<_, Error>(())
        }
        .await;
        let closed = self.raw.close(handle).await;
        result?;
        closed?;
        Ok(())
    }

    async fn upload_tree(&self, locals: &[PathBuf], dest: &str, r: &mut Reporter<'_>) -> Result<()> {
        let mut files = vec![];
        let mut stack = vec![];
        for p in locals {
            stack.push((p.clone(), dest.to_owned(), true, 0));
        }
        while let Some((local, dir, top, depth)) = stack.pop() {
            r.check()?;
            let meta =
                if top { tokio::fs::metadata(&local).await? } else { tokio::fs::symlink_metadata(&local).await? };
            let name = local
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| Error::msg(tr!("Dosya adı okunamadı", "Could not read the file name")))?;
            let remote = join(&dir, name);
            if meta.is_dir() {
                if depth >= MAX_DEPTH {
                    return Err(Error::msg(tr!("Klasörler çok derin", "Folders are nested too deeply")));
                }
                // Klasör zaten varsa içine yükle.
                if !self.raw.stat(remote.as_str()).await.is_ok_and(|a| a.attrs.is_dir()) {
                    self.mkdir(&remote).await?;
                }
                let mut items = tokio::fs::read_dir(&local).await?;
                while let Some(item) = items.next_entry().await? {
                    stack.push((item.path(), remote.clone(), false, depth + 1));
                }
            } else if meta.is_file() {
                r.total += meta.len();
                files.push((local, remote));
            }
        }
        for (local, remote) in files {
            r.start(remote.rsplit('/').next().unwrap_or(&remote));
            self.upload_file(&local, &remote, r).await?;
        }
        Ok(())
    }
}

pub enum Job {
    Download { paths: Vec<String>, dest: PathBuf },
    Upload { locals: Vec<PathBuf>, dest: String },
}

pub async fn transfer(sftp: &Sftp, job: Job, out: &IpcChannel<Progress>, cancel: &AtomicBool) {
    let mut r = Reporter { out, cancel, file: String::new(), done: 0, total: 0, last: Instant::now() };
    let result = match &job {
        Job::Download { paths, dest } => sftp.download_tree(paths, dest, &mut r).await,
        Job::Upload { locals, dest } => sftp.upload_tree(locals, dest, &mut r).await,
    };
    let _ = match result {
        Ok(()) => out.send(Progress::Done),
        Err(e) => out.send(Progress::Failed { error: e.to_string() }),
    };
}

type OpenSftp = (std::sync::Weak<Conn>, Arc<Sftp>);

/// Oturum başına tek SFTP kanalı ve süren aktarımlar.
#[derive(Default)]
pub struct Store {
    open: tokio::sync::Mutex<HashMap<u32, OpenSftp>>,
    jobs: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

impl Store {
    pub async fn get(&self, id: u32, conn: Arc<Conn>) -> Result<Arc<Sftp>> {
        let mut open = self.open.lock().await;
        open.retain(|_, (c, _)| c.strong_count() > 0);
        if let Some((_, s)) = open.get(&id) {
            return Ok(s.clone());
        }
        let sftp = Arc::new(Sftp::open(&conn).await?);
        open.insert(id, (Arc::downgrade(&conn), sftp.clone()));
        Ok(sftp)
    }

    pub async fn forget(&self, id: u32) {
        self.open.lock().await.remove(&id);
    }

    pub fn begin(&self, job: u32) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.jobs.lock().unwrap().insert(job, flag.clone());
        flag
    }

    pub fn cancel(&self, job: u32) {
        if let Some(f) = self.jobs.lock().unwrap().get(&job) {
            f.store(true, Ordering::Relaxed);
        }
    }

    pub fn end(&self, job: u32) {
        self.jobs.lock().unwrap().remove(&job);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostile_names_cannot_leave_the_folder() {
        for bad in ["", ".", "..", "../x", "a/b", "a\\b", "..\\..\\x", "a\0b", "a\nb", "\x1b[2J"] {
            assert!(safe_name(bad).is_err(), "{bad:?}");
        }
        for ok in ["a", ".bashrc", "a..b", "Ödeme raporu.txt", "comet", "com10.txt"] {
            assert!(safe_name(ok).is_ok(), "{ok:?}");
        }
        #[cfg(windows)]
        for bad in ["C:x", "a:stream", "CON", "nul.txt", "COM1.log", "a.", "a ", "a?"] {
            assert!(safe_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn existing_files_are_not_overwritten() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(free_path(d.path(), "a.txt"), d.path().join("a.txt"));
        std::fs::write(d.path().join("a.txt"), "").unwrap();
        std::fs::write(d.path().join("a (1).txt"), "").unwrap();
        std::fs::write(d.path().join(".env"), "").unwrap();
        assert_eq!(free_path(d.path(), "a.txt"), d.path().join("a (2).txt"));
        assert_eq!(free_path(d.path(), ".env"), d.path().join(".env (1)"));
    }

    #[test]
    fn remote_paths_are_joined() {
        assert_eq!(join("/", "a"), "/a");
        assert_eq!(join("/home/u/", "a"), "/home/u/a");
    }
}
