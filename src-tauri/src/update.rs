//! Updates (tauri-plugin-updater): latest.json of the newest GitHub release,
//! signed with the project's minisign key (the public key is in
//! tauri.conf.json). Checked at start and every six hours. Until the first
//! release the endpoint answers 404: that, and any other failure, is quiet.
//! A found update is offered in the tray and with one notification; it is
//! installed only when the user picks it.

use crate::tray::UpdateItem;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
struct Pending(Mutex<Option<Update>>);

pub fn start(app: AppHandle) {
    app.manage(Pending::default());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            check(&app, false).await;
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
        }
    });
}

/// Looks for an update; true if one is waiting.
async fn check(app: &AppHandle, asked: bool) -> bool {
    if app.state::<Pending>().0.lock().unwrap().is_some() {
        return true;
    }
    let found = match app.updater() {
        Ok(u) => u.check().await.ok().flatten(),
        Err(_) => None,
    };
    let Some(update) = found else {
        if asked {
            let _ = app.notification().builder().title("Uplance Mail").body("Die App ist aktuell.").show();
        }
        return false;
    };
    let version = update.version.clone();
    *app.state::<Pending>().0.lock().unwrap() = Some(update);
    let _ = app.state::<UpdateItem>().0.set_text(format!("Update auf {version} installieren"));
    let _ = app
        .notification()
        .builder()
        .title("Uplance Mail")
        .body(format!("Version {version} ist da. Installieren über das Symbol in der Taskleiste."))
        .show();
    true
}

/// The tray's update entry: check, or install what was found.
pub fn tray_clicked(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let pending = app.state::<Pending>().0.lock().unwrap().take();
        match pending {
            None => {
                check(&app, true).await;
            }
            Some(update) => {
                let _ = app.state::<UpdateItem>().0.set_text("Update wird installiert …");
                if update.download_and_install(|_, _| {}, || {}).await.is_ok() {
                    app.restart();
                }
                let _ = app.state::<UpdateItem>().0.set_text("Nach Updates suchen");
                let _ = app.notification().builder().title("Uplance Mail").body("Das Update ist fehlgeschlagen.").show();
            }
        }
    });
}
