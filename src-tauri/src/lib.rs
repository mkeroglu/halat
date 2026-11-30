mod agent;
mod bw;
mod error;
mod local;
mod model;
mod session;
mod ssh;
mod vault;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};

use serde::Serialize;
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    Manager, State,
};
use zeroize::Zeroizing;

use error::{Error, Result};
use model::{Host, Settings};
use session::{Cmd, Event, Flow, Prompts, Sessions, Ui};

pub struct App {
    vault: Mutex<vault::Vault>,
    pub bw: tokio::sync::Mutex<bw::Bw>,
    sessions: Arc<Sessions>,
    prompts: Arc<Prompts>,
}

impl App {
    pub fn vault(&self) -> MutexGuard<'_, vault::Vault> {
        self.vault.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn bw_path(&self) -> Result<String> {
        Ok(self.vault().data()?.settings.bw_path.clone())
    }

    fn ui(&self, events: Channel<Event>, data: Channel<InvokeResponseBody>) -> Ui {
        Ui { events, data, flow: Arc::new(Flow::default()), prompts: self.prompts.clone() }
    }
}

type AppState<'a> = State<'a, Arc<App>>;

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
    tauri::async_runtime::spawn_blocking(move || {
        let mut v = app.vault();
        if create {
            v.create(&password)
        } else {
            v.unlock(&password)
        }
    })
    .await
    .map_err(|e| Error::msg(e.to_string()))?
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

// ---- Sunucular ve ayarlar ----

#[tauri::command]
fn hosts_list(app: AppState) -> Result<Vec<Host>> {
    Ok(app.vault().data()?.hosts.clone())
}

#[tauri::command]
fn host_save(app: AppState, mut host: Host) -> Result<Host> {
    host.address = host.address.trim().to_owned();
    host.name = host.name.trim().to_owned();
    if host.address.is_empty() || host.port == 0 {
        return Err(Error::msg("Adres ve port gerekli"));
    }
    if host.name.is_empty() {
        host.name = host.address.clone();
    }
    app.vault().update(|d| {
        if host.id.is_empty() {
            host.id = uuid::Uuid::new_v4().to_string();
            d.hosts.push(host.clone());
        } else {
            let slot = d.hosts.iter_mut().find(|h| h.id == host.id);
            *slot.ok_or_else(|| Error::msg("Sunucu bulunamadı"))? = host.clone();
        }
        Ok(host)
    })
}

#[tauri::command]
fn host_delete(app: AppState, id: String) -> Result<()> {
    app.vault().update(|d| {
        d.hosts.retain(|h| h.id != id);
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
    let host = host.ok_or_else(|| Error::msg("Sunucu bulunamadı"))?;
    let app = app.inner().clone();
    let ui = app.ui(events, data);
    let (id, rx) = app.sessions.open(ui.flow.clone());
    tauri::async_runtime::spawn(async move {
        ssh::run(app.clone(), host, rx, ui, (cols, rows)).await;
        app.sessions.remove(id);
    });
    Ok(id)
}

#[tauri::command]
async fn local_open(
    app: AppState<'_>,
    cols: u16,
    rows: u16,
    events: Channel<Event>,
    data: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let ui = app.ui(events, data);
    let (id, rx) = app.sessions.open(ui.flow.clone());
    local::open(app.sessions.clone(), id, rx, ui, cols, rows).inspect_err(|_| app.sessions.remove(id))?;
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
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // HALAT_DATA_DIR taşınabilir kullanım ve testler içindir.
            let dir = match std::env::var_os("HALAT_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => app.path().app_data_dir()?,
            };
            app.manage(Arc::new(App {
                vault: Mutex::new(vault::Vault::new(dir.join("vault.json"))),
                bw: Default::default(),
                sessions: Default::default(),
                prompts: Default::default(),
            }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status,
            vault_create,
            vault_unlock,
            vault_lock,
            hosts_list,
            host_save,
            host_delete,
            known_host_forget,
            settings_get,
            settings_save,
            agent_status,
            bw_status,
            bw_login,
            bw_unlock,
            bw_lock,
            bw_logout,
            bw_sync,
            bw_set_server,
            bw_search,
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
