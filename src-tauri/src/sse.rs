//! The server's event stream (GET /api/events) for the webview.
//!
//! Custom-scheme answers cannot stream, so the Rust side holds the
//! connection, with the jar's session cookie, and emits every event to the
//! page as `uplance:sse` {stream, type, data} (web/src/desktop/events.ts
//! turns them back into EventSource events). One stream at a time: the page
//! numbers its streams, and opening a new one ends the old one.
//!
//! The stream is the page's account slot's (`/api/events?_acct=<slot>`,
//! several accounts, jar.rs): the page acts as one account at a time, and
//! notifications follow it.
//!
//! - No session cookie for the slot: wait until there is one (the user signs in).
//! - 401: the slot's session is gone; its cookie is forgotten and the page
//!   gets "unauthorized" (it signs out, like the web app does).
//! - Any other failure or a silent connection: reconnect with a backoff
//!   (1 s doubling to 30 s); the server's "ready" on the new stream makes the
//!   page reload what it shows.

use crate::{jar::SLOTS, proxy::take_cookies, State, UPSTREAM};
use futures_util::StreamExt;
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::{sleep, timeout};

/// The server pings every 30 s or so; a stream silent for longer is dead.
const SILENT: Duration = Duration::from_secs(75);

#[derive(Default)]
pub struct Sse {
    current: std::sync::Mutex<Option<(u64, tauri::async_runtime::JoinHandle<()>)>>,
}

#[derive(Clone, Serialize)]
struct Frame<'a> {
    stream: u64,
    #[serde(rename = "type")]
    kind: &'a str,
    data: &'a str,
}

/// slot: the page's account slot (absent from pages before several
/// accounts: slot 0).
#[tauri::command]
pub fn sse_open(app: AppHandle, state: tauri::State<'_, State>, stream: u64, slot: Option<u8>) {
    let slot = slot.filter(|s| *s < SLOTS).unwrap_or(0);
    let task = tauri::async_runtime::spawn(run(app.clone(), stream, slot));
    if let Some((_, old)) = state.sse.current.lock().unwrap().replace((stream, task)) {
        old.abort();
    }
}

#[tauri::command]
pub fn sse_close(state: tauri::State<'_, State>, stream: u64) {
    let mut cur = state.sse.current.lock().unwrap();
    if cur.as_ref().is_some_and(|(id, _)| *id == stream) {
        if let Some((_, task)) = cur.take() {
            task.abort();
        }
    }
}

fn emit(app: &AppHandle, stream: u64, kind: &str, data: &str) {
    let _ = app.emit("uplance:sse", Frame { stream, kind, data });
}

async fn run(app: AppHandle, stream: u64, slot: u8) {
    let mut delay = Duration::from_secs(1);
    loop {
        let state = app.state::<State>();
        if !state.jar.has_session(slot) {
            sleep(Duration::from_secs(2)).await;
            continue;
        }
        let mut rb = state
            .client
            .get(format!("{UPSTREAM}/api/events?_acct={slot}"))
            .header("x-uplance-account", slot.to_string())
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .header(reqwest::header::CACHE_CONTROL, "no-cache");
        if let Some(c) = state.jar.header() {
            rb = rb.header(reqwest::header::COOKIE, c);
        }
        match rb.send().await {
            Ok(res) if res.status() == reqwest::StatusCode::UNAUTHORIZED => {
                state.jar.forget_slot(slot);
                emit(&app, stream, "unauthorized", "");
                delay = Duration::from_secs(1);
                continue; // waits for a new session
            }
            Ok(res) if res.status().is_success() => {
                take_cookies(&state.jar, res.headers());
                if read(&app, stream, res).await {
                    delay = Duration::from_secs(1);
                }
            }
            _ => {}
        }
        sleep(delay).await;
        delay = (delay * 2).min(Duration::from_secs(30));
    }
}

/// Reads one stream until it ends; true if it got as far as "ready".
async fn read(app: &AppHandle, stream: u64, res: reqwest::Response) -> bool {
    let mut body = res.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut ready = false;
    loop {
        let chunk = match timeout(SILENT, body.next()).await {
            Ok(Some(Ok(c))) => c,
            _ => return ready, // ended, failed or went silent
        };
        buf.extend_from_slice(&chunk);
        if buf.len() > 1 << 20 {
            return ready; // no event is this large: a broken stream
        }
        while let Some((end, skip)) = block_end(&buf) {
            let block = String::from_utf8_lossy(&buf[..end]).into_owned();
            buf.drain(..end + skip);
            if let Some((kind, data)) = parse_block(&block) {
                if kind == "ready" {
                    ready = true;
                }
                emit(app, stream, &kind, &data);
            }
        }
    }
}

/// Where the first event block ends (a blank line) and how long the separator is.
fn block_end(buf: &[u8]) -> Option<(usize, usize)> {
    for i in 0..buf.len() {
        if buf[i..].starts_with(b"\r\n\r\n") {
            return Some((i, 4));
        }
        if buf[i..].starts_with(b"\n\n") || buf[i..].starts_with(b"\r\r") {
            return Some((i, 2));
        }
    }
    None
}

/// One event block: its name ("message" by default) and data lines; None for comments only.
fn parse_block(block: &str) -> Option<(String, String)> {
    let mut kind = String::from("message");
    let mut data: Vec<&str> = Vec::new();
    let mut any = false;
    for line in block.lines() {
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => {
                kind = value.to_string();
                any = true;
            }
            "data" => {
                data.push(value);
                any = true;
            }
            _ => {}
        }
    }
    any.then(|| (kind, data.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_events() {
        assert_eq!(parse_block(": ping"), None);
        assert_eq!(
            parse_block("event: message.added\ndata: {\"mailboxId\":1}"),
            Some(("message.added".into(), "{\"mailboxId\":1}".into()))
        );
        assert_eq!(block_end(b"event: ready\ndata: {}\n\nrest"), Some((21, 2)));
    }
}
