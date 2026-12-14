mod agent;
mod bw;
mod diag;
mod docker;
mod error;
mod i18n;
mod local;
mod model;
mod oc;
mod proxy;
mod remote;
mod serial;
mod session;
mod sftp;
mod ssh;
mod ssh_config;
mod sshkey;
mod telnet;
mod tunnel;
mod vault;

#[cfg(test)]
mod e2e;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

use serde::Serialize;
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

use error::{Error, Result};
use model::{Data, Host, Settings, Tunnel};
use session::{Cmd, Event, Flow, Prompts, Sessions, Ui};

pub struct App {
    vault: Mutex<vault::Vault>,
    pub bw: tokio::sync::Mutex<bw::Bw>,
    sessions: Arc<Sessions>,
    prompts: Arc<Prompts>,
    sftp: sftp::Store,
    /// Oturum -> sunucu durumu ölçümünü durduran uç
    stats: Mutex<HashMap<u32, oneshot::Sender<()>>>,
    dir: PathBuf,
}

impl App {
    fn new(dir: PathBuf) -> Self {
        Self {
            vault: Mutex::new(vault::Vault::new(dir.join("vault.json"))),
            bw: Default::default(),
            sessions: Default::default(),
            prompts: Default::default(),
            sftp: Default::default(),
            stats: Default::default(),
            dir,
        }
    }

    pub fn vault(&self) -> MutexGuard<'_, vault::Vault> {
        self.vault.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn bw_path(&self) -> Result<String> {
        Ok(self.vault().data()?.settings.bw_path.clone())
    }

    fn oc_path(&self) -> Result<String> {
        Ok(self.vault().data()?.settings.oc_path.clone())
    }

    fn ui(&self, events: Channel<Event>, data: Channel<InvokeResponseBody>) -> Ui {
        Ui {
            context: String::new(),
            recorder: Default::default(),
            events,
            data,
            flow: Arc::new(Flow::default()),
            prompts: self.prompts.clone(),
        }
    }
}

type AppState<'a> = State<'a, Arc<App>>;

fn not_found() -> Error {
    Error::msg(tr!("Sunucu bulunamadı", "Host not found"))
}

#[tauri::command]
fn language_set(lang: String) {
    i18n::set(&lang);
}

// ---- Kasa ----

#[derive(Serialize)]
struct VaultStatus {
    exists: bool,
    unlocked: bool,
}

#[tauri::command]
fn vault_status(app: AppState) -> VaultStatus {
    let v = app.vault();
    VaultStatus { exists: v.exists(), unlocked: v.is_unlocked() }
}

/// Argon2 bilerek yavaştır; arayüzü dondurmaması için ayrı iş parçacığında çalışır.
async fn with_password(app: AppState<'_>, password: String, create: bool) -> Result<()> {
    let app = app.inner().clone();
    let password = Zeroizing::new(password);
    blocking(move || {
        let mut v = app.vault();
        if create {
            v.create(&password)
        } else {
            v.unlock(&password)
        }
    })
    .await
}

#[tauri::command]
async fn vault_create(app: AppState<'_>, password: String) -> Result<()> {
    with_password(app, password, true).await
}

#[tauri::command]
async fn vault_unlock(app: AppState<'_>, password: String) -> Result<()> {
    with_password(app, password, false).await
}

/// Kasayı kilitler ve bellekteki BW_SESSION'ı siler. Açık SSH oturumları sürer.
#[tauri::command]
async fn vault_lock(app: AppState<'_>) -> Result<()> {
    app.vault().lock();
    app.bw.lock().await.forget();
    Ok(())
}

#[tauri::command]
async fn vault_change_password(app: AppState<'_>, current: String, next: String) -> Result<()> {
    let app = app.inner().clone();
    let (current, next) = (Zeroizing::new(current), Zeroizing::new(next));
    blocking(move || app.vault().change_password(&current, &next)).await
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Error::msg(e.to_string()))?
}

fn to_path(p: FilePath) -> Option<PathBuf> {
    p.into_path().ok()
}

const BACKUP_EXT: &str = "halat";

/// Kullanıcı vazgeçerse `false` döner.
#[tauri::command]
async fn backup_export(handle: AppHandle, app: AppState<'_>, password: String) -> Result<bool> {
    let password = Zeroizing::new(password);
    let data = app.vault().data()?.clone();
    let (tx, rx) = oneshot::channel();
    let dialog = handle.dialog().file().add_filter("Halat", &[BACKUP_EXT]).set_file_name("halat-backup.halat");
    dialog.save_file(move |p| drop(tx.send(p.and_then(to_path))));
    let Ok(Some(path)) = rx.await else { return Ok(false) };
    blocking(move || vault::export(&path, &password, &data)).await?;
    Ok(true)
}

#[derive(Serialize)]
struct Imported {
    hosts: usize,
    tunnels: usize,
}

/// Yedekteki yeni kayıtları ekler. Var olan sunucu ve güvenilen anahtarlar değiştirilmez;
/// arayüz ayarları yalnızca istenirse yedektekilerle değiştirilir.
fn merge(data: &mut Data, backup: Data, replace_prefs: bool) -> Imported {
    let mut n = Imported { hosts: 0, tunnels: 0 };
    for h in backup.hosts {
        if !data.hosts.iter().any(|x| x.id == h.id) {
            data.hosts.push(h);
            n.hosts += 1;
        }
    }
    for t in backup.tunnels {
        if !data.tunnels.iter().any(|x| x.id == t.id) && data.hosts.iter().any(|h| h.id == t.host_id) {
            data.tunnels.push(t);
            n.tunnels += 1;
        }
    }
    for (k, v) in backup.known_hosts {
        data.known_hosts.entry(k).or_insert(v);
    }
    if replace_prefs {
        data.prefs = backup.prefs;
    }
    n
}

#[tauri::command]
async fn backup_import(
    handle: AppHandle,
    app: AppState<'_>,
    password: String,
    replace_prefs: bool,
) -> Result<Option<Imported>> {
    let password = Zeroizing::new(password);
    let (tx, rx) = oneshot::channel();
    let dialog = handle.dialog().file().add_filter("Halat", &[BACKUP_EXT]);
    dialog.pick_file(move |p| drop(tx.send(p.and_then(to_path))));
    let Ok(Some(path)) = rx.await else { return Ok(None) };
    let app = app.inner().clone();
    blocking(move || {
        let backup = vault::import(&path, &password)?;
        app.vault().update(|d| Ok(Some(merge(d, backup, replace_prefs))))
    })
    .await
}

// ---- Sunucular ve ayarlar ----

#[tauri::command]
fn hosts_list(app: AppState) -> Result<Vec<Host>> {
    Ok(app.vault().data()?.hosts.clone())
}

fn store_host(data: &mut Data, mut host: Host) -> Result<Host> {
    host.address = host.address.trim().to_owned();
    host.name = host.name.trim().to_owned();
    if host.address.is_empty() || host.port == 0 {
        return Err(Error::msg(tr!("Adres ve port gerekli", "An address and port are required")));
    }
    if host.name.is_empty() {
        host.name = host.address.clone();
    }
    if host.id.is_empty() {
        host.id = uuid::Uuid::new_v4().to_string();
        data.hosts.push(host.clone());
    } else {
        let slot = data.hosts.iter_mut().find(|h| h.id == host.id);
        *slot.ok_or_else(not_found)? = host.clone();
    }
    // Döngüyü kaydederken yakala; bağlanırken değil.
    ssh::route(&data.hosts, &host)?;
    Ok(host)
}

#[tauri::command]
fn host_save(app: AppState, host: Host) -> Result<Host> {
    app.vault().update(|d| store_host(d, host))
}

/// Toplu ekleme. `jumpHost` listedeki başka bir sunucunun geçici kimliği olabilir.
#[tauri::command]
fn hosts_import(app: AppState, hosts: Vec<Host>) -> Result<usize> {
    app.vault().update(|d| import_hosts(d, hosts))
}

fn import_hosts(data: &mut Data, mut hosts: Vec<Host>) -> Result<usize> {
    let ids: HashMap<String, String> = hosts.iter().map(|h| (h.id.clone(), uuid::Uuid::new_v4().to_string())).collect();
    for h in &mut hosts {
        h.id = ids[&h.id].clone();
        if let Some(id) = ids.get(&h.jump_host) {
            h.jump_host = id.clone();
        }
    }
    data.hosts.extend(hosts.iter().cloned());
    let n = hosts.len();
    for h in hosts {
        store_host(data, h)?;
    }
    Ok(n)
}

#[tauri::command]
fn host_delete(app: AppState, id: String) -> Result<()> {
    app.vault().update(|d| {
        let users: Vec<&str> = d.hosts.iter().filter(|h| h.jump_host == id).map(|h| h.name.as_str()).collect();
        if !users.is_empty() {
            let users = users.join(", ");
            return Err(Error::msg(tr!(
                "Bu sunucu jump host olarak kullanılıyor: {users}",
                "This host is used as a jump host by: {users}"
            )));
        }
        d.hosts.retain(|h| h.id != id);
        d.tunnels.retain(|t| t.host_id != id);
        Ok(())
    })
}

#[tauri::command]
fn ssh_config_read(handle: AppHandle) -> Result<ssh_config::Parsed> {
    let home = handle.path().home_dir().map_err(|e| Error::msg(e.to_string()))?;
    let path = home.join(".ssh").join("config");
    let text = std::fs::read_to_string(&path).map_err(|e| {
        let path = path.display();
        Error::msg(tr!("{path} okunamadı: {e}", "Could not read {path}: {e}"))
    })?;
    Ok(ssh_config::parse(&text, &home.to_string_lossy()))
}

#[tauri::command]
fn prefs_get(app: AppState) -> Result<serde_json::Value> {
    Ok(app.vault().data()?.prefs.clone())
}

#[tauri::command]
fn prefs_save(app: AppState, prefs: serde_json::Value) -> Result<()> {
    app.vault().update(|d| {
        d.prefs = prefs;
        Ok(())
    })
}

#[tauri::command]
fn known_host_forget(app: AppState, address: String, port: u16) -> Result<bool> {
    app.vault().update(|d| Ok(d.known_hosts.remove(&ssh::known_key(&address, port)).is_some()))
}

#[tauri::command]
fn settings_get(app: AppState) -> Result<Settings> {
    Ok(app.vault().data()?.settings.clone())
}

#[tauri::command]
fn settings_save(app: AppState, settings: Settings) -> Result<()> {
    app.vault().update(|d| {
        d.settings = settings;
        Ok(())
    })
}

// ---- Bitwarden ----

#[tauri::command]
async fn agent_status(app: AppState<'_>) -> Result<agent::Status> {
    let socket = app.vault().data()?.settings.agent_socket.clone();
    Ok(agent::status(&socket).await)
}

#[tauri::command]
async fn agent_probe(app: AppState<'_>) -> Result<agent::Status> {
    let socket = app.vault().data()?.settings.agent_socket.clone();
    Ok(agent::probe(&socket).await)
}

#[tauri::command]
async fn bw_status(app: AppState<'_>) -> Result<bw::Status> {
    let path = app.bw_path()?;
    Ok(app.bw.lock().await.status(&path).await)
}

#[tauri::command]
async fn bw_login(app: AppState<'_>, email: String, password: String, code: Option<String>) -> Result<()> {
    let (path, password) = (app.bw_path()?, Zeroizing::new(password));
    app.bw.lock().await.login(&path, &email, &password, code.as_deref()).await
}

#[tauri::command]
async fn bw_unlock(app: AppState<'_>, password: String) -> Result<()> {
    let (path, password) = (app.bw_path()?, Zeroizing::new(password));
    app.bw.lock().await.unlock(&path, &password).await
}

#[tauri::command]
async fn bw_lock(app: AppState<'_>) -> Result<()> {
    let path = app.bw_path()?;
    app.bw.lock().await.lock(&path).await
}

#[tauri::command]
async fn bw_logout(app: AppState<'_>) -> Result<()> {
    let path = app.bw_path()?;
    app.bw.lock().await.logout(&path).await
}

#[tauri::command]
async fn bw_sync(app: AppState<'_>) -> Result<()> {
    let path = app.bw_path()?;
    app.bw.lock().await.sync(&path).await
}

#[tauri::command]
async fn bw_set_server(app: AppState<'_>, url: String) -> Result<()> {
    let path = app.bw_path()?;
    app.bw.lock().await.set_server(&path, &url).await
}

#[tauri::command]
async fn bw_search(app: AppState<'_>, query: String) -> Result<Vec<bw::ItemSummary>> {
    let path = app.bw_path()?;
    app.bw.lock().await.search(&path, &query).await
}

// ---- Tüneller ----

#[tauri::command]
fn tunnels_list(app: AppState) -> Result<Vec<Tunnel>> {
    Ok(app.vault().data()?.tunnels.clone())
}

#[tauri::command]
fn tunnel_save(app: AppState, mut tunnel: Tunnel) -> Result<()> {
    tunnel::validate(&tunnel)?;
    app.vault().update(|d| {
        if !d.hosts.iter().any(|h| h.id == tunnel.host_id) {
            return Err(not_found());
        }
        if tunnel.id.is_empty() {
            tunnel.id = uuid::Uuid::new_v4().to_string();
            d.tunnels.push(tunnel);
        } else if let Some(slot) = d.tunnels.iter_mut().find(|t| t.id == tunnel.id) {
            *slot = tunnel;
        }
        Ok(())
    })
}

#[tauri::command]
fn tunnel_delete(app: AppState, id: String) -> Result<()> {
    app.vault().update(|d| {
        d.tunnels.retain(|t| t.id != id);
        Ok(())
    })
}

/// Tünel de bir oturumdur: durumunu `events` ile bildirir, `session_close` ile kapanır.
#[tauri::command]
async fn tunnel_open(
    app: AppState<'_>,
    id: String,
    events: Channel<Event>,
    data: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let (tunnel, host) = {
        let vault = app.vault();
        let d = vault.data()?;
        let t = d.tunnels.iter().find(|t| t.id == id).cloned().ok_or_else(not_found)?;
        let h = d.hosts.iter().find(|h| h.id == t.host_id).cloned().ok_or_else(not_found)?;
        (t, h)
    };
    let app = app.inner().clone();
    let ui = app.ui(events, data);
    let (session, rx) = app.sessions.open(&ui);
    tauri::async_runtime::spawn(async move {
        tunnel::run(app.clone(), tunnel, host, rx, ui).await;
        app.sessions.remove(session);
    });
    Ok(session)
}

// ---- SFTP ----

#[tauri::command]
async fn sftp_list(app: AppState<'_>, id: u32, path: String) -> Result<sftp::Listing> {
    sftp_of(&app, id).await?.list(&path).await
}

async fn sftp_of(app: &App, id: u32) -> Result<Arc<sftp::Sftp>> {
    app.sftp.get(id, app.sessions.conn(id)?).await
}

#[tauri::command]
async fn sftp_mkdir(app: AppState<'_>, id: u32, path: String) -> Result<()> {
    sftp_of(&app, id).await?.mkdir(&path).await
}

#[tauri::command]
async fn sftp_rename(app: AppState<'_>, id: u32, from: String, to: String) -> Result<()> {
    sftp_of(&app, id).await?.rename(&from, &to).await
}

#[tauri::command]
async fn sftp_delete(app: AppState<'_>, id: u32, path: String) -> Result<()> {
    sftp_of(&app, id).await?.delete(&path).await
}

#[tauri::command]
async fn sftp_read_text(app: AppState<'_>, id: u32, path: String) -> Result<sftp::TextFile> {
    sftp_of(&app, id).await?.read_text(&path).await
}

#[tauri::command]
async fn sftp_write_text(app: AppState<'_>, id: u32, path: String, text: String, modified: u32) -> Result<u32> {
    sftp_of(&app, id).await?.write_text(&path, &text, modified).await
}

#[tauri::command]
async fn sftp_cwd(app: AppState<'_>, id: u32) -> Result<String> {
    let conn = app.sessions.conn(id)?;
    remote::cwd(&conn).await
}

#[tauri::command]
async fn pick_folder(handle: AppHandle) -> Option<PathBuf> {
    let (tx, rx) = oneshot::channel();
    handle.dialog().file().pick_folder(move |p| drop(tx.send(p.and_then(to_path))));
    rx.await.ok().flatten()
}

#[tauri::command]
async fn pick_save(handle: AppHandle, name: String) -> Option<PathBuf> {
    let (tx, rx) = oneshot::channel();
    let mut dialog = handle.dialog().file().set_file_name(&name);
    if let Some(ssh) = std::env::home_dir().map(|h| h.join(".ssh")).filter(|d| d.is_dir()) {
        dialog = dialog.set_directory(ssh);
    }
    dialog.save_file(move |p| drop(tx.send(p.and_then(to_path))));
    rx.await.ok().flatten()
}

// ---- SSH anahtarları ----

#[tauri::command]
async fn key_generate(path: PathBuf, comment: String, passphrase: String) -> Result<sshkey::Generated> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    tauri::async_runtime::spawn_blocking(move || sshkey::generate(&path, &comment, &passphrase))
        .await
        .map_err(|e| Error::msg(e.to_string()))?
}

#[tauri::command]
fn key_read_public(path: PathBuf) -> Result<String> {
    sshkey::read_public(&path)
}

#[tauri::command]
async fn key_install(app: AppState<'_>, id: u32, public: String) -> Result<bool> {
    let conn = app.sessions.conn(id)?;
    let added = sshkey::install(&conn, &public).await?;
    diag::log("info", if added { "açık anahtar sunucuya eklendi" } else { "açık anahtar sunucuda zaten vardı" });
    Ok(added)
}

#[tauri::command]
fn serial_ports() -> Vec<String> {
    serial::ports()
}

// ---- Tanı ----

#[tauri::command]
fn diag_log(level: String, message: String) {
    let level = if matches!(level.as_str(), "error" | "warn" | "info") { level } else { "info".into() };
    diag::log(&level, &format!("arayüz: {message}"));
}

/// Destek için kopyalanacak metin. Sır, adres ya da kullanıcı adı içermez.
#[tauri::command]
fn diagnostics(app: AppState) -> String {
    let mut out = vec![
        format!("Halat {}", env!("CARGO_PKG_VERSION")),
        format!("OS: {} {} ({})", std::env::consts::OS, std::env::consts::ARCH, std::env::consts::FAMILY),
        format!("WebView: {}", tauri::webview_version().unwrap_or_else(|_| "?".into())),
    ];
    if let Ok(d) = app.vault().data() {
        let count = |p: model::Protocol| d.hosts.iter().filter(|h| h.protocol == p).count();
        let s = &d.settings;
        let scheme = |u: &str| u.split_once("://").map(|(s, _)| s.to_owned()).unwrap_or_else(|| "yok/none".into());
        out.push(format!(
            "Hosts: ssh {} telnet {} serial {} · tunnels {}",
            count(model::Protocol::Ssh),
            count(model::Protocol::Telnet),
            count(model::Protocol::Serial),
            d.tunnels.len()
        ));
        out.push(format!(
            "Agent: {} · bw path set: {} · proxy: {} · keepalive {}s",
            agent::endpoint(&s.agent_socket).map(|e| e.source).unwrap_or("none"),
            !s.bw_path.trim().is_empty(),
            scheme(&s.proxy),
            s.keepalive_secs
        ));
    } else {
        out.push("Vault: locked".into());
    }
    out.push(String::new());
    out.push(format!("--- {} ---", diag::path().map(|p| p.display().to_string()).unwrap_or_default()));
    out.push(diag::tail(150));
    out.join("\n")
}

/// Günlük klasörünü dosya yöneticisinde açar. Yol arayüzden gelmez; yalnızca bu klasör açılabilir.
#[tauri::command]
fn diag_open_folder(handle: AppHandle) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let dir = diag::path().and_then(|p| p.parent()).ok_or_else(not_found)?;
    handle.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| Error::msg(e.to_string()))
}

#[tauri::command]
async fn pick_files(handle: AppHandle) -> Vec<PathBuf> {
    let (tx, rx) = oneshot::channel();
    handle.dialog().file().pick_files(move |p| drop(tx.send(p)));
    rx.await.ok().flatten().unwrap_or_default().into_iter().filter_map(to_path).collect()
}

/// Aktarım bitene kadar sürer; ilerleme `out` kanalından gelir.
async fn run_job(app: &App, id: u32, job: u32, work: sftp::Job, out: Channel<sftp::Progress>) -> Result<()> {
    let sftp = sftp_of(app, id).await?;
    let cancel = app.sftp.begin(job);
    sftp::transfer(&sftp, work, &out, &cancel).await;
    app.sftp.end(job);
    Ok(())
}

#[tauri::command]
async fn sftp_download(
    app: AppState<'_>,
    id: u32,
    job: u32,
    paths: Vec<String>,
    dest: PathBuf,
    out: Channel<sftp::Progress>,
) -> Result<()> {
    run_job(&app, id, job, sftp::Job::Download { paths, dest }, out).await
}

#[tauri::command]
async fn sftp_upload(
    app: AppState<'_>,
    id: u32,
    job: u32,
    locals: Vec<PathBuf>,
    dest: String,
    out: Channel<sftp::Progress>,
) -> Result<()> {
    run_job(&app, id, job, sftp::Job::Upload { locals, dest }, out).await
}

#[tauri::command]
fn transfer_cancel(app: AppState, job: u32) {
    app.sftp.cancel(job);
}

// ---- Sunucu durumu ve oturum kaydı ----

#[tauri::command]
async fn stats_start(app: AppState<'_>, id: u32, out: Channel<remote::Stats>) -> Result<()> {
    let conn = app.sessions.conn(id)?;
    let (tx, rx) = oneshot::channel();
    // Önceki ölçüm varsa göndericisi düşer ve durur.
    app.stats.lock().unwrap().insert(id, tx);
    remote::stats(&conn, out, rx).await
}

#[tauri::command]
fn stats_stop(app: AppState, id: u32) {
    app.stats.lock().unwrap().remove(&id);
}

fn create_log(dir: &Path, label: &str) -> Result<(std::fs::File, PathBuf)> {
    let keep = |c: char| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c } else { '_' };
    let label: String = label.chars().map(keep).take(120).collect();
    let path = dir.join(format!("halat-{label}.log"));
    std::fs::create_dir_all(dir)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    Ok((opts.open(&path)?, path))
}

/// Oturum çıktısını düz metin dosyasına yazmaya başlar ve dosya yolunu döner.
#[tauri::command]
fn record_start(app: AppState, id: u32, label: String) -> Result<PathBuf> {
    let configured = app.vault().data()?.settings.log_dir.trim().to_owned();
    let dir = if configured.is_empty() { app.dir.join("logs") } else { PathBuf::from(configured) };
    let recorder = app.sessions.recorder(id)?;
    let (file, path) = create_log(&dir, &label)?;
    recorder.start(file);
    Ok(path)
}

#[tauri::command]
fn record_stop(app: AppState, id: u32) -> Result<()> {
    app.sessions.recorder(id)?.stop();
    Ok(())
}

// ---- OpenShift ----

#[tauri::command]
async fn oc_contexts(app: AppState<'_>) -> Result<oc::Contexts> {
    let path = app.oc_path()?;
    oc::contexts(&path).await
}

#[tauri::command]
async fn oc_nodes(app: AppState<'_>, context: String) -> Result<Vec<String>> {
    let path = app.oc_path()?;
    oc::nodes(&path, &context).await
}

#[tauri::command]
async fn oc_namespaces(app: AppState<'_>, context: String) -> Result<Vec<String>> {
    let path = app.oc_path()?;
    oc::namespaces(&path, &context).await
}

#[tauri::command]
async fn oc_pods(app: AppState<'_>, context: String, namespace: String) -> Result<Vec<oc::Pod>> {
    let path = app.oc_path()?;
    oc::pods(&path, &context, &namespace).await
}

// ---- Docker ----

#[tauri::command]
async fn docker_list(app: AppState<'_>, all: bool) -> Result<docker::Listing> {
    let path = app.vault().data()?.settings.docker_path.clone();
    docker::list(&path, all).await
}

// ---- Oturumlar ----

#[tauri::command]
async fn ssh_open(
    app: AppState<'_>,
    host_id: String,
    cols: u16,
    rows: u16,
    events: Channel<Event>,
    data: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let host = app.vault().data()?.hosts.iter().find(|h| h.id == host_id).cloned();
    let host = host.ok_or_else(not_found)?;
    let proxy = app.vault().data()?.settings.proxy.clone();
    let app = app.inner().clone();
    let ui = app.ui(events, data);
    let (id, rx) = app.sessions.open(&ui);
    if host.protocol == model::Protocol::Serial {
        if let Err(e) = serial::open(app.sessions.clone(), id, &host, rx, ui) {
            app.sessions.remove(id);
            return Err(e);
        }
        return Ok(id);
    }
    tauri::async_runtime::spawn(async move {
        match host.protocol {
            model::Protocol::Telnet => {
                let proxy = if host.proxy.trim().is_empty() { proxy } else { host.proxy.clone() };
                telnet::run(host, proxy, rx, ui, (cols, rows)).await
            }
            _ => ssh::run(app.clone(), id, host, rx, ui, (cols, rows)).await,
        }
        app.sessions.remove(id);
        app.stats.lock().unwrap().remove(&id);
        app.sftp.forget(id).await;
    });
    Ok(id)
}

/// `oc` veya `docker` doluysa o oturum, ikisi de boşsa yerel kabuk açılır.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_open(
    app: AppState<'_>,
    oc: Option<oc::Target>,
    docker: Option<docker::Target>,
    cols: u16,
    rows: u16,
    events: Channel<Event>,
    data: Channel<InvokeResponseBody>,
) -> Result<u32> {
    // Kasa kilitliyken yeni oturum açılmaz.
    let settings = app.vault().data()?.settings.clone();
    let cmd = match (&oc, &docker) {
        (Some(target), _) => oc::command(&settings.oc_path, target)?,
        (None, Some(target)) => docker::command(&settings.docker_path, target)?,
        (None, None) => local::shell(),
    };
    let ui = app.ui(events, data);
    let (id, rx) = app.sessions.open(&ui);
    local::open(cmd, app.sessions.clone(), id, rx, ui, cols, rows).inspect_err(|_| app.sessions.remove(id))?;
    Ok(id)
}

#[tauri::command]
fn session_write(app: AppState, id: u32, data: String) {
    app.sessions.send(id, Cmd::Data(data.into_bytes()));
}

#[tauri::command]
fn session_resize(app: AppState, id: u32, cols: u16, rows: u16) {
    app.sessions.send(id, Cmd::Resize(cols, rows));
}

#[tauri::command]
fn session_ack(app: AppState, id: u32, bytes: usize) {
    app.sessions.ack(id, bytes);
}

#[tauri::command]
fn session_close(app: AppState, id: u32) {
    app.sessions.send(id, Cmd::Close);
}

/// `answers: null` = vazgeçildi.
#[tauri::command]
fn prompt_reply(app: AppState, prompt_id: u32, answers: Option<Vec<String>>) {
    app.prompts.reply(prompt_id, answers.map(|a| a.into_iter().map(Zeroizing::new).collect()));
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // HALAT_DATA_DIR taşınabilir kullanım ve testler içindir.
            let dir = match std::env::var_os("HALAT_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => app.path().app_data_dir()?,
            };
            diag::init(dir.join("logs"));
            app.manage(Arc::new(App::new(dir)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            language_set,
            vault_status,
            vault_create,
            vault_unlock,
            vault_lock,
            vault_change_password,
            backup_export,
            backup_import,
            hosts_list,
            host_save,
            hosts_import,
            host_delete,
            known_host_forget,
            ssh_config_read,
            settings_get,
            settings_save,
            prefs_get,
            prefs_save,
            agent_status,
            agent_probe,
            bw_status,
            bw_login,
            bw_unlock,
            bw_lock,
            bw_logout,
            bw_sync,
            bw_set_server,
            bw_search,
            tunnels_list,
            tunnel_save,
            tunnel_delete,
            tunnel_open,
            sftp_list,
            sftp_mkdir,
            sftp_rename,
            sftp_delete,
            sftp_read_text,
            sftp_write_text,
            sftp_cwd,
            sftp_download,
            sftp_upload,
            transfer_cancel,
            pick_folder,
            pick_files,
            pick_save,
            key_generate,
            key_read_public,
            key_install,
            serial_ports,
            diag_log,
            diagnostics,
            diag_open_folder,
            stats_start,
            stats_stop,
            record_start,
            record_stop,
            oc_contexts,
            oc_nodes,
            oc_namespaces,
            oc_pods,
            docker_list,
            ssh_open,
            local_open,
            session_write,
            session_resize,
            session_ack,
            session_close,
            prompt_reply,
        ])
        .run(tauri::generate_context!())
        .expect("Halat başlatılamadı");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(id: &str, jump: &str) -> Host {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "address": id, "port": 22, "user": "u",
            "auth": {"kind": "password"}, "jumpHost": jump
        }))
        .unwrap()
    }

    #[test]
    fn import_links_jump_hosts_even_when_listed_later() {
        let mut d = Data::default();
        assert_eq!(import_hosts(&mut d, vec![host("db", "bastion"), host("bastion", "")]).unwrap(), 2);
        let bastion = d.hosts.iter().find(|h| h.name == "bastion").unwrap();
        assert_ne!(bastion.id, "bastion");
        assert_eq!(d.hosts.iter().find(|h| h.name == "db").unwrap().jump_host, bastion.id);
    }

    #[test]
    fn jump_loop_is_not_saved() {
        let mut d = Data { hosts: vec![host("a", ""), host("b", "a")], ..Default::default() };
        assert!(store_host(&mut d, host("a", "b")).is_err());
    }

    #[test]
    fn backup_never_replaces_trusted_keys() {
        let mut d = Data { hosts: vec![host("a", "")], ..Default::default() };
        d.known_hosts.insert("x:22".into(), "gercek".into());
        let mut backup = Data { hosts: vec![host("a", ""), host("b", "")], ..Default::default() };
        backup.known_hosts.insert("x:22".into(), "sahte".into());
        backup.prefs = serde_json::json!({"a": 1});
        let n = merge(&mut d, backup, false);
        assert_eq!((n.hosts, d.hosts.len(), d.known_hosts["x:22"].as_str()), (1, 2, "gercek"));
        assert!(d.prefs.is_null());
    }

    #[test]
    fn log_name_cannot_escape_folder() {
        let d = tempfile::tempdir().unwrap();
        let (_f, p) = create_log(d.path(), "../../etc/x y").unwrap();
        assert_eq!(p.parent().unwrap(), d.path());
        assert!(create_log(d.path(), "../../etc/x y").is_err(), "var olan kaydın üstüne yazılmaz");
    }
}
