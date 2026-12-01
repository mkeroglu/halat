//! Port yönlendirme: yerel, uzak ve SOCKS5.
//!
//! Her tünel kendi SSH bağlantısını kullanır. russh, veri işlenmeden alım penceresini yenilediği
//! için veriyi okumayan bir istemci bütün bağlantıyı durdurabilir; ayrı bağlantı sayesinde
//! terminaller etkilenmez. Tünel içinde de her TCP bağlantısının sınırlı bir tamponu vardır.
//! Tampon dolu kalırsa yalnızca o TCP bağlantısı kapatılır.

use std::{
    io,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use russh::{client::Msg, Channel, ChannelMsg};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, Notify},
    task::JoinSet,
};

use crate::{
    error::{Error, Result},
    model::{Host, Tunnel, TunnelKind},
    session::{Cmd, Event, Ui},
    ssh::{self, Conn},
    tr, App,
};

const SPOOL_LIMIT: usize = 16 * 1024 * 1024;
pub const STALL: Duration = Duration::from_secs(10);
const SOCKS_TIMEOUT: Duration = Duration::from_secs(10);

pub fn validate(t: &Tunnel) -> Result<()> {
    let needs_target = t.kind != TunnelKind::Dynamic;
    if t.bind_address.trim().is_empty() || t.bind_port == 0 {
        return Err(Error::msg(tr!("Dinleme adresi ve portu gerekli", "A listen address and port are required")));
    }
    if needs_target && (t.target_host.trim().is_empty() || t.target_port == 0) {
        return Err(Error::msg(tr!("Hedef adres ve port gerekli", "A target address and port are required")));
    }
    Ok(())
}

pub async fn run(app: Arc<App>, tunnel: Tunnel, host: Host, mut rx: mpsc::UnboundedReceiver<Cmd>, ui: Ui) {
    let reason = serve(&app, &tunnel, &host, &mut rx, &ui).await.err().map(|e| e.to_string());
    ui.closed(reason);
}

async fn serve(app: &Arc<App>, t: &Tunnel, host: &Host, rx: &mut mpsc::UnboundedReceiver<Cmd>, ui: &Ui) -> Result<()> {
    validate(t)?;
    let bind = t.bind_address.trim();
    // Port doluysa kimlik doğrulama istemeden hata ver.
    let listener = match t.kind {
        TunnelKind::Remote => None,
        _ => Some(TcpListener::bind((bind, t.bind_port)).await.map_err(|e| {
            let port = t.bind_port;
            Error::msg(tr!("{bind}:{port} dinlenemiyor: {e}", "Cannot listen on {bind}:{port}: {e}"))
        })?),
    };
    let forward_to = (t.kind == TunnelKind::Remote).then(|| (t.target_host.trim().to_owned(), t.target_port));
    let Some(conn) = ssh::connect(app, host, ui, forward_to, rx, &mut (0, 0)).await? else {
        return Ok(());
    };
    let conn = Arc::new(conn);
    if t.kind == TunnelKind::Remote {
        if let Err(e) = conn.handle().tcpip_forward(bind, t.bind_port.into()).await {
            conn.close().await;
            return Err(Error::msg(tr!(
                "Sunucu uzak port yönlendirmeyi reddetti: {e}",
                "The server refused remote port forwarding: {e}"
            )));
        }
    }
    let _ = ui.events.send(Event::Connected);

    let mut clients = JoinSet::new();
    let mut health = tokio::time::interval(Duration::from_secs(2));
    let result = loop {
        let accept = async {
            match &listener {
                Some(l) => l.accept().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            cmd = rx.recv() => if matches!(cmd, Some(Cmd::Close) | None) { break Ok(()) },
            _ = health.tick() => if conn.handle().is_closed() {
                break Err(Error::msg(tr!("Bağlantı koptu", "Connection lost")));
            },
            Some(_) = clients.join_next() => {}
            r = accept => match r {
                Ok((tcp, _)) => {
                    let _ = tcp.set_nodelay(true);
                    let target = (t.kind == TunnelKind::Local)
                        .then(|| (t.target_host.trim().to_owned(), t.target_port));
                    clients.spawn(client(conn.clone(), tcp, target));
                }
                // Dosya tanıtıcısı tükenmesi gibi geçici hatalarda tüneli kapatma.
                Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
            },
        }
    };
    clients.shutdown().await;
    conn.close().await;
    result
}

async fn client(conn: Arc<Conn>, mut tcp: TcpStream, target: Option<(String, u16)>) {
    let socks = target.is_none();
    let (host, port) = match target {
        Some(t) => t,
        None => match tokio::time::timeout(SOCKS_TIMEOUT, socks_request(&mut tcp)).await {
            Ok(Ok(t)) => t,
            _ => return,
        },
    };
    match conn.handle().channel_open_direct_tcpip(host, port.into(), "127.0.0.1", 0).await {
        Ok(channel) => {
            if socks && tcp.write_all(&socks_reply(0)).await.is_err() {
                return;
            }
            pump(channel, tcp).await;
        }
        Err(_) if socks => {
            let _ = tcp.write_all(&socks_reply(5)).await;
        }
        Err(_) => {}
    }
}

fn socks_reply(code: u8) -> [u8; 10] {
    [5, code, 0, 1, 0, 0, 0, 0, 0, 0]
}

/// SOCKS5 el sıkışması (RFC 1928): kimlik doğrulamasız CONNECT.
/// Alan adları sunucuda çözülür, yerel DNS'e sızmaz.
async fn socks_request(s: &mut TcpStream) -> io::Result<(String, u16)> {
    let bad = |m: &str| io::Error::new(io::ErrorKind::InvalidData, m.to_owned());
    let mut head = [0u8; 2];
    s.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Err(bad("SOCKS5 değil"));
    }
    let mut methods = vec![0u8; head[1].into()];
    s.read_exact(&mut methods).await?;
    if !methods.contains(&0) {
        s.write_all(&[5, 0xff]).await?;
        return Err(bad("desteklenmeyen kimlik yöntemi"));
    }
    s.write_all(&[5, 0]).await?;

    let mut req = [0u8; 4];
    s.read_exact(&mut req).await?;
    if req[0] != 5 || req[1] != 1 {
        s.write_all(&socks_reply(7)).await?;
        return Err(bad("yalnızca CONNECT desteklenir"));
    }
    let host = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            s.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        4 => {
            let mut a = [0u8; 16];
            s.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        3 => {
            let mut name = vec![0u8; s.read_u8().await?.into()];
            s.read_exact(&mut name).await?;
            String::from_utf8(name).map_err(|_| bad("geçersiz alan adı"))?
        }
        _ => {
            s.write_all(&socks_reply(8)).await?;
            return Err(bad("geçersiz adres türü"));
        }
    };
    Ok((host, s.read_u16().await?))
}

#[derive(Default)]
struct Spool {
    bytes: AtomicUsize,
    drained: Notify,
}

impl Spool {
    async fn below_limit(&self) {
        while self.bytes.load(Ordering::Acquire) > SPOOL_LIMIT {
            self.drained.notified().await;
        }
    }
}

/// SSH kanalı ile TCP bağlantısı arasında iki yönlü aktarım.
pub async fn pump(channel: Channel<Msg>, tcp: TcpStream) {
    let (mut from_ssh, to_ssh) = channel.split();
    let (mut tcp_read, mut tcp_write) = tcp.into_split();
    let spool = Arc::new(Spool::default());
    let (tx, mut queue) = mpsc::unbounded_channel();

    let drain = {
        let spool = spool.clone();
        async move {
            while let Some(msg) = from_ssh.wait().await {
                match msg {
                    ChannelMsg::Data { data } => {
                        spool.bytes.fetch_add(data.len(), Ordering::AcqRel);
                        if tx.send(data).is_err() {
                            return Err(());
                        }
                        if tokio::time::timeout(STALL, spool.below_limit()).await.is_err() {
                            return Err(()); // istemci okumuyor
                        }
                    }
                    ChannelMsg::Eof => return Ok(false),
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok(true)
        }
    };
    let deliver = async {
        while let Some(data) = queue.recv().await {
            tcp_write.write_all(&data).await.map_err(|_| ())?;
            spool.bytes.fetch_sub(data.len(), Ordering::AcqRel);
            spool.drained.notify_one();
        }
        tcp_write.shutdown().await.map_err(|_| ())
    };
    let upload = async {
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match tcp_read.read(&mut buf).await {
                Ok(0) => return to_ssh.eof().await.map_err(|_| ()),
                Ok(n) => to_ssh.data_bytes(buf[..n].to_vec()).await.map_err(|_| ())?,
                Err(_) => return Err(()),
            }
        }
    };
    {
        let download = async { tokio::try_join!(drain, deliver).map(|(closed, _)| closed) };
        tokio::pin!(download, upload);
        tokio::select! {
            r = &mut download => if r == Ok(false) {
                // Sunucu yalnızca gönderimi bitirdi; istemcinin verisi sürebilir.
                let _ = upload.await;
            },
            r = &mut upload => if r.is_ok() {
                let _ = download.await;
            },
        }
    }
    let _ = to_ssh.close().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn socks(input: &[u8]) -> io::Result<(String, u16)> {
        let l = TcpListener::bind("127.0.0.1:0").await?;
        let mut c = TcpStream::connect(l.local_addr()?).await?;
        let (mut s, _) = l.accept().await?;
        c.write_all(input).await?;
        c.shutdown().await?;
        socks_request(&mut s).await
    }

    #[tokio::test]
    async fn socks5_requests() {
        let name = b"\x05\x01\x00\x05\x01\x00\x03\x08db.local\x15\x38";
        assert_eq!(socks(name).await.unwrap(), ("db.local".into(), 5432));
        let v4 = b"\x05\x02\x00\x02\x05\x01\x00\x01\x0a\x00\x00\x01\x00\x50";
        assert_eq!(socks(v4).await.unwrap(), ("10.0.0.1".into(), 80));
        assert!(socks(b"\x04\x01").await.is_err());
        assert!(socks(b"\x05\x01\x02").await.is_err(), "yalnızca parola yöntemi sunan istemci");
        assert!(socks(b"\x05\x01\x00\x05\x02\x00\x01").await.is_err(), "BIND desteklenmez");
    }
}
