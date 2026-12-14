//! Açık oturumların kaydı, akış kontrolü ve arayüze sorulan sorular.

use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Condvar, Mutex,
    },
};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::{mpsc, oneshot, Notify};
use zeroize::Zeroizing;

use crate::{
    error::{Error, Result},
    ssh::Conn,
    tr,
};

/// Arayüzün henüz çizmediği en fazla veri. Aşılırsa okuma durur (ör. `yes` komutu belleği şişiremez).
const HIGH_WATER: usize = 1024 * 1024;

pub enum Cmd {
    Data(Vec<u8>),
    Resize(u16, u16),
    Close,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Status {
        text: String,
    },
    Connected,
    Closed {
        reason: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    HostKey {
        prompt_id: u32,
        address: String,
        algorithm: String,
        fingerprint: String,
    },
    #[serde(rename_all = "camelCase")]
    Prompt {
        prompt_id: u32,
        title: String,
        fields: Vec<Field>,
    },
}

#[derive(Clone, Serialize)]
pub struct Field {
    pub label: String,
    pub echo: bool,
}

#[derive(Default)]
pub struct Flow {
    pending: Mutex<usize>,
    closed: AtomicBool,
    cond: Condvar,
    notify: Notify,
}

impl Flow {
    pub fn add(&self, n: usize) {
        *self.pending.lock().unwrap() += n;
    }

    pub fn ack(&self, n: usize) {
        let mut p = self.pending.lock().unwrap();
        *p = p.saturating_sub(n);
        drop(p);
        self.cond.notify_all();
        self.notify.notify_one();
    }

    pub fn is_full(&self) -> bool {
        !self.closed.load(Ordering::Acquire) && *self.pending.lock().unwrap() >= HIGH_WATER
    }

    /// Oturum kapandı: artık onay gelmeyecek, bekleyen okuyucuyu serbest bırak.
    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.ack(0);
    }

    pub async fn ready(&self) {
        while self.is_full() {
            self.notify.notified().await;
        }
    }

    pub fn ready_blocking(&self) {
        let mut p = self.pending.lock().unwrap();
        while !self.closed.load(Ordering::Acquire) && *p >= HIGH_WATER {
            p = self.cond.wait(p).unwrap();
        }
    }
}

pub type Reply = Option<Vec<Zeroizing<String>>>;

#[derive(Default)]
pub struct Prompts {
    next: AtomicU32,
    waiting: Mutex<HashMap<u32, oneshot::Sender<Reply>>>,
}

impl Prompts {
    fn open(&self) -> (u32, oneshot::Receiver<Reply>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        (id, rx)
    }

    pub fn reply(&self, id: u32, reply: Reply) {
        if let Some(tx) = self.waiting.lock().unwrap().remove(&id) {
            let _ = tx.send(reply);
        }
    }
}

/// Oturum kaydı. Renk ve imleç kodları ayıklanır, dosyaya düz metin yazılır.
#[derive(Default)]
pub struct Recorder(Mutex<Option<strip_ansi_escapes::Writer<File>>>);

impl Recorder {
    pub fn start(&self, file: File) {
        *self.0.lock().unwrap() = Some(strip_ansi_escapes::Writer::new(file));
    }

    pub fn stop(&self) {
        if let Some(mut w) = self.0.lock().unwrap().take() {
            let _ = w.flush();
        }
    }

    fn write(&self, bytes: &[u8]) {
        let mut slot = self.0.lock().unwrap();
        if let Some(w) = slot.as_mut() {
            // Disk dolduysa kaydı bırak, oturumu etkileme.
            if w.write_all(bytes).and_then(|_| w.flush()).is_err() {
                *slot = None;
            }
        }
    }
}

/// Bir oturumun arayüzle konuştuğu uç.
#[derive(Clone)]
pub struct Ui {
    /// Jump host zincirinde sorunun hangi sunucuya ait olduğunu gösterir.
    pub context: String,
    pub recorder: Arc<Recorder>,
    pub events: Channel<Event>,
    pub data: Channel<InvokeResponseBody>,
    pub flow: Arc<Flow>,
    pub prompts: Arc<Prompts>,
}

impl Ui {
    pub fn status(&self, text: impl Into<String>) {
        let _ = self.events.send(Event::Status { text: text.into() });
    }

    pub fn output(&self, bytes: &[u8]) {
        self.recorder.write(bytes);
        self.flow.add(bytes.len());
        let _ = self.data.send(InvokeResponseBody::Raw(bytes.to_vec()));
    }

    pub fn closed(&self, reason: Option<String>) {
        if let Some(r) = &reason {
            let context = if self.context.is_empty() { String::new() } else { format!("{}: ", self.context) };
            crate::diag::log("warn", &format!("oturum kapandı: {context}{r}"));
        }
        let _ = self.events.send(Event::Closed { reason });
    }

    /// Kullanıcıya alan sorar; vazgeçerse hata döner.
    pub async fn ask(&self, title: impl Into<String>, fields: Vec<Field>) -> Result<Vec<Zeroizing<String>>> {
        let expected = fields.len();
        let (prompt_id, rx) = self.prompts.open();
        let mut title = title.into();
        if !self.context.is_empty() {
            title = format!("{} · {title}", self.context);
        }
        let _ = self.events.send(Event::Prompt { prompt_id, title, fields });
        match rx.await {
            Ok(Some(v)) if v.len() == expected => Ok(v),
            _ => Err(Error::msg(tr!("Kimlik doğrulama iptal edildi", "Authentication was cancelled"))),
        }
    }

    pub async fn ask_secret(&self, title: impl Into<String>, label: &str) -> Result<Zeroizing<String>> {
        let mut v = self.ask(title, vec![Field { label: label.into(), echo: false }]).await?;
        Ok(v.remove(0))
    }

    pub async fn confirm_host_key(&self, address: String, algorithm: String, fingerprint: String) -> bool {
        let (prompt_id, rx) = self.prompts.open();
        let _ = self.events.send(Event::HostKey { prompt_id, address, algorithm, fingerprint });
        matches!(rx.await, Ok(Some(_)))
    }
}

struct Entry {
    tx: mpsc::UnboundedSender<Cmd>,
    flow: Arc<Flow>,
    recorder: Arc<Recorder>,
    /// Bağlantı kurulunca dolar; SFTP ve sunucu durumu aynı bağlantıyı kullanır.
    conn: Option<Arc<Conn>>,
}

#[derive(Default)]
pub struct Sessions {
    next: AtomicU32,
    map: Mutex<HashMap<u32, Entry>>,
}

impl Sessions {
    pub fn open(&self, ui: &Ui) -> (u32, mpsc::UnboundedReceiver<Cmd>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        let entry = Entry { tx, flow: ui.flow.clone(), recorder: ui.recorder.clone(), conn: None };
        self.map.lock().unwrap().insert(id, entry);
        (id, rx)
    }

    pub fn send(&self, id: u32, cmd: Cmd) {
        if let Some(e) = self.map.lock().unwrap().get(&id) {
            let _ = e.tx.send(cmd);
        }
    }

    pub fn ack(&self, id: u32, n: usize) {
        if let Some(e) = self.map.lock().unwrap().get(&id) {
            e.flow.ack(n);
        }
    }

    pub fn recorder(&self, id: u32) -> Result<Arc<Recorder>> {
        let map = self.map.lock().unwrap();
        map.get(&id).map(|e| e.recorder.clone()).ok_or_else(not_connected)
    }

    pub fn set_conn(&self, id: u32, conn: Arc<Conn>) {
        if let Some(e) = self.map.lock().unwrap().get_mut(&id) {
            e.conn = Some(conn);
        }
    }

    pub fn conn(&self, id: u32) -> Result<Arc<Conn>> {
        self.map.lock().unwrap().get(&id).and_then(|e| e.conn.clone()).ok_or_else(not_connected)
    }

    pub fn remove(&self, id: u32) {
        if let Some(e) = self.map.lock().unwrap().remove(&id) {
            e.flow.close();
            e.recorder.stop();
        }
    }
}

fn not_connected() -> Error {
    Error::msg(tr!("Bu panelde açık bir SSH bağlantısı yok", "This pane has no open SSH connection"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn flow_blocks_until_acked() {
        let f = Arc::new(Flow::default());
        f.add(HIGH_WATER);
        assert!(f.is_full());
        let g = f.clone();
        let t = tokio::spawn(async move { g.ready().await });
        tokio::task::yield_now().await;
        assert!(!t.is_finished());
        f.ack(1);
        t.await.unwrap();
    }

    #[tokio::test]
    async fn prompt_reply_reaches_waiter() {
        let p = Prompts::default();
        let (id, rx) = p.open();
        p.reply(id, Some(vec![Zeroizing::new("x".into())]));
        assert_eq!(rx.await.unwrap().unwrap()[0].as_str(), "x");
        p.reply(id, None); // ikinci yanıt yok sayılır
    }

    #[test]
    fn recorder_strips_escape_codes_across_chunks() {
        let f = tempfile::NamedTempFile::new().unwrap();
        let r = Recorder::default();
        r.write(b"kayit oncesi");
        r.start(f.reopen().unwrap());
        r.write(b"a\x1b[3");
        r.write(b"1mkirmizi\x1b[0m\n");
        r.stop();
        r.write(b"kayit sonrasi");
        assert_eq!(std::fs::read_to_string(f.path()).unwrap(), "akirmizi\n");
    }
}
