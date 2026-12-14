//! Gerçek OpenSSH sunucusuyla uçtan uca testler (yalnızca Linux):
//!   cargo test e2e -- --ignored --test-threads=1
//! sshd, ssh-agent, ssh-add ve ssh-keygen gerekir. Her test kendi geçici sunucusunu açar.
#![cfg(target_os = "linux")]

use std::{
    process::{Child, Command, Stdio},
    sync::atomic::AtomicBool,
    time::Duration,
};

use tauri::ipc::InvokeResponseBody;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
};

use super::*;
use crate::{model::TunnelKind, sftp::Job};

struct Lab {
    dir: tempfile::TempDir,
    children: Vec<Child>,
    app: Arc<App>,
    user: String,
}

impl Drop for Lab {
    fn drop(&mut self) {
        for c in &mut self.children {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn sh(program: &str, args: &[&str]) {
    let out = Command::new(program).args(args).stdin(Stdio::null()).output().unwrap();
    assert!(out.status.success(), "{program}: {}", String::from_utf8_lossy(&out.stderr));
}

fn wait_port(port: u16) {
    for _ in 0..100 {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("{port} açılmadı");
}

impl Lab {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let at = |n: &str| dir.path().join(n).to_string_lossy().into_owned();
        for key in ["user", "host", "host2"] {
            sh("ssh-keygen", &["-qt", "ed25519", "-N", "", "-C", key, "-f", &at(key)]);
        }
        std::fs::copy(at("user.pub"), at("authorized_keys")).unwrap();
        let app = Arc::new(App::new(dir.path().join("data")));
        app.vault().create("uctan-uca-parola").unwrap();
        let user = String::from_utf8(Command::new("id").arg("-un").output().unwrap().stdout).unwrap();
        Lab { app, children: vec![], user: user.trim().into(), dir }
    }

    fn at(&self, n: &str) -> String {
        self.dir.path().join(n).to_string_lossy().into_owned()
    }

    fn sshd(&mut self, port: u16, host_key: &str) {
        self.sshd_with(port, host_key, "");
    }

    fn sshd_with(&mut self, port: u16, host_key: &str, extra: &str) {
        // Root çalıştırıyorsa sshd bu klasörü ister.
        let _ = std::fs::create_dir_all("/run/sshd");
        let config = format!(
            // sshd aynı ayarın ilk değerini kullanır: ek ayarlar önce gelsin.
            "{extra}Port {port}\nListenAddress 127.0.0.1\nHostKey {}\nAuthorizedKeysFile {}\nStrictModes no\nUsePAM no\n\
             PasswordAuthentication no\nPermitRootLogin yes\nAllowTcpForwarding yes\nPidFile none\n\
             Subsystem sftp internal-sftp\n",
            self.at(host_key),
            self.at("authorized_keys"),
        );
        let path = self.at(&format!("sshd-{port}"));
        std::fs::write(&path, config).unwrap();
        let child = Command::new("/usr/sbin/sshd").args(["-D", "-f", &path]).stderr(Stdio::null()).spawn().unwrap();
        self.children.push(child);
        wait_port(port);
    }

    fn host(&self, name: &str, port: u16, jump: &str, auth: serde_json::Value) -> Host {
        let host = serde_json::from_value(serde_json::json!({
            "name": name, "address": "127.0.0.1", "port": port, "user": self.user,
            "auth": auth, "jumpHost": jump
        }))
        .unwrap();
        self.app.vault().update(|d| store_host(d, host)).unwrap()
    }

    fn key_host(&self, name: &str, port: u16, jump: &str) -> Host {
        self.host(name, port, jump, serde_json::json!({"kind": "keyFile", "path": self.at("user")}))
    }

    /// Sunucu anahtarını otomatik onaylayan, olayları ve çıktıyı toplayan sahte arayüz
    fn ui(&self) -> (Ui, mpsc::UnboundedReceiver<serde_json::Value>, Arc<Mutex<Vec<u8>>>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let app = self.app.clone();
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                let v: serde_json::Value = serde_json::from_str(&text).unwrap();
                if v["type"] == "hostKey" {
                    app.prompts.reply(v["promptId"].as_u64().unwrap() as u32, Some(vec![]));
                }
                let _ = tx.send(v);
            }
            Ok(())
        });
        let out = Arc::new(Mutex::new(vec![]));
        let sink = out.clone();
        let flow: Arc<Mutex<Option<Arc<Flow>>>> = Default::default();
        let acker = flow.clone();
        let data = Channel::new(move |body| {
            if let InvokeResponseBody::Raw(b) = body {
                sink.lock().unwrap().extend_from_slice(&b);
                if let Some(f) = acker.lock().unwrap().as_ref() {
                    f.ack(b.len());
                }
            }
            Ok(())
        });
        let ui = self.app.ui(events, data);
        *flow.lock().unwrap() = Some(ui.flow.clone());
        (ui, rx, out)
    }

    async fn open(&self, host: Host) -> (u32, mpsc::UnboundedReceiver<serde_json::Value>, Arc<Mutex<Vec<u8>>>) {
        let (ui, mut events, out) = self.ui();
        let (id, rx) = self.app.sessions.open(&ui);
        tokio::spawn(ssh::run(self.app.clone(), id, host, rx, ui, (80, 24)));
        wait_connected(&mut events).await;
        (id, events, out)
    }

    async fn tunnel(&self, host: &Host, kind: TunnelKind, bind_port: u16, target_port: u16) -> u32 {
        let t = Tunnel {
            id: "t".into(),
            name: "t".into(),
            host_id: host.id.clone(),
            kind,
            bind_address: "127.0.0.1".into(),
            bind_port,
            target_host: "127.0.0.1".into(),
            target_port,
        };
        let (ui, mut events, _) = self.ui();
        let (id, rx) = self.app.sessions.open(&ui);
        tokio::spawn(tunnel::run(self.app.clone(), t, host.clone(), rx, ui));
        wait_connected(&mut events).await;
        id
    }
}

async fn next(events: &mut mpsc::UnboundedReceiver<serde_json::Value>) -> serde_json::Value {
    tokio::time::timeout(Duration::from_secs(15), events.recv()).await.expect("olay gelmedi").unwrap()
}

async fn wait_connected(events: &mut mpsc::UnboundedReceiver<serde_json::Value>) {
    loop {
        let e = next(events).await;
        assert_ne!(e["type"], "closed", "{e}");
        if e["type"] == "connected" {
            return;
        }
    }
}

async fn wait_closed(events: &mut mpsc::UnboundedReceiver<serde_json::Value>) -> String {
    loop {
        let e = next(events).await;
        if e["type"] == "closed" {
            return e["reason"].as_str().unwrap_or("").to_owned();
        }
    }
}

async fn wait_output(out: &Arc<Mutex<Vec<u8>>>, text: &str) {
    for _ in 0..150 {
        if String::from_utf8_lossy(&out.lock().unwrap()).contains(text) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{text:?} görülmedi: {}", String::from_utf8_lossy(&out.lock().unwrap()));
}

async fn echo_server() -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let (mut r, mut w) = s.split();
                let _ = tokio::io::copy(&mut r, &mut w).await;
                let _ = w.shutdown().await;
            });
        }
    });
    port
}

/// 3 MB gönderip aynısını geri bekler; yarım kapatmayı da sınar.
async fn assert_echo(s: TcpStream) {
    let payload: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
    let (mut r, mut w) = s.into_split();
    let sent = payload.clone();
    tokio::spawn(async move {
        w.write_all(&sent).await.unwrap();
        w.shutdown().await.unwrap();
    });
    let mut got = vec![];
    tokio::time::timeout(Duration::from_secs(20), r.read_to_end(&mut got)).await.expect("yankı takıldı").unwrap();
    assert!(got == payload, "{} bayt döndü", got.len());
}

async fn socks_connect(proxy: u16, target: u16) -> (TcpStream, u8) {
    let mut s = TcpStream::connect(("127.0.0.1", proxy)).await.unwrap();
    let mut req = b"\x05\x01\x00\x05\x01\x00\x03\x09localhost".to_vec();
    req.extend(target.to_be_bytes());
    s.write_all(&req).await.unwrap();
    let mut reply = [0u8; 12];
    let read = tokio::time::timeout(Duration::from_secs(20), s.read_exact(&mut reply)).await;
    read.expect("SOCKS yanıt vermedi").unwrap();
    (s, reply[3])
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn jump_host_agent_startup_and_recording() {
    let mut lab = Lab::new();
    let (a, b) = (free_port(), free_port());
    lab.sshd(a, "host");
    lab.sshd(b, "host2");
    let sock = lab.at("agent.sock");
    let agent = Command::new("ssh-agent").args(["-D", "-a", &sock]).stdout(Stdio::null()).spawn().unwrap();
    lab.children.push(agent);
    for _ in 0..50 {
        if Path::new(&sock).exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let add = Command::new("ssh-add").args(["-q", &lab.at("user")]).env("SSH_AUTH_SOCK", &sock).status().unwrap();
    assert!(add.success());
    lab.app
        .vault()
        .update(|d| {
            d.settings.agent_socket = sock.clone();
            Ok(())
        })
        .unwrap();

    let agent_auth = serde_json::json!({"kind": "agent"});
    let jump = lab.host("jump", a, "", agent_auth.clone());
    let mut target = lab.host("hedef", b, &jump.id, agent_auth);
    target.startup = "echo basla-$((40+2))".into();
    let (id, mut events, out) = lab.open(target).await;
    wait_output(&out, "basla-42").await;

    let (file, log) = create_log(&lab.dir.path().join("logs"), "kayit").unwrap();
    lab.app.sessions.recorder(id).unwrap().start(file);
    // SSH_CONNECTION hedefin gördüğü portu içerir: bağlantı gerçekten ikinci sunucuya gitti mi?
    lab.app.sessions.send(id, Cmd::Data(b"printf 'port:%s\\n' \"${SSH_CONNECTION##* }\"\r".to_vec()));
    wait_output(&out, &format!("port:{b}")).await;
    assert_eq!(lab.app.vault().data().unwrap().known_hosts.len(), 2, "her atlama ayrı doğrulanır");

    lab.app.sessions.send(id, Cmd::Data(b"exit\r".to_vec()));
    assert_eq!(wait_closed(&mut events).await, "");
    lab.app.sessions.remove(id);
    let text = std::fs::read_to_string(log).unwrap();
    assert!(text.contains(&format!("port:{b}")) && !text.contains('\x1b'), "{text:?}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn changed_host_key_is_blocked() {
    let mut lab = Lab::new();
    let port = free_port();
    lab.sshd(port, "host");
    let host = lab.key_host("h", port, "");
    let (id, mut events, _) = lab.open(host.clone()).await;
    lab.app.sessions.send(id, Cmd::Close);
    wait_closed(&mut events).await;

    let mut old = lab.children.remove(0);
    old.kill().unwrap();
    old.wait().unwrap();
    lab.sshd(port, "host2");
    let (ui, mut events, _) = lab.ui();
    let (id, rx) = lab.app.sessions.open(&ui);
    tokio::spawn(ssh::run(lab.app.clone(), id, host, rx, ui, (80, 24)));
    let reason = wait_closed(&mut events).await;
    assert!(reason.contains("DEĞİŞMİŞ") || reason.contains("CHANGED"), "{reason}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn local_remote_and_socks_tunnels() {
    let mut lab = Lab::new();
    let port = free_port();
    lab.sshd(port, "host");
    let host = lab.key_host("h", port, "");
    let echo = echo_server().await;

    let local = free_port();
    let id = lab.tunnel(&host, TunnelKind::Local, local, echo).await;
    assert_echo(TcpStream::connect(("127.0.0.1", local)).await.unwrap()).await;
    lab.app.sessions.send(id, Cmd::Close);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(TcpStream::connect(("127.0.0.1", local)).await.is_err(), "tünel kapanınca port da kapanır");

    let remote = free_port();
    lab.tunnel(&host, TunnelKind::Remote, remote, echo).await;
    assert_echo(TcpStream::connect(("127.0.0.1", remote)).await.unwrap()).await;

    let socks = free_port();
    lab.tunnel(&host, TunnelKind::Dynamic, socks, 0).await;
    let (s, code) = socks_connect(socks, echo).await;
    assert_eq!(code, 0);
    assert_echo(s).await;
    assert_eq!(socks_connect(socks, free_port()).await.1, 5, "kapalı porta bağlantı reddedilir");
}

/// Veriyi okumayan bir istemci ne terminali ne de aynı tüneldeki diğer bağlantıları kilitlemeli.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn stalled_tunnel_client_does_not_freeze_others() {
    let mut lab = Lab::new();
    let port = free_port();
    lab.sshd(port, "host");
    let host = lab.key_host("h", port, "");
    let (id, _events, out) = lab.open(host.clone()).await;

    // Aynı SOCKS tüneli hem sonsuz veri basan sunucuya hem de yankı sunucusuna ulaşır.
    let flood = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let flood_port = flood.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut s, _) = flood.accept().await.unwrap();
        let block = vec![0u8; 64 * 1024];
        while s.write_all(&block).await.is_ok() {}
    });
    let socks = free_port();
    lab.tunnel(&host, TunnelKind::Dynamic, socks, 0).await;
    let echo = echo_server().await;
    let (stalled, code) = socks_connect(socks, flood_port).await;
    assert_eq!(code, 0);
    tokio::time::sleep(Duration::from_secs(4)).await;

    lab.app.sessions.send(id, Cmd::Data(b"echo canli-$((1+1))\r".to_vec()));
    tokio::time::timeout(Duration::from_secs(3), wait_output(&out, "canli-2")).await.expect("terminal dondu");

    // Tamponu dolan bağlantı kapatılır; aynı tünel gerçek veri taşımayı sürdürür.
    let (s, code) = socks_connect(socks, echo).await;
    assert_eq!(code, 0);
    assert_echo(s).await;
    drop(stalled);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn sftp_stats_and_terminal_folder() {
    let mut lab = Lab::new();
    let port = free_port();
    lab.sshd(port, "host");
    let (id, _events, out) = lab.open(lab.key_host("h", port, "")).await;
    let conn = lab.app.sessions.conn(id).unwrap();
    let sftp = lab.app.sftp.get(id, conn.clone()).await.unwrap();
    let root = lab.at("uzak");
    sftp.mkdir(&root).await.unwrap();

    // Klasör ağacını yükle, geri indir, baytları karşılaştır (tam parça boyutu dahil).
    let src = lab.dir.path().join("kaynak");
    std::fs::create_dir_all(src.join("alt")).unwrap();
    let big: Vec<u8> = (0..5_000_003u32).map(|i| (i.wrapping_mul(31) >> 3) as u8).collect();
    std::fs::write(src.join("buyuk.bin"), &big).unwrap();
    std::fs::write(src.join("alt/tam-parca"), &big[..64 * 1024]).unwrap();
    std::fs::write(src.join("alt/bos"), "").unwrap();
    std::os::unix::fs::symlink("/", src.join("alt/kok")).unwrap();

    let go = Arc::new(AtomicBool::new(false));
    let results: Arc<Mutex<Vec<serde_json::Value>>> = Default::default();
    let sink = results.clone();
    let progress = Channel::new(move |b| {
        if let InvokeResponseBody::Json(t) = b {
            sink.lock().unwrap().push(serde_json::from_str(&t).unwrap());
        }
        Ok(())
    });
    sftp::transfer(&sftp, Job::Upload { locals: vec![src], dest: root.clone() }, &progress, &go).await;
    assert_eq!(results.lock().unwrap().last().unwrap()["type"], "done", "{:?}", results.lock().unwrap().last());

    std::os::unix::fs::symlink("/etc", lab.dir.path().join("uzak/kaynak/alt/etc")).unwrap();
    let dest = lab.dir.path().join("inen");
    std::fs::create_dir(&dest).unwrap();
    for _ in 0..2 {
        let job = Job::Download { paths: vec![format!("{root}/kaynak")], dest: dest.clone() };
        sftp::transfer(&sftp, job, &progress, &go).await;
        assert_eq!(results.lock().unwrap().last().unwrap()["type"], "done", "{:?}", results.lock().unwrap().last());
    }
    for copy in ["kaynak", "kaynak (1)"] {
        assert!(std::fs::read(dest.join(copy).join("buyuk.bin")).unwrap() == big);
        assert!(std::fs::read(dest.join(copy).join("alt/tam-parca")).unwrap() == big[..64 * 1024]);
        assert_eq!(std::fs::read(dest.join(copy).join("alt/bos")).unwrap(), b"");
        assert!(!dest.join(copy).join("alt/etc").exists(), "klasör içindeki bağlantı izlenmez");
    }

    // İptal edilen indirme yarım dosya bırakmaz.
    let half = lab.dir.path().join("iptal");
    std::fs::create_dir(&half).unwrap();
    let stop = AtomicBool::new(true);
    let job = Job::Download { paths: vec![format!("{root}/kaynak/buyuk.bin")], dest: half.clone() };
    sftp::transfer(&sftp, job, &progress, &stop).await;
    assert_eq!(results.lock().unwrap().last().unwrap()["type"], "failed");
    assert_eq!(std::fs::read_dir(&half).unwrap().count(), 0);

    // Metin düzenleme: dış değişiklik ezilmez.
    let note = format!("{root}/not.txt");
    std::fs::write(&note, "merhaba dünya").unwrap();
    let t = sftp.read_text(&note).await.unwrap();
    assert_eq!(t.text, "merhaba dünya");
    let modified = sftp.write_text(&note, "yeni", t.modified).await.unwrap();
    assert_eq!(std::fs::read_to_string(&note).unwrap(), "yeni");
    assert!(sftp.write_text(&note, "eski", modified.wrapping_sub(5)).await.is_err());
    assert_eq!(std::fs::read_to_string(&note).unwrap(), "yeni");

    // Silme, bağlantının hedefine dokunmaz.
    let outside = lab.dir.path().join("disarida");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("onemli"), "x").unwrap();
    std::os::unix::fs::symlink(&outside, lab.dir.path().join("uzak/kaynak/baglanti")).unwrap();
    sftp.delete(&format!("{root}/kaynak")).await.unwrap();
    assert!(!lab.dir.path().join("uzak/kaynak").exists());
    assert!(outside.join("onemli").exists());

    // Terminalin klasörü
    let folder = lab.dir.path().join("boşluklu klasör");
    std::fs::create_dir(&folder).unwrap();
    let cd = format!("cd '{}' && echo girdi-$((3+4))\r", folder.display());
    lab.app.sessions.send(id, Cmd::Data(cd.into_bytes()));
    wait_output(&out, "girdi-7").await;
    assert_eq!(remote::cwd(&conn).await.unwrap(), folder.to_string_lossy());

    // Sunucu durumu: ikinci ölçümde işlemci yüzdesi gelir, durdurunca biter.
    let (tx, mut rx) = mpsc::unbounded_channel();
    let stats = Channel::new(move |b| {
        if let InvokeResponseBody::Json(t) = b {
            let _ = tx.send(serde_json::from_str::<serde_json::Value>(&t).unwrap());
        }
        Ok(())
    });
    let (stop, stopped) = oneshot::channel();
    let worker = {
        let conn = conn.clone();
        tokio::spawn(async move { remote::stats(&conn, stats, stopped).await })
    };
    next(&mut rx).await;
    let second = next(&mut rx).await;
    assert!(second["cpu"].is_number() && second["memTotal"].as_u64().unwrap() > 0, "{second}");
    assert!(second["diskTotal"].as_u64().unwrap() > 0, "{second}");
    drop(stop);
    tokio::time::timeout(Duration::from_secs(5), worker).await.unwrap().unwrap().unwrap();
    assert!(!conn.handle().is_closed());
}

/// Parola ve tek kullanımlık kod isteyen sunucu. Gelen yanıtları kaydeder.
struct TwoFactor {
    /// true: parola yöntemiyle ilk adım. false: iki adım da keyboard-interactive.
    password_first: bool,
    step: usize,
    seen: Arc<Mutex<Vec<String>>>,
}

impl russh::server::Handler for TwoFactor {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        _: &str,
        password: &str,
    ) -> std::result::Result<russh::server::Auth, Self::Error> {
        let ok = self.password_first && password == "dogru-parola";
        if ok {
            self.seen.lock().unwrap().push(format!("parola:{password}"));
        }
        let methods = russh::MethodSet::from(&[russh::MethodKind::KeyboardInteractive][..]);
        Ok(russh::server::Auth::Reject { proceed_with_methods: Some(methods), partial_success: ok })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _: &str,
        _: &str,
        response: Option<russh::server::Response<'a>>,
    ) -> std::result::Result<russh::server::Auth, Self::Error> {
        let prompts: &[&'static str] =
            if self.password_first { &["Verification code: "] } else { &["Password: ", "Verification code: "] };
        if let Some(mut answers) = response {
            let answer = answers.next().unwrap_or_default();
            self.seen.lock().unwrap().push(format!("kbd{}:{}", self.step, String::from_utf8_lossy(&answer)));
            self.step += 1;
        }
        Ok(match prompts.get(self.step) {
            None => russh::server::Auth::Accept,
            Some(p) => russh::server::Auth::Partial {
                name: "".into(),
                instructions: "".into(),
                prompts: vec![((*p).into(), false)].into(),
            },
        })
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn two_factor_password_never_reaches_the_otp_prompt() {
    for (password_first, expected) in
        [(true, ["parola:dogru-parola", "kbd0:123456"]), (false, ["kbd0:dogru-parola", "kbd1:123456"])]
    {
        let lab = Lab::new();
        let seen: Arc<Mutex<Vec<String>>> = Default::default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let config = Arc::new(russh::server::Config {
            keys: vec![russh::keys::load_secret_key(lab.at("host"), None).unwrap()],
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        });
        let handler = TwoFactor { password_first, step: 0, seen: seen.clone() };
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            russh::server::run_stream(config, socket, handler).await.unwrap().await
        });

        let asked: Arc<Mutex<Vec<String>>> = Default::default();
        let (app, log) = (lab.app.clone(), asked.clone());
        let events = Channel::new(move |body| {
            let InvokeResponseBody::Json(text) = body else { return Ok(()) };
            let v: serde_json::Value = serde_json::from_str(&text).unwrap();
            let Some(id) = v["promptId"].as_u64() else { return Ok(()) };
            let label = v["fields"][0]["label"].as_str().unwrap_or("").to_owned();
            let answer = if label.contains("Verification") { "123456" } else { "dogru-parola" };
            log.lock().unwrap().push(label);
            app.prompts.reply(id as u32, Some(vec![Zeroizing::new(answer.into())]));
            Ok(())
        });
        let ui = lab.app.ui(events, Channel::new(|_| Ok(())));
        let host = lab.host("2fa", port, "", serde_json::json!({"kind": "password"}));
        let (_tx, mut rx) = mpsc::unbounded_channel();
        let mut size = (80, 24);
        let work = ssh::connect(&lab.app, &host, &ui, None, &mut rx, &mut size);
        let conn = tokio::time::timeout(Duration::from_secs(15), work).await.expect("2FA takıldı").unwrap();
        conn.expect("bağlantı kurulmalı").close().await;

        assert_eq!(*seen.lock().unwrap(), expected);
        // Parola bir kez sorulur; ikinci soru yalnızca doğrulama kodudur.
        let asked = asked.lock().unwrap();
        assert_eq!(asked.iter().filter(|l| l.contains("Verification")).count(), 1, "{asked:?}");
        assert_eq!(asked.iter().filter(|l| *l == "Parola" || *l == "Password").count(), 1, "{asked:?}");
    }
}

/// Bir HTTP CONNECT vekili: kaç bağlantı geçtiğini sayar.
async fn http_proxy() -> (u16, Arc<std::sync::atomic::AtomicUsize>) {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = count.clone();
    tokio::spawn(async move {
        while let Ok((s, _)) = l.accept().await {
            let seen = seen.clone();
            tokio::spawn(async move {
                let mut r = BufReader::new(s);
                let mut line = String::new();
                r.read_line(&mut line).await.unwrap();
                let target = line.split_whitespace().nth(1).unwrap().to_owned();
                loop {
                    let mut l = String::new();
                    r.read_line(&mut l).await.unwrap();
                    if l == "\r\n" {
                        break;
                    }
                }
                let mut s = r.into_inner();
                let mut up = TcpStream::connect(target).await.unwrap();
                seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut s, &mut up).await;
            });
        }
    });
    (port, count)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn certificate_proxy_agent_forwarding_and_key_install() {
    let mut lab = Lab::new();
    // Kullanıcı sertifikası: user2 authorized_keys'te yok, yalnızca CA imzasıyla girebilir.
    sh("ssh-keygen", &["-qt", "ed25519", "-N", "", "-C", "ca", "-f", &lab.at("ca")]);
    sh("ssh-keygen", &["-qt", "ed25519", "-N", "", "-C", "user2", "-f", &lab.at("user2")]);
    sh("ssh-keygen", &["-q", "-s", &lab.at("ca"), "-I", "halat", "-n", &lab.user.clone(), &lab.at("user2.pub")]);
    let home = std::env::var("HOME").unwrap();
    let port = free_port();
    let extra = format!("TrustedUserCAKeys {}\nAllowAgentForwarding yes\n", lab.at("ca.pub"));
    lab.sshd_with(
        port,
        "host",
        &extra.replace(
            "TrustedUserCAKeys",
            &format!("AuthorizedKeysFile {} {home}/.ssh/authorized_keys\nTrustedUserCAKeys", lab.at("authorized_keys")),
        ),
    );

    let sock = lab.at("agent.sock");
    lab.children.push(Command::new("ssh-agent").args(["-D", "-a", &sock]).stdout(Stdio::null()).spawn().unwrap());
    for _ in 0..50 {
        if Path::new(&sock).exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(Command::new("ssh-add")
        .args(["-q", &lab.at("user")])
        .env("SSH_AUTH_SOCK", &sock)
        .status()
        .unwrap()
        .success());
    let (proxy_port, proxied) = http_proxy().await;
    lab.app
        .vault()
        .update(|d| {
            d.settings.agent_socket = sock.clone();
            d.settings.proxy = format!("http://127.0.0.1:{proxy_port}");
            Ok(())
        })
        .unwrap();

    // Sertifika + genel vekil + agent iletimi
    let mut host = lab.host("sertifika", port, "", serde_json::json!({"kind": "keyFile", "path": lab.at("user2")}));
    host.forward_agent = true;
    let (id, mut events, out) = lab.open(host).await;
    assert_eq!(proxied.load(std::sync::atomic::Ordering::SeqCst), 1, "bağlantı vekilden geçmeli");
    lab.app.sessions.send(id, Cmd::Data(b"ssh-add -l\r".to_vec()));
    wait_output(&out, "user (ED25519)").await;

    // Anahtar üret, sunucuya ekle; ikinci kez eklenmesin.
    let backup = std::fs::read_to_string(format!("{home}/.ssh/authorized_keys")).ok();
    let key = crate::sshkey::generate(&lab.dir.path().join("yeni"), "yeni@halat", "").unwrap();
    let conn = lab.app.sessions.conn(id).unwrap();
    let first = crate::sshkey::install(&conn, &key.public).await;
    let second = crate::sshkey::install(&conn, &key.public).await;
    lab.app.sessions.send(id, Cmd::Data(b"exit\r".to_vec()));
    wait_closed(&mut events).await;
    lab.app.sessions.remove(id);

    // Yeni anahtarla, vekil kapalı ("direct") ve agent iletimi olmadan bağlan.
    let mut host = lab.host("yeni", port, "", serde_json::json!({"kind": "keyFile", "path": key.path}));
    host.proxy = "direct".into();
    let result = async {
        let (id, _events, out) = lab.open(host).await;
        lab.app.sessions.send(id, Cmd::Data(b"echo \"sock:${SSH_AUTH_SOCK:-yok}\"\r".to_vec()));
        wait_output(&out, "sock:yok").await;
        lab.app.sessions.remove(id);
    };
    tokio::time::timeout(Duration::from_secs(20), result).await.expect("yeni anahtarla bağlanılamadı");
    match backup {
        Some(b) => std::fs::write(format!("{home}/.ssh/authorized_keys"), b).unwrap(),
        None => {
            let _ = std::fs::remove_file(format!("{home}/.ssh/authorized_keys"));
        }
    }
    assert!(first.unwrap(), "ilk eklemede eklenmeli");
    assert!(!second.unwrap(), "aynı anahtar ikinci kez eklenmemeli");
    assert_eq!(proxied.load(std::sync::atomic::Ordering::SeqCst), 1, "direct ayarı vekili atlamalı");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn telnet_negotiates_window_size_and_echoes() {
    let lab = Lab::new();
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let (tx, mut got) = mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        // DO NAWS, WILL ECHO, sonra istem
        s.write_all(&[255, 253, 31, 255, 251, 1]).await.unwrap();
        s.write_all(b"login: ").await.unwrap();
        let mut buf = [0u8; 256];
        loop {
            let n = s.read(&mut buf).await.unwrap();
            if n == 0 {
                break;
            }
            tx.send(buf[..n].to_vec()).unwrap();
            if buf[..n].windows(2).any(|w| w == b"\r\0") {
                s.write_all(b"\r\nhos geldin\r\n").await.unwrap();
                break;
            }
        }
    });
    let host: Host = serde_json::from_value(serde_json::json!({
        "name": "t", "address": "127.0.0.1", "port": port, "user": "", "auth": {"kind": "password"}, "protocol": "telnet"
    }))
    .unwrap();
    let (ui, mut events, out) = lab.ui();
    let (id, rx) = lab.app.sessions.open(&ui);
    tokio::spawn(crate::telnet::run(host, String::new(), rx, ui, (100, 30)));
    wait_connected(&mut events).await;
    wait_output(&out, "login: ").await;
    lab.app.sessions.send(id, Cmd::Data(b"admin\r".to_vec()));
    wait_output(&out, "hos geldin").await;
    let mut sent = vec![];
    while let Ok(b) = got.try_recv() {
        sent.extend(b);
    }
    assert!(sent.windows(9).any(|w| w == [255, 250, 31, 0, 100, 0, 30, 255, 240]), "pencere boyutu: {sent:?}");
    assert!(sent.windows(3).any(|w| w == [255, 253, 1]), "ECHO kabul edilmeli");
    assert!(sent.windows(7).any(|w| w == b"admin\r\0"));
    assert_eq!(wait_closed(&mut events).await, "", "sunucu kapatınca oturum sessizce biter");
}

/// Sahte seri aygıt: pty'nin karşı ucu cihaz gibi davranır.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn serial_port_reads_and_writes() {
    use portable_pty::{native_pty_system, PtySize};
    use std::io::{Read, Write};
    let lab = Lab::new();
    let pair = native_pty_system().openpty(PtySize::default()).unwrap();
    let device = pair.master.tty_name().unwrap().to_string_lossy().into_owned();
    let mut device_out = pair.master.take_writer().unwrap();
    let mut device_in = pair.master.try_clone_reader().unwrap();
    let host: Host = serde_json::from_value(serde_json::json!({
        "name": "konsol", "address": device, "port": 0, "user": "", "auth": {"kind": "password"},
        "protocol": "serial", "baud": 115200
    }))
    .unwrap();
    let (ui, mut events, out) = lab.ui();
    let (id, rx) = lab.app.sessions.open(&ui);
    crate::serial::open(lab.app.sessions.clone(), id, &host, rx, ui).unwrap();
    wait_connected(&mut events).await;
    device_out.write_all(b"Switch> ").unwrap();
    wait_output(&out, "Switch> ").await;
    lab.app.sessions.send(id, Cmd::Data(b"show ver\r".to_vec()));
    let got = tokio::task::spawn_blocking(move || {
        let mut all = vec![];
        let mut b = [0u8; 64];
        while !String::from_utf8_lossy(&all).contains("show ver") {
            let n = device_in.read(&mut b).unwrap();
            all.extend_from_slice(&b[..n]);
        }
        String::from_utf8_lossy(&all).into_owned()
    });
    let got = tokio::time::timeout(Duration::from_secs(10), got).await.expect("cihaza veri gitmedi").unwrap();
    assert!(got.contains("show ver"));
    lab.app.sessions.send(id, Cmd::Close);
    assert_eq!(wait_closed(&mut events).await, "");
    drop(pair.slave);
}
