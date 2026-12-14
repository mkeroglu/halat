//! Seri port konsolu: switch, router, sunucu konsolu. Adres alanı aygıttır (COM3, /dev/ttyUSB0).

use std::{
    io::{Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use serialport::{DataBits, FlowControl, Parity, StopBits};
use tokio::sync::mpsc;

use crate::{
    error::{Error, Result},
    model::Host,
    session::{Cmd, Event, Sessions, Ui},
    tr,
};

/// Bulunan seri portların adları. Liste boşsa aygıt adı elle yazılabilir.
pub fn ports() -> Vec<String> {
    serialport::available_ports().map(|p| p.into_iter().map(|p| p.port_name).collect()).unwrap_or_default()
}

pub fn open(sessions: Arc<Sessions>, id: u32, host: &Host, mut rx: mpsc::UnboundedReceiver<Cmd>, ui: Ui) -> Result<()> {
    let device = host.address.trim().to_owned();
    let baud = if host.baud == 0 { 9600 } else { host.baud };
    let port = serialport::new(&device, baud)
        .data_bits(DataBits::Eight)
        .parity(Parity::None)
        .stop_bits(StopBits::One)
        .flow_control(FlowControl::None)
        .timeout(Duration::from_millis(200))
        .open()
        .map_err(|e| {
            Error::msg(tr!("Seri port açılamadı ({device}): {e}", "Could not open the serial port ({device}): {e}"))
        })?;
    let mut reader = port.try_clone().map_err(|e| {
        Error::msg(tr!("Seri port açılamadı ({device}): {e}", "Could not open the serial port ({device}): {e}"))
    })?;
    let mut writer = port;
    let stop = Arc::new(AtomicBool::new(false));
    let _ = ui.events.send(Event::Connected);
    ui.status(tr!("{device} · {baud} baud · 8N1", "{device} · {baud} baud · 8N1"));

    let stopping = stop.clone();
    std::thread::spawn(move || {
        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                Cmd::Data(d) => {
                    if writer.write_all(&d).and_then(|_| writer.flush()).is_err() {
                        break;
                    }
                }
                Cmd::Resize(..) => {}
                Cmd::Close => break,
            }
        }
        stopping.store(true, Ordering::Release);
    });

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let reason = loop {
            if stop.load(Ordering::Acquire) {
                break None;
            }
            match reader.read(&mut buf) {
                Ok(0) => {}
                Ok(n) => {
                    ui.output(&buf[..n]);
                    ui.flow.ready_blocking();
                }
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => {
                    break Some(tr!("Seri port bağlantısı kesildi: {e}", "The serial port was disconnected: {e}"))
                }
            }
        };
        ui.closed(reason);
        sessions.remove(id);
    });
    Ok(())
}
