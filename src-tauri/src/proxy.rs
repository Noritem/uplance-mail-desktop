//! The app's own origin: the `uplance` URI scheme (on Windows WebView2 serves
//! it as `http://uplance.localhost/`, a secure context for WebCrypto).
//!
//! - `/api/*` is forwarded to the real server (`UPSTREAM`) with the session
//!   cookie from the jar; the answer goes back without its cookies.
//! - Everything else is the web app, embedded in the binary, with the SPA
//!   fallback to index.html and the web app's CSP adapted to this origin.

use crate::{jar::Jar, State, UPSTREAM};
use std::borrow::Cow;
use tauri::http::{header, HeaderValue, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

/// The web app's CSP (internal/httpapi/spa.go appCSP) for the app origin:
/// no Turnstile (sign-up opens in the browser), the Tauri IPC in
/// connect-src, no inline scripts (the desktop index.html has none).
pub const APP_CSP: &str = concat!(
    "default-src 'self'; ",
    "script-src 'self' 'wasm-unsafe-eval'; ",
    "worker-src 'self'; ",
    "style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' data: blob:; ",
    "media-src 'self' data: blob:; ",
    "font-src 'self' data:; ",
    "connect-src 'self' ipc: http://ipc.localhost; ",
    "frame-src 'self' blob:; ",
    "object-src 'none'; ",
    "base-uri 'self'; ",
    "form-action 'self'; ",
    "frame-ancestors 'none'; ",
    "require-trusted-types-for 'script'; ",
    "trusted-types uplance-quote uplance-parse uplance-frame uplance-static uplance-script default dompurify; ",
    "report-uri /api/csp-report"
);

/// Request headers passed on to the server. Never Origin, Referer, Cookie
/// (the jar's) or the Sec-Fetch-* family: the server treats the app like any
/// non-browser client.
const FORWARD: &[&str] = &[
    "content-type",
    "accept",
    "accept-language",
    "x-csrf-token",
    "range",
    "if-none-match",
    "if-modified-since",
];

/// Response headers that are not passed back: cookies stay in Rust,
/// transport headers belong to the upstream connection.
const DROP: &[&str] = &[
    "set-cookie",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "content-length",
    "content-encoding",
    "strict-transport-security",
    "alt-svc",
    "upgrade",
];

type Res = Response<Cow<'static, [u8]>>;

pub async fn handle(app: AppHandle, req: Request<Vec<u8>>) -> Res {
    let path = req.uri().path().to_string();
    if path == "/api" || path.starts_with("/api/") {
        api(&app, req).await
    } else {
        asset(&app, &path)
    }
}

fn plain(status: StatusCode, body: &'static str) -> Res {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Cow::Borrowed(body.as_bytes()))
        .unwrap()
}

fn json_error(status: StatusCode, code: &str, message: &str) -> Res {
    let body = serde_json::json!({ "error": { "code": code, "message": message } }).to_string();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Cow::Owned(body.into_bytes()))
        .unwrap()
}

fn asset(app: &AppHandle, path: &str) -> Res {
    let Some(a) = app.asset_resolver().get(path.to_string()) else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    // The resolver falls back to index.html (the SPA's routes). A missing
    // file (a name with an extension) is a 404 instead, not the page.
    let file = path.rsplit('/').next().is_some_and(|n| n.contains('.') && !n.ends_with(".html"));
    if file {
        if let Some(index) = app.asset_resolver().get("index.html".to_string()) {
            if index.bytes == a.bytes {
                return plain(StatusCode::NOT_FOUND, "not found");
            }
        }
    }
    let html = a.mime_type.starts_with("text/html") || !file;
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, a.mime_type.as_str())
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
    if html {
        b = b
            .header("Content-Security-Policy", APP_CSP)
            .header("X-Frame-Options", "DENY")
            .header(header::CACHE_CONTROL, "no-cache");
    }
    b.body(Cow::Owned(a.bytes)).unwrap()
}

async fn api(app: &AppHandle, req: Request<Vec<u8>>) -> Res {
    let state = app.state::<State>();
    let path = req.uri().path().to_string();
    // The event stream cannot go through a custom scheme (no streaming):
    // the Rust side holds it (sse.rs).
    if path == "/api/events" {
        return json_error(StatusCode::NOT_FOUND, "not_found", "The event stream is bridged by the app.");
    }
    let pq = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or(path.clone());
    let method = req.method().clone();
    let url = format!("{UPSTREAM}{pq}");

    let mut rb = state.client.request(method.clone(), url);
    for name in FORWARD {
        if let Some(v) = req.headers().get(*name) {
            rb = rb.header(*name, v.as_bytes());
        }
    }
    if let Some(c) = state.jar.header() {
        rb = rb.header(header::COOKIE, c);
    }
    let body = req.into_body();
    if !body.is_empty() {
        rb = rb.body(body);
    }

    let res = match rb.send().await {
        Ok(r) => r,
        Err(_) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                "network",
                "Cannot reach the server. Check your connection and try again.",
            )
        }
    };
    let status = res.status();
    let headers = res.headers().clone();
    take_cookies(&state.jar, &headers);
    let bytes = match res.bytes().await {
        Ok(b) => b,
        Err(_) => {
            return json_error(StatusCode::BAD_GATEWAY, "network", "The connection to the server broke off.")
        }
    };

    // Sign-out: the web app's logout, or the server finds the session gone.
    let signed_out = (method == Method::POST && path == "/api/auth/logout")
        || (status == StatusCode::UNAUTHORIZED
            && !path.starts_with("/api/auth/")
            && std::str::from_utf8(&bytes).is_ok_and(|s| s.contains("\"unauthorized\"")));
    if signed_out {
        state.jar.clear();
    }

    let mut b = Response::builder().status(status.as_u16());
    for (k, v) in headers.iter() {
        if DROP.contains(&k.as_str()) {
            continue;
        }
        if let Ok(v) = HeaderValue::from_bytes(v.as_bytes()) {
            b = b.header(k.as_str(), v);
        }
    }
    b.body(Cow::Owned(bytes.to_vec()))
        .unwrap_or_else(|_| json_error(StatusCode::BAD_GATEWAY, "network", "Bad answer from the server."))
}

/// Keeps the cookies a response sets.
pub fn take_cookies(jar: &Jar, headers: &reqwest::header::HeaderMap) {
    jar.store(headers.get_all(reqwest::header::SET_COOKIE).iter().filter_map(|v| v.to_str().ok()));
}
