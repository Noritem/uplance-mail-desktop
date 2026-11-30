//! Uplance Mail for the desktop: the web app in one system webview, served
//! from the app's own origin, with the API proxied by Rust (docs/ARCHITECTURE.md).

mod jar;
mod mailto;
mod proxy;
mod sse;
mod tray;
mod update;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

/// The server every /api request goes to.
pub const UPSTREAM: &str = "https://uplance.email";
/// The app's own URI scheme (proxy.rs).
pub const SCHEME: &str = "uplance";
pub const MAIN: &str = "main";

pub struct State {
    pub client: reqwest::Client,
    pub jar: Arc<jar::Jar>,
    pub sse: sse::Sse,
    /// Set by "Quit" in the tray: closing then really ends the app.
    pub quitting: AtomicBool,
}

/// The app origin as the webview sees it.
pub fn app_origin() -> &'static str {
    if cfg!(any(windows, target_os = "android")) {
        "http://uplance.localhost"
    } else {
        "uplance://localhost"
    }
}

fn is_app_url(u: &url::Url) -> bool {
    u.as_str() == app_origin() || u.as_str().starts_with(&format!("{}/", app_origin()))
}

fn os_name() -> &'static str {
    if cfg!(windows) {
        "Windows"
    } else if cfg!(target_os = "macos") {
        "macOS"
    } else {
        "Linux"
    }
}

/// Opens an http(s) URL in the system browser; nothing else leaves the app.
fn open_external(app: &AppHandle, u: &url::Url) {
    if u.scheme() == "http" || u.scheme() == "https" {
        let _ = app.opener().open_url(u.as_str(), None::<&str>);
    }
}

/// Shows the window and brings it to the front.
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        tray::memory_low(&w, false);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    update::window_hidden(app, false);
}

/// A mailto: link (from the OS or a link in a message): compose in the app.
fn open_mailto(app: &AppHandle, link: &str) {
    if let Some(path) = mailto::compose_path(link) {
        show_main(app);
        let _ = app.emit_to(MAIN, "uplance:open", path);
    }
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    let cut = |s: &str, n: usize| s.chars().filter(|c| !c.is_control()).take(n).collect::<String>();
    let _ = app
        .notification()
        .builder()
        .title(cut(&title, 120))
        .body(cut(&body, 200))
        .show();
}

pub fn run() {
    let client = reqwest::Client::builder()
        .user_agent(format!("UplanceMail-Desktop/{} ({})", env!("CARGO_PKG_VERSION"), os_name()))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(120))
        .build()
        .expect("http client");
    let state = State {
        client,
        jar: Arc::new(jar::Jar::load()),
        sse: sse::Sse::default(),
        quitting: AtomicBool::new(false),
    };

    let app = tauri::Builder::default()
        // First: a second start (e.g. a mailto: link) goes to this instance.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(proxy::handle(app, req).await);
            });
        })
        .invoke_handler(tauri::generate_handler![sse::sse_open, sse::sse_close, notify])
        .setup(|app| {
            let handle = app.handle().clone();

            // A mailto: link that started the app opens compose right away.
            let start = app
                .deep_link()
                .get_current()
                .ok()
                .flatten()
                .and_then(|urls| urls.into_iter().find(|u| u.scheme() == "mailto"))
                .and_then(|u| mailto::compose_path(u.as_str()))
                .unwrap_or_else(|| "/".to_string());
            let h = handle.clone();
            app.deep_link().on_open_url(move |ev| {
                for u in ev.urls() {
                    if u.scheme() == "mailto" {
                        open_mailto(&h, u.as_str());
                    }
                }
            });

            // Restarted by an automatic update while in the tray: stay there
            // (update.rs). A mailto: link still opens the window.
            let in_tray = update::take_start_in_tray(&handle) && start == "/";
            let url = url::Url::parse(&format!("{}{}", app_origin(), start))?;
            let nav = handle.clone();
            let popup = handle.clone();
            WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
                .title("Uplance Mail")
                .inner_size(1200.0, 800.0)
                .min_inner_size(380.0, 520.0)
                .visible(!in_tray)
                .on_navigation(move |u| {
                    if is_app_url(u) || u.scheme() == "about" {
                        return true;
                    }
                    if u.scheme() == "mailto" {
                        open_mailto(&nav, u.as_str());
                    } else {
                        open_external(&nav, u);
                    }
                    false
                })
                .on_new_window(move |u, _features| {
                    if u.scheme() == "mailto" {
                        open_mailto(&popup, u.as_str());
                    } else if is_app_url(&u) {
                        // An in-app link opened as a new tab: one window, so it opens here.
                        let path = match u.query() {
                            Some(q) => format!("{}?{}", u.path(), q),
                            None => u.path().to_string(),
                        };
                        let _ = popup.emit_to(MAIN, "uplance:open", path);
                    } else {
                        open_external(&popup, &u);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;

            tray::create(&handle)?;
            update::start(handle.clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the tray (new-mail
            // notifications go on); "Quit" in the tray ends it.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if !app.state::<State>().quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                    if let Some(w) = app.get_webview_window(window.label()) {
                        tray::memory_low(&w, true);
                    }
                    update::window_hidden(app, true);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the app");

    app.run(|app, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if code.is_none() && !app.state::<State>().quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
