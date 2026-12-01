//! Yerel kabuk (portable-pty).

use std::{
    io::{Read, Write},
    sync::Arc,
};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tokio::sync::mpsc;

use crate::{
    error::{Error, Result},
    session::{Cmd, Event, Sessions, Ui},
    tr,
};

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Varsayılan kabuk
pub fn shell() -> CommandBuilder {
    #[cfg(windows)]
    return CommandBuilder::new("powershell.exe");
    #[cfg(not(windows))]
    CommandBuilder::new_default_prog()
}

pub fn open(
    mut cmd: CommandBuilder,
    sessions: Arc<Sessions>,
    id: u32,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    ui: Ui,
    cols: u16,
    rows: u16,
) -> Result<()> {
    let err =
        |e: anyhow::Error| Error::msg(tr!("Yerel terminal açılamadı: {e}", "Could not open the local terminal: {e}"));
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(err)?;

    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env_remove("BW_SESSION");
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        cmd.cwd(home);
    }

    let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let mut writer = pair.master.take_writer().map_err(err)?;
    let mut killer = child.clone_killer();
    let master = pair.master;
    let _ = ui.events.send(Event::Connected);

    // Yazma ve boyutlandırma. Kanal kapanınca master düşer, okuyucu da sonlanır.
    std::thread::spawn(move || {
        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                Cmd::Data(d) => {
                    if writer.write_all(&d).and_then(|_| writer.flush()).is_err() {
                        break;
                    }
                }
                Cmd::Resize(c, r) => {
                    let _ = master.resize(size(c, r));
                }
                Cmd::Close => break,
            }
        }
        let _ = killer.kill();
    });

    let out = ui.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            out.output(&buf[..n]);
            out.flow.ready_blocking();
        }
    });

    // Windows'ta ConPTY okuyucusu süreç bitince kapanmaz; bu yüzden bitişi süreç belirler.
    std::thread::spawn(move || {
        let _ = child.wait();
        ui.closed(None);
        sessions.remove(id);
    });
    Ok(())
}
