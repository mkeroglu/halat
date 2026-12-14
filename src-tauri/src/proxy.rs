//! SSH/Telnet bağlantısını kurumsal vekil sunucu üzerinden açar.
//! Desteklenen biçimler: `socks5://[kullanıcı:parola@]sunucu:port`, `http://[kullanıcı:parola@]sunucu:port`.
//! Alan adı vekilde çözülür; yerel DNS'e sızmaz.

use std::time::Duration;

use base64::Engine;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

use crate::{
    error::{Error, Result},
    tr,
};

const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, PartialEq)]
pub struct Proxy {
    pub kind: Kind,
    pub host: String,
    pub port: u16,
    pub user: Option<(String, String)>,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Kind {
    Socks5,
    Http,
}

fn bad(url: &str) -> Error {
    Error::msg(tr!(
        "Vekil adresi anlaşılamadı: {url}. Örnek: socks5://10.0.0.1:1080 ya da http://proxy:3128",
        "Could not read the proxy address: {url}. Example: socks5://10.0.0.1:1080 or http://proxy:3128"
    ))
}

/// Boş ya da "direct" ise vekil kullanılmaz.
pub fn parse(url: &str) -> Result<Option<Proxy>> {
    let url = url.trim();
    if url.is_empty() || url.eq_ignore_ascii_case("direct") {
        return Ok(None);
    }
    let (scheme, rest) = url.split_once("://").ok_or_else(|| bad(url))?;
    let kind = match scheme.to_ascii_lowercase().as_str() {
        "socks5" | "socks5h" | "socks" => Kind::Socks5,
        "http" => Kind::Http,
        _ => return Err(bad(url)),
    };
    let rest = rest.trim_end_matches('/');
    let (user, server) = match rest.rsplit_once('@') {
        Some((cred, server)) => {
            let (u, p) = cred.split_once(':').unwrap_or((cred, ""));
            (Some((u.to_owned(), p.to_owned())), server)
        }
        None => (None, rest),
    };
    let (host, port) = server.rsplit_once(':').ok_or_else(|| bad(url))?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port = port.parse().map_err(|_| bad(url))?;
    if host.is_empty() {
        return Err(bad(url));
    }
    Ok(Some(Proxy { kind, host: host.to_owned(), port, user }))
}

/// Vekil varsa onun üzerinden, yoksa doğrudan bağlanır.
pub async fn connect(proxy: Option<&Proxy>, host: &str, port: u16) -> Result<TcpStream> {
    let target = format!("{host}:{port}");
    let work = async {
        let Some(p) = proxy else {
            return TcpStream::connect((host, port)).await.map_err(|e| {
                Error::msg(tr!("{target} adresine bağlanılamadı: {e}", "Could not connect to {target}: {e}"))
            });
        };
        let via = format!("{}:{}", p.host, p.port);
        let mut s = TcpStream::connect((p.host.as_str(), p.port)).await.map_err(|e| {
            Error::msg(tr!("Vekil sunucuya bağlanılamadı ({via}): {e}", "Could not connect to the proxy ({via}): {e}"))
        })?;
        let result = match p.kind {
            Kind::Socks5 => socks5(&mut s, p, host, port).await,
            Kind::Http => http(&mut s, p, host, port).await,
        };
        result.map_err(|e| {
            Error::msg(tr!(
                "Vekil sunucu {target} bağlantısını açmadı ({via}): {e}",
                "The proxy did not open the connection to {target} ({via}): {e}"
            ))
        })?;
        Ok(s)
    };
    let s = tokio::time::timeout(TIMEOUT, work).await.map_err(|_| {
        Error::msg(tr!("{target} yanıt vermedi (zaman aşımı)", "{target} did not respond (timed out)"))
    })??;
    let _ = s.set_nodelay(true);
    Ok(s)
}

async fn socks5(s: &mut TcpStream, p: &Proxy, host: &str, port: u16) -> std::result::Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    let method = if p.user.is_some() { 2 } else { 0 };
    s.write_all(&[5, 1, method]).await.map_err(io)?;
    let mut r = [0u8; 2];
    s.read_exact(&mut r).await.map_err(io)?;
    if r[0] != 5 || r[1] != method {
        return Err(tr!("kimlik yöntemi kabul edilmedi", "authentication method not accepted"));
    }
    if let Some((u, pw)) = &p.user {
        if u.len() > 255 || pw.len() > 255 {
            return Err(tr!("kullanıcı adı ya da parola çok uzun", "username or password too long"));
        }
        let mut m = vec![1, u.len() as u8];
        m.extend_from_slice(u.as_bytes());
        m.push(pw.len() as u8);
        m.extend_from_slice(pw.as_bytes());
        s.write_all(&m).await.map_err(io)?;
        s.read_exact(&mut r).await.map_err(io)?;
        if r[1] != 0 {
            return Err(tr!("kullanıcı adı ya da parola yanlış", "wrong username or password"));
        }
    }
    if host.len() > 255 {
        return Err(tr!("adres çok uzun", "address too long"));
    }
    let mut m = vec![5, 1, 0, 3, host.len() as u8];
    m.extend_from_slice(host.as_bytes());
    m.extend_from_slice(&port.to_be_bytes());
    s.write_all(&m).await.map_err(io)?;
    let mut head = [0u8; 4];
    s.read_exact(&mut head).await.map_err(io)?;
    if head[1] != 0 {
        let code = head[1];
        return Err(tr!("SOCKS hata kodu {code}", "SOCKS error code {code}"));
    }
    let skip = match head[3] {
        1 => 4,
        4 => 16,
        3 => {
            let mut n = [0u8; 1];
            s.read_exact(&mut n).await.map_err(io)?;
            n[0].into()
        }
        _ => return Err(tr!("geçersiz SOCKS yanıtı", "invalid SOCKS reply")),
    };
    let mut rest = vec![0u8; skip + 2];
    s.read_exact(&mut rest).await.map_err(io)?;
    Ok(())
}

async fn http(s: &mut TcpStream, p: &Proxy, host: &str, port: u16) -> std::result::Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    let authority = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    let mut req = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if let Some((u, pw)) = &p.user {
        let token = base64::engine::general_purpose::STANDARD.encode(format!("{u}:{pw}"));
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).await.map_err(io)?;
    // Yanıt başlığını bayt bayt oku: SSH sunucusunun ilk baytları tamponda kaybolmasın.
    let mut reader = BufReader::with_capacity(1, s);
    let mut status = String::new();
    reader.read_line(&mut status).await.map_err(io)?;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await.map_err(io)? == 0 || line == "\r\n" || line == "\n" {
            break;
        }
    }
    let code = status.split_whitespace().nth(1).unwrap_or("");
    if code != "200" {
        let status = status.trim().to_owned();
        return Err(if code == "407" {
            tr!("vekil kimlik doğrulaması istiyor ({status})", "the proxy requires authentication ({status})")
        } else {
            status
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn parses_proxy_urls() {
        assert_eq!(parse("").unwrap(), None);
        assert_eq!(parse("direct").unwrap(), None);
        let p = parse("socks5://u:p@10.0.0.1:1080").unwrap().unwrap();
        assert_eq!((p.kind, p.host.as_str(), p.port), (Kind::Socks5, "10.0.0.1", 1080));
        assert_eq!(p.user, Some(("u".into(), "p".into())));
        let p = parse("http://proxy.lab:3128/").unwrap().unwrap();
        assert_eq!((p.kind, p.host.as_str(), p.port, p.user), (Kind::Http, "proxy.lab", 3128, None));
        assert!(parse("ftp://x:1").is_err());
        assert!(parse("http://proxy").is_err());
    }

    async fn echo_target() -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            s.write_all(b"SSH-2.0-test\r\n").await.unwrap();
            let mut b = [0u8; 4];
            s.read_exact(&mut b).await.unwrap();
            s.write_all(&b).await.unwrap();
        });
        port
    }

    #[tokio::test]
    async fn http_connect_keeps_first_bytes() {
        let target = echo_target().await;
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let mut r = BufReader::new(s);
            let mut first = String::new();
            r.read_line(&mut first).await.unwrap();
            assert!(first.starts_with("CONNECT localhost:"));
            loop {
                let mut l = String::new();
                r.read_line(&mut l).await.unwrap();
                if l == "\r\n" {
                    break;
                }
            }
            let mut s = r.into_inner();
            let mut up = TcpStream::connect(("127.0.0.1", target)).await.unwrap();
            // Başlıkla aynı pakette veri gönder: istemci bunu kaybetmemeli.
            let mut hello = [0u8; 14];
            up.read_exact(&mut hello).await.unwrap();
            let mut resp = b"HTTP/1.1 200 Connection established\r\n\r\n".to_vec();
            resp.extend_from_slice(&hello);
            s.write_all(&resp).await.unwrap();
            tokio::io::copy_bidirectional(&mut s, &mut up).await.ok();
        });
        let p = parse(&format!("http://127.0.0.1:{port}")).unwrap();
        let mut s = connect(p.as_ref(), "localhost", target).await.unwrap();
        let mut hello = [0u8; 14];
        s.read_exact(&mut hello).await.unwrap();
        assert_eq!(&hello, b"SSH-2.0-test\r\n");
        s.write_all(b"ping").await.unwrap();
        let mut b = [0u8; 4];
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(&b, b"ping");
    }

    #[tokio::test]
    async fn socks5_through_halat_tunnel_server() {
        let target = echo_target().await;
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = [0u8; 3];
            s.read_exact(&mut b).await.unwrap();
            s.write_all(&[5, 0]).await.unwrap();
            let mut head = [0u8; 5];
            s.read_exact(&mut head).await.unwrap();
            assert_eq!(head[3], 3, "alan adı vekile gitmeli");
            let mut name = vec![0u8; head[4] as usize + 2];
            s.read_exact(&mut name).await.unwrap();
            s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            let mut up = TcpStream::connect(("127.0.0.1", target)).await.unwrap();
            tokio::io::copy_bidirectional(&mut s, &mut up).await.ok();
        });
        let p = parse(&format!("socks5://127.0.0.1:{port}")).unwrap();
        let mut s = connect(p.as_ref(), "localhost", target).await.unwrap();
        let mut hello = [0u8; 14];
        s.read_exact(&mut hello).await.unwrap();
        assert_eq!(&hello, b"SSH-2.0-test\r\n");
    }
}
