//! Automatic updates (tauri-plugin-updater): latest.json of the newest GitHub
//! release, signed with the project's minisign key (the public key is in
//! tauri.conf.json). Any failure is quiet; the next check tries again.
//!
//! Checked shortly after start and then every hour. A found update is
//! downloaded in the background right away and installed by itself as soon
//! as the user is not using the app: the window has been closed to the tray
//! (or minimized) for two minutes. Until then the tray offers "restart and update now", and one notification
//! says it is ready. Drafts autosave a few seconds after the last keystroke
//! (Compose.tsx), so the grace period means no typing is lost.
//!
//! An update installed while the app sat in the tray starts it in the tray
//! again (the marker file below), so an update never pops the window up.

use crate::tray::UpdateItem;
use crate::MAIN;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(3600);
/// How often an idle app looks whether it may install a downloaded update.
const TICK: Duration = Duration::from_secs(60);
/// How long the window must have been out of sight before an update installs.
const IDLE: Duration = Duration::from_secs(120);
/// The marker that makes the restarted app start in the tray.
const MARKER: &str = "start-in-tray";

/// A downloaded update, ready to install.
struct Ready {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct Pending {
    ready: Mutex<Option<Ready>>,
    /// A check or download is running.
    busy: Mutex<bool>,
    /// Since when the window is out of sight (closed to the tray or minimized).
    hidden_since: Mutex<Option<Instant>>,
}

pub fn start(app: AppHandle) {
    app.manage(Pending::default());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        let mut last_check: Option<Instant> = None;
        loop {
            if last_check.map_or(true, |t| t.elapsed() >= CHECK_EVERY) {
                last_check = Some(Instant::now());
                fetch(&app, false).await;
            }
            install_if_idle(&app);
            tokio::time::sleep(TICK).await;
        }
    });
}

/// True once: the app was restarted by an update while it sat in the tray.
pub fn take_start_in_tray(app: &AppHandle) -> bool {
    marker(app).is_some_and(|p| std::fs::remove_file(p).is_ok())
}

fn marker(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(MARKER))
}

/// The window went out of sight (closed to the tray, minimized) or came back.
pub fn window_hidden(app: &AppHandle, hidden: bool) {
    let Some(p) = app.try_state::<Pending>() else { return };
    let mut since = p.hidden_since.lock().unwrap();
    if !hidden {
        *since = None;
    } else if since.is_none() {
        *since = Some(Instant::now());
    }
}

fn out_of_sight(app: &AppHandle) -> bool {
    match app.get_webview_window(MAIN) {
        Some(w) => !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false),
        None => true,
    }
}

/// Looks for an update and downloads it. asked: the user picked "check" in the tray.
async fn fetch(app: &AppHandle, asked: bool) {
    let p = app.state::<Pending>();
    if p.ready.lock().unwrap().is_some() {
        return;
    }
    {
        let mut busy = p.busy.lock().unwrap();
        if *busy {
            return;
        }
        *busy = true;
    }
    let found = match app.updater() {
        Ok(u) => u.check().await.ok().flatten(),
        Err(_) => None,
    };
    let Some(update) = found else {
        *p.busy.lock().unwrap() = false;
        if asked {
            notify(app, "Die App ist aktuell.");
        }
        return;
    };
    let version = update.version.clone();
    set_item(app, &format!("Update auf {version} wird geladen …"));
    let bytes = update.download(|_, _| {}, || {}).await;
    *p.busy.lock().unwrap() = false;
    let Ok(bytes) = bytes else {
        set_item(app, "Nach Updates suchen");
        if asked {
            notify(app, "Das Update konnte nicht geladen werden.");
        }
        return;
    };
    *p.ready.lock().unwrap() = Some(Ready { update, bytes });
    set_item(app, &format!("Neu starten und auf {version} aktualisieren"));
    if out_of_sight(app) {
        // Nobody is looking: the idle timer installs it.
        window_hidden(app, true);
    } else {
        notify(app, &format!("Version {version} ist bereit und wird installiert, sobald du das Fenster schließt."));
    }
}

/// Installs a downloaded update once the window has been out of sight for a while.
fn install_if_idle(app: &AppHandle) {
    let p = app.state::<Pending>();
    if p.ready.lock().unwrap().is_none() {
        return;
    }
    // The live window state counts; the events in lib.rs only make it exact.
    let hidden = out_of_sight(app);
    window_hidden(app, hidden);
    if !hidden {
        return;
    }
    let idle = p.hidden_since.lock().unwrap().is_some_and(|t| t.elapsed() >= IDLE);
    if idle {
        install(app, true);
    }
}

/// Installs the downloaded update and restarts. in_tray: the app comes back in the tray.
fn install(app: &AppHandle, in_tray: bool) {
    let Some(ready) = app.state::<Pending>().ready.lock().unwrap().take() else { return };
    set_item(app, "Update wird installiert …");
    let mark = if in_tray { marker(app) } else { None };
    if let Some(m) = &mark {
        if let Some(dir) = m.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(m, b"");
    }
    // On Windows install() runs the installer, which ends this process and
    // starts the new version; elsewhere it replaces the app and we restart.
    if ready.update.install(&ready.bytes).is_ok() {
        app.restart();
    }
    if let Some(m) = mark {
        let _ = std::fs::remove_file(m);
    }
    set_item(app, "Nach Updates suchen");
    notify(app, "Das Update ist fehlgeschlagen. Die App versucht es später noch einmal.");
}

/// The tray's update entry: install what is ready (restart now), or check.
pub fn tray_clicked(app: AppHandle) {
    if app.state::<Pending>().ready.lock().unwrap().is_some() {
        install(&app, out_of_sight(&app));
        return;
    }
    tauri::async_runtime::spawn(async move {
        fetch(&app, true).await;
    });
}

fn set_item(app: &AppHandle, text: &str) {
    let _ = app.state::<UpdateItem>().0.set_text(text);
}

fn notify(app: &AppHandle, body: &str) {
    let _ = app.notification().builder().title("Uplance Mail").body(body).show();
}
