//! The app's own origin: the `uplance` URI scheme (on Windows WebView2 serves
//! it as `http://uplance.localhost/`, a secure context for WebCrypto).
//!
//! - `/api/*` is forwarded to the real server (`UPSTREAM`) with the session
//!   cookie from the jar; the answer goes back without its cookies. What the
//!   app itself cannot have sent (another origin, a sandboxed frame) is
//!   refused first.
//! - Everything else is the web app, embedded in the binary, with the SPA
//!   fallback to index.html and the web app's CSP adapted to this origin.

use crate::{
    app_origin,
    jar::{request_slot, Jar},
    State, UPSTREAM,
};
use std::borrow::Cow;
use tauri::http::{header, HeaderValue, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

/// Only used should Tauri give an HTML asset without its CSP (it always
/// does, see below): nothing runs then.
const NO_CSP_FALLBACK: &str = "default-src 'none'; frame-ancestors 'none'";

/// Request headers passed on to the server. Never Origin, Referer, Cookie
/// (the jar's) or the webview's Sec-Fetch-* family; `refused` has checked
/// them, and the server gets a fixed `Sec-Fetch-Site: same-origin`.
const FORWARD: &[&str] = &[
    "content-type",
    "accept",
    "accept-language",
    "x-csrf-token",
    // the account slot the request acts as (several accounts, jar.rs)
    "x-uplance-account",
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
    // The CSP is app.security.csp in tauri.conf.json: the web app's appCSP
    // (internal/httpapi/spa.go) for this origin, without Turnstile (sign-up
    // opens in the browser), with the Tauri IPC in connect-src. Tauri also
    // sends it on its own protocol. It adds the hash of index.html's inline
    // theme script to script-src, like spa.go does (plus those of the app's
    // own .js files); style-src is left alone (dangerousDisableAssetCsp-
    // Modification), since a style nonce would switch off 'unsafe-inline'.
    let csp = a.csp_header.clone().unwrap_or_else(|| NO_CSP_FALLBACK.to_string());
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, a.mime_type.as_str())
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
    if html {
        b = b
            .header("Content-Security-Policy", csp)
            .header("X-Frame-Options", "DENY")
            .header(header::CACHE_CONTROL, "no-cache");
    }
    b.body(Cow::Owned(a.bytes)).unwrap()
}

/// What the app's own page cannot have sent: a request another site or a
/// sandboxed (opaque-origin) frame started.
fn refused(req: &Request<Vec<u8>>) -> bool {
    refused_on(req, cfg!(any(windows, target_os = "android")))
}

/// `webview2`: the page is served as `http://uplance.localhost` (Windows),
/// and the browser sends Origin and Sec-Fetch-Site as for any http origin
/// (checked with a probe app): fetch and XMLHttpRequest send Origin with
/// every non-GET request and every cross-origin one (`null` from a sandboxed
/// frame), so a request that can change something must carry the app's
/// Origin, and no request may carry another.
///
/// Otherwise WebKit (Linux, macOS) serves the `uplance://` scheme, and it
/// does not mark the app's own requests that way: 0.1.4 refused every
/// sign-in on Linux. There only a request that names a web origin other than
/// the app's is refused. Pages from the web never load in the app (the
/// navigation hook opens them in the browser), and the sandboxed mail frames
/// run no scripts, so this is no less than before the check existed.
fn refused_on(req: &Request<Vec<u8>>, webview2: bool) -> bool {
    let h = req.headers();
    // The browser's own CSP reports (report-uri) carry Origin: null under
    // the page's no-referrer policy; they change nothing.
    if req.uri().path() == "/api/csp-report" {
        return false;
    }
    let origin = h.get(header::ORIGIN).map(|o| o.as_bytes());
    if !webview2 {
        // Some WebKitGTK versions (Linux Mint 22, 0.1.7) still refused the
        // app's own sign-in; a plain localhost origin (no port: nothing on
        // the web, no local dev server) is taken as the app's own as well.
        return origin.is_some_and(|o| {
            o != app_origin().as_bytes()
                && o != b"http://localhost"
                && o != b"https://localhost"
                && (o.starts_with(b"http://") || o.starts_with(b"https://"))
        });
    }
    if let Some(site) = h.get("sec-fetch-site") {
        if site != "same-origin" && site != "none" {
            return true;
        }
    }
    match origin {
        Some(o) => o != app_origin().as_bytes(),
        None => req.method() != Method::GET && req.method() != Method::HEAD,
    }
}

async fn api(app: &AppHandle, req: Request<Vec<u8>>) -> Res {
    let state = app.state::<State>();
    let path = req.uri().path().to_string();
    if refused(&req) {
        // What was seen goes into the message: a refusal of the app's own
        // request (a webview that labels it differently) can then be told
        // from a real foreign one in a bug report.
        let h = req.headers();
        let shown = |n: &str| {
            h.get(n)
                .and_then(|v| v.to_str().ok())
                .map(|v| v.chars().filter(|c| !c.is_control()).take(80).collect::<String>())
                .unwrap_or_else(|| "-".into())
        };
        let seen = format!("Origin {}, Sec-Fetch-Site {}", shown("origin"), shown("sec-fetch-site"));
        eprintln!("proxy: refused {} {path} ({seen})", req.method());
        return json_error(
            StatusCode::FORBIDDEN,
            "cross_site",
            &format!("Only the app itself may send this request. ({seen})"),
        );
    }
    // The event stream cannot go through a custom scheme (no streaming):
    // the Rust side holds it (sse.rs).
    if path == "/api/events" {
        return json_error(StatusCode::NOT_FOUND, "not_found", "The event stream is bridged by the app.");
    }
    let pq = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or(path.clone());
    let method = req.method().clone();
    // The slot as the server reads it; None for a request the server refuses
    // (then no cookie is forgotten below).
    let named: Vec<&str> =
        req.headers().get_all("x-uplance-account").iter().map(|v| v.to_str().unwrap_or("x")).collect();
    let slot = request_slot(&named, req.uri().query());
    let url = format!("{UPSTREAM}{pq}");

    let mut rb = state.client.request(method.clone(), url);
    for name in FORWARD {
        if let Some(v) = req.headers().get(*name) {
            rb = rb.header(*name, v.as_bytes());
        }
    }
    // The server's browser checks (CrossOriginProtection, Fetch Metadata)
    // see the app's own request: refused() has let only those through.
    rb = rb.header("sec-fetch-site", "same-origin");
    if let Some(c) = state.jar.header() {
        rb = rb.header(header::COOKIE, c);
    }
    // Sign-out ends the session here whatever the server answers (or if it
    // cannot be reached): the cookie went into this request already. One
    // account's sign-out forgets its slot's cookie; signing out of all
    // accounts wipes the jar.
    let logout = method == Method::POST && path == "/api/auth/logout";
    let logout_all = method == Method::POST && path == "/api/auth/logout-all";
    if let (true, Some(slot)) = (logout, slot) {
        state.jar.forget_slot(slot);
    }
    if logout_all {
        state.jar.clear();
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

    // The server finds the slot's session gone: that account is signed out
    // (the jar already took the server's deletion of its cookie, if any).
    let gone = status == StatusCode::UNAUTHORIZED
        && !path.starts_with("/api/auth/")
        && std::str::from_utf8(&bytes).is_ok_and(|s| s.contains("\"unauthorized\""));
    if let (true, Some(slot)) = (gone, slot) {
        state.jar.forget_slot(slot);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn req(method: Method, path: &str, headers: &[(&str, &str)]) -> Request<Vec<u8>> {
        let mut b = Request::builder().method(method).uri(format!("{}{path}", app_origin()));
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        b.body(Vec::new()).unwrap()
    }

    /// The headers WebView2 sends to the custom scheme (checked with a probe
    /// app): no Sec-Fetch-*, Origin on non-GET and cross-origin requests.
    #[test]
    fn refuses_what_the_app_cannot_send() {
        let refused = |r: &Request<Vec<u8>>| refused_on(r, true);
        let me = app_origin();
        assert!(!refused(&req(Method::GET, "/api/me", &[])));
        assert!(!refused(&req(Method::POST, "/api/auth/logout", &[("origin", me)])));
        assert!(!refused(&req(Method::DELETE, "/api/x", &[("origin", me), ("sec-fetch-site", "same-origin")])));
        assert!(!refused(&req(Method::POST, "/api/csp-report", &[("origin", "null")])));
        // a sandboxed mail frame, another page, a missing Origin
        assert!(refused(&req(Method::POST, "/api/x", &[("origin", "null")])));
        assert!(refused(&req(Method::GET, "/api/x", &[("origin", "null")])));
        assert!(refused(&req(Method::POST, "/api/x", &[("origin", "https://evil.example")])));
        assert!(refused(&req(Method::POST, "/api/x", &[])));
        assert!(refused(&req(Method::GET, "/api/x", &[("sec-fetch-site", "cross-site")])));
        assert!(refused(&req(Method::GET, "/api/x", &[("sec-fetch-site", "same-site")])));
    }

    /// WebKit (Linux, macOS): whatever it sends for the app's own requests
    /// (no Origin, `null`, its own scheme, any Sec-Fetch-Site) passes; a web
    /// origin other than the app's does not.
    #[test]
    fn webkit_refuses_only_foreign_web_origins() {
        let refused = |r: &Request<Vec<u8>>| refused_on(r, false);
        for h in [
            &[][..],
            &[("origin", "null")][..],
            &[("origin", "uplance://localhost")][..],
            &[("origin", "uplance://localhost"), ("sec-fetch-site", "cross-site")][..],
            &[("sec-fetch-site", "same-site")][..],
            &[("origin", "http://localhost")][..],
            &[("origin", "https://localhost")][..],
        ] {
            assert!(!refused(&req(Method::POST, "/api/auth/login", h)), "{h:?}");
            assert!(!refused(&req(Method::GET, "/api/me", h)), "{h:?}");
        }
        assert!(refused(&req(Method::POST, "/api/x", &[("origin", "https://evil.example")])));
        assert!(refused(&req(Method::GET, "/api/x", &[("origin", "http://localhost:8080")])));
    }
}
