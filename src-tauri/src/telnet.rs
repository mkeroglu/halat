//! Telnet istemcisi (RFC 854): ağ cihazları ve eski sistemler için.
//! Telnet şifresizdir; arayüz bunu bağlanmadan önce söyler.

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::mpsc,
};

use crate::{
    error::Result,
    model::Host,
    proxy,
    session::{Cmd, Event, Ui},
    tr,
};

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;

#[derive(Default)]
enum State {
    #[default]
    Data,
    Iac,
    Verb(u8),
    Sub,
    SubIac,
}

/// Sunucudan gelen akışı ekrana gidecek veriyle sunucuya gidecek yanıtlara ayırır.
pub struct Telnet {
    state: State,
    sub: Vec<u8>,
    /// Sunucunun açtığını kabul ettiğimiz seçenekler (WILL)
    remote: [bool; 256],
    /// Bizim açtığımız seçenekler (DO isteğine WILL dedik)
    local: [bool; 256],
    pub size: (u16, u16),
}

impl Default for Telnet {
    fn default() -> Self {
        Self { state: State::Data, sub: vec![], remote: [false; 256], local: [false; 256], size: (80, 24) }
    }
}

impl Telnet {
    pub fn naws_on(&self) -> bool {
        self.local[NAWS as usize]
    }

    pub fn naws(&self) -> Vec<u8> {
        let (c, r) = self.size;
        let mut out = vec![IAC, SB, NAWS];
        for b in c.to_be_bytes().into_iter().chain(r.to_be_bytes()) {
            out.push(b);
            if b == IAC {
                out.push(IAC);
            }
        }
        out.extend_from_slice(&[IAC, SE]);
        out
    }

    pub fn feed(&mut self, input: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let (mut out, mut reply) = (Vec::with_capacity(input.len()), Vec::new());
        for &b in input {
            self.state = match std::mem::take(&mut self.state) {
                State::Data if b == IAC => State::Iac,
                State::Data => {
                    out.push(b);
                    State::Data
                }
                State::Iac => match b {
                    IAC => {
                        out.push(IAC);
                        State::Data
                    }
                    WILL | WONT | DO | DONT => State::Verb(b),
                    SB => {
                        self.sub.clear();
                        State::Sub
                    }
                    _ => State::Data,
                },
                State::Verb(v) => {
                    self.negotiate(v, b, &mut reply);
                    State::Data
                }
                State::Sub if b == IAC => State::SubIac,
                State::Sub => {
                    if self.sub.len() < 64 {
                        self.sub.push(b);
                    }
                    State::Sub
                }
                State::SubIac if b == SE => {
                    if self.sub.as_slice() == [TTYPE, 1] {
                        reply.extend_from_slice(&[IAC, SB, TTYPE, 0]);
                        reply.extend_from_slice(b"XTERM-256COLOR");
                        reply.extend_from_slice(&[IAC, SE]);
                    }
                    State::Data
                }
                State::SubIac => {
                    if b == IAC && self.sub.len() < 64 {
                        self.sub.push(IAC);
                    }
                    State::Sub
                }
            };
        }
        (out, reply)
    }

    /// Yalnızca durum değişince yanıt verilir; böylece iki taraf sonsuz döngüye girmez.
    fn negotiate(&mut self, verb: u8, opt: u8, reply: &mut Vec<u8>) {
        let i = opt as usize;
        match verb {
            WILL => {
                let accept = matches!(opt, ECHO | SGA);
                if accept != self.remote[i] || !accept {
                    self.remote[i] = accept;
                    reply.extend_from_slice(&[IAC, if accept { DO } else { DONT }, opt]);
                }
            }
            WONT => {
                if self.remote[i] {
                    self.remote[i] = false;
                    reply.extend_from_slice(&[IAC, DONT, opt]);
                }
            }
            DO => {
                let accept = matches!(opt, SGA | TTYPE | NAWS);
                if accept != self.local[i] || !accept {
                    self.local[i] = accept;
                    reply.extend_from_slice(&[IAC, if accept { WILL } else { WONT }, opt]);
                    if accept && opt == NAWS {
                        reply.extend_from_slice(&self.naws());
                    }
                }
            }
            _ => {
                if self.local[i] {
                    self.local[i] = false;
                    reply.extend_from_slice(&[IAC, WONT, opt]);
                }
            }
        }
    }
}

/// Klavyeden gelen veri: IAC ikilenir, tek başına CR "CR NUL" olur (NVT kuralı).
pub fn encode(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() + 4);
    for (i, &b) in input.iter().enumerate() {
        out.push(b);
        if b == IAC {
            out.push(IAC);
        } else if b == b'\r' && input.get(i + 1) != Some(&b'\n') {
            out.push(0);
        }
    }
    out
}

pub async fn run(host: Host, proxy_url: String, mut rx: mpsc::UnboundedReceiver<Cmd>, ui: Ui, size: (u16, u16)) {
    let result: Result<Option<String>> = async {
        let target = format!("{}:{}", host.address.trim(), host.port);
        ui.status(tr!("Bağlanılıyor: {target}", "Connecting: {target}"));
        let proxy = proxy::parse(&proxy_url)?;
        let tcp = tokio::select! {
            s = proxy::connect(proxy.as_ref(), host.address.trim(), host.port) => s?,
            _ = wait_close(&mut rx) => return Ok(None),
        };
        let (mut read, mut write) = tcp.into_split();
        let mut t = Telnet { size, ..Default::default() };
        let _ = ui.events.send(Event::Connected);
        if !host.startup.trim().is_empty() {
            write.write_all(&encode(format!("{}\r", host.startup.trim_end()).as_bytes())).await?;
        }
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            tokio::select! {
                n = async { ui.flow.ready().await; read.read(&mut buf).await } => {
                    let n = n?;
                    if n == 0 {
                        return Ok(None);
                    }
                    let (out, reply) = t.feed(&buf[..n]);
                    if !out.is_empty() {
                        ui.output(&out);
                    }
                    if !reply.is_empty() {
                        write.write_all(&reply).await?;
                    }
                }
                cmd = rx.recv() => match cmd {
                    Some(Cmd::Data(d)) => write.write_all(&encode(&d)).await?,
                    Some(Cmd::Resize(c, r)) => {
                        t.size = (c, r);
                        if t.naws_on() {
                            write.write_all(&t.naws()).await?;
                        }
                    }
                    Some(Cmd::Close) | None => return Ok(None),
                },
            }
        }
    }
    .await;
    ui.closed(match result {
        Ok(r) => r,
        Err(e) => Some(e.to_string()),
    });
}

/// Bağlanırken kapatma isteği gelirse döner; boyut değişikliklerini yok sayar.
pub async fn wait_close(rx: &mut mpsc::UnboundedReceiver<Cmd>) {
    while let Some(cmd) = rx.recv().await {
        if matches!(cmd, Cmd::Close) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiates_once_and_answers_terminal_type() {
        let mut t = Telnet { size: (100, 30), ..Default::default() };
        let (out, reply) = t.feed(&[b'a', IAC, WILL, ECHO, IAC, DO, NAWS, IAC, DO, 5, b'b']);
        assert_eq!(out, b"ab");
        assert_eq!(reply, [IAC, DO, ECHO, IAC, WILL, NAWS, IAC, SB, NAWS, 0, 100, 0, 30, IAC, SE, IAC, WONT, 5]);
        // Aynı istek tekrar gelirse yanıt verilmez.
        assert!(t.feed(&[IAC, WILL, ECHO, IAC, DO, NAWS]).1.is_empty());
        let (_, reply) = t.feed(&[IAC, SB, TTYPE, 1, IAC, SE]);
        assert_eq!(&reply[4..18], b"XTERM-256COLOR");
    }

    #[test]
    fn escapes_iac_in_data_and_window_size() {
        let mut t = Telnet::default();
        assert_eq!(t.feed(&[IAC, IAC, b'x']).0, [IAC, b'x']);
        assert_eq!(encode(&[IAC, b'\r', b'a', b'\r', b'\n']), [IAC, IAC, b'\r', 0, b'a', b'\r', b'\n']);
        t.size = (255, 24);
        assert_eq!(t.naws(), [IAC, SB, NAWS, 0, IAC, IAC, 0, 24, IAC, SE]);
    }
}
