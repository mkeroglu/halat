//! Terminalin SSH bağlantısı üzerinden sunucu durumu ve terminalin bulunduğu klasör.
//! Sunucuya bir şey kurulmaz, yalnızca /proc okunur (Linux).

use std::time::Duration;

use russh::ChannelMsg;
use serde::Serialize;
use tauri::ipc::Channel as IpcChannel;

use crate::{
    error::{Error, Result},
    ssh::Conn,
    tr,
};

const EXEC_LIMIT: usize = 256 * 1024;

/// Tek uzun komut: her ölçümde yeni oturum açıp sunucu günlüklerini doldurmaz.
/// Kanal kapanınca yazma hatası döngüyü bitirir. Betikte tek tırnak kullanılmaz.
const STATS: &str = r#"sh -c '[ -r /proc/stat ] || { echo NOPROC; exit; }
while :; do
  head -n 1 /proc/stat && grep -E "^(MemTotal|MemAvailable):" /proc/meminfo && echo "load $(cat /proc/loadavg)" &&
  echo "disk $(df -Pk / | tail -n 1)" && echo "@@" || exit
  sleep 4
done'"#;

/// Aynı sshd sürecinin altındaki, terminali olan sürecin (panelin kabuğu) klasörü.
const CWD: &str = r#"sh -c 'p=$$
while [ "$p" -gt 1 ]; do
  read -r c < /proc/$p/comm || exit
  case $c in sshd*) break ;; esac
  p=$(sed -n "s/^PPid:[[:space:]]*//p" /proc/$p/status)
done
[ "$p" -gt 1 ] || exit
for d in /proc/[0-9]*; do
  s=$(cat $d/stat 2>/dev/null) || continue
  set -- ${s##*) }
  if [ "$2" = "$p" ] && [ "$5" != 0 ]; then readlink $d/cwd; exit; fi
done' 2>/dev/null"#;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub supported: bool,
    /// Yüzde; iki ölçüm gerektiği için ilkinde boştur.
    pub cpu: Option<f64>,
    pub mem_total: u64,
    pub mem_used: u64,
    pub disk_total: u64,
    pub disk_used: u64,
    pub load: f64,
}

/// (toplam, boşta) işlemci sayaçları
type Cpu = (u64, u64);

fn parse(block: &str, previous: &mut Option<Cpu>) -> Stats {
    let mut s = Stats { supported: true, ..Default::default() };
    let mut available = 0;
    for line in block.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        let num = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        match f.first().copied() {
            Some("cpu") => {
                // guest alanları user/nice içinde zaten sayılır
                let total = (1..=8).map(num).sum();
                let now = (total, num(4) + num(5));
                if let Some((t, i)) = previous.replace(now) {
                    let (dt, di) = (now.0.saturating_sub(t), now.1.saturating_sub(i));
                    if dt > 0 {
                        s.cpu = Some(100.0 * dt.saturating_sub(di) as f64 / dt as f64);
                    }
                }
            }
            Some("MemTotal:") => s.mem_total = num(1) * 1024,
            Some("MemAvailable:") => available = num(1) * 1024,
            Some("load") => s.load = f.get(1).and_then(|v| v.parse().ok()).unwrap_or(0.0),
            Some("disk") => {
                s.disk_total = num(2) * 1024;
                s.disk_used = num(3) * 1024;
            }
            _ => {}
        }
    }
    s.mem_used = s.mem_total.saturating_sub(available);
    s
}

/// Arayüz `stop` gönderene ya da bağlantı kapanana kadar ölçüm yollar.
pub async fn stats(conn: &Conn, out: IpcChannel<Stats>, stop: tokio::sync::oneshot::Receiver<()>) -> Result<()> {
    let mut ch = conn.handle().channel_open_session().await?;
    ch.exec(true, STATS).await?;
    let (mut buf, mut previous) = (String::new(), None);
    let read = async {
        while let Some(msg) = ch.wait().await {
            let ChannelMsg::Data { data } = msg else { continue };
            buf.push_str(&String::from_utf8_lossy(&data));
            if buf.trim() == "NOPROC" || buf.len() > EXEC_LIMIT {
                let _ = out.send(Stats::default());
                return;
            }
            while let Some(end) = buf.find("@@\n") {
                let block: String = buf.drain(..end + 3).collect();
                let _ = out.send(parse(&block, &mut previous));
            }
        }
    };
    tokio::select! {
        _ = read => {}
        _ = stop => {}
    }
    let _ = ch.close().await;
    Ok(())
}

/// Kısa bir komut çalıştırır; (çıktı, çıkış kodu) döner.
pub async fn exec(conn: &Conn, command: &str) -> Result<(String, Option<u32>)> {
    let mut ch = conn.handle().channel_open_session().await?;
    ch.exec(true, command).await?;
    let (mut out, mut code) = (Vec::new(), None);
    let read = async {
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    out.extend_from_slice(&data);
                    if out.len() > EXEC_LIMIT {
                        break;
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), read)
        .await
        .map_err(|_| Error::msg(tr!("Sunucu komuta yanıt vermedi", "The server did not answer the command")))?;
    Ok((String::from_utf8_lossy(&out).trim().to_owned(), code))
}

pub async fn cwd(conn: &Conn) -> Result<String> {
    let fail = || {
        Error::msg(tr!(
            "Terminalin klasörü bulunamadı. Bu özellik Linux sunucularda çalışır.",
            "Could not find the terminal's folder. This works on Linux servers."
        ))
    };
    let mut ch = conn.handle().channel_open_session().await?;
    ch.exec(true, CWD).await?;
    let mut out = Vec::new();
    let read = async {
        while let Some(msg) = ch.wait().await {
            if let ChannelMsg::Data { data } = msg {
                out.extend_from_slice(&data);
                if out.len() > EXEC_LIMIT {
                    break;
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(8), read).await.map_err(|_| fail())?;
    let path = String::from_utf8(out).map_err(|_| fail())?;
    let path = path.strip_suffix('\n').unwrap_or(&path);
    if path.starts_with('/') {
        Ok(path.to_owned())
    } else {
        Err(fail())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stats_are_parsed_and_cpu_needs_two_samples() {
        let block = |user: u64, idle: u64| {
            format!(
                "cpu  {user} 0 0 {idle} 0 0 0 0 99 99\nMemTotal: 1000 kB\nMemAvailable: 400 kB\n\
                 load 0.42 0.1 0.1 1/99 1234\ndisk /dev/sda1 2000 500 1500 25% /\n@@\n"
            )
        };
        let mut prev = None;
        let first = parse(&block(100, 900), &mut prev);
        assert_eq!((first.cpu, first.load), (None, 0.42));
        assert_eq!((first.mem_total, first.mem_used), (1000 * 1024, 600 * 1024));
        assert_eq!((first.disk_total, first.disk_used), (2000 * 1024, 500 * 1024));
        assert_eq!(parse(&block(125, 975), &mut prev).cpu, Some(25.0));
    }

    #[test]
    fn scripts_survive_quoting() {
        for script in [STATS, CWD] {
            assert_eq!(script.matches('\'').count(), 2);
        }
    }
}
