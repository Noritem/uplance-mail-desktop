//! The tray icon: show/hide the window, updates, quit. Closing the window
//! only hides it (lib.rs), so new-mail notifications keep coming. After a
//! while in the tray the page locks the mailbox (`hidden`).

use crate::{show_main, State, MAIN};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

/// How long the window may sit hidden in the tray before the mailbox locks.
const LOCK_AFTER: Duration = Duration::from_secs(15 * 60);

/// The tray's update entry: "check" until an update is found, then "install".
pub struct UpdateItem(pub MenuItem<tauri::Wry>);

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Anzeigen / Ausblenden", true, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "Nach Updates suchen", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&toggle, &update, &sep, &quit])?;
    app.manage(UpdateItem(update));

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Uplance Mail")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "toggle" => toggle_main(app),
            "update" => crate::update::tray_clicked(app.clone()),
            "quit" => {
                app.state::<State>().quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn toggle_main(app: &AppHandle) {
    let Some(w) = app.get_webview_window(MAIN) else { return };
    if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
        let _ = w.hide();
        memory_low(&w, true);
        hidden(app, true);
    } else {
        show_main(app);
    }
}

/// The window went to the tray (hidden) or came back. Hidden for LOCK_AFTER,
/// the page gets `uplance:lock` and forgets the mailbox keys
/// (web/src/desktop/index.ts: forgetKeys(false)); the session stays, so
/// notifications go on, and showing the window asks for the password again.
/// In the browser the keys end with the tab; closing the app's window only
/// hides it, so this is the stand-in.
pub fn hidden(app: &AppHandle, hidden: bool) {
    let n = app.state::<State>().hidden.fetch_add(1, Ordering::SeqCst) + 1;
    if !hidden {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LOCK_AFTER).await;
        // Shown (or hidden again) meanwhile: that event decides.
        if app.state::<State>().hidden.load(Ordering::SeqCst) != n {
            return;
        }
        if app.get_webview_window(MAIN).is_some_and(|w| !w.is_visible().unwrap_or(true)) {
            let _ = app.emit_to(MAIN, "uplance:lock", ());
        }
    });
}

/// While hidden in the tray, WebView2 is asked to use as little memory as it
/// can (ICoreWebView2_19 MemoryUsageTargetLevel); back to normal when shown.
#[cfg(windows)]
pub fn memory_low(w: &WebviewWindow, low: bool) {
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(core19) = core.cast::<ICoreWebView2_19>() else { return };
        let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        let _ = core19.SetMemoryUsageTargetLevel(level);
    });
}

#[cfg(not(windows))]
pub fn memory_low(_w: &WebviewWindow, _low: bool) {}
