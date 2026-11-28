//! The cookie jar for the one upstream host (mail.uplance.cloud).
//!
//! The session cookie (`__Host-um_session`) lives here, in the Rust side;
//! the webview never sees it. The jar is kept in the operating system's
//! credential store (Windows Credential Manager, macOS Keychain, the Secret
//! Service on Linux) so a restart keeps the user signed in, and it is wiped
//! on sign-out.
//!
//! Only one host is ever talked to, so cookie attributes (Domain, Path,
//! Secure, SameSite) are not needed: every cookie the server sets goes back
//! with every request to it, until it expires or the server deletes it.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// The session cookie's name (internal/httpapi SessionCookieSecure).
pub const SESSION_COOKIE: &str = "__Host-um_session";

const KEYRING_SERVICE: &str = "cloud.uplance.mail.desktop";
const KEYRING_USER: &str = "session-cookies";

#[derive(Clone, Serialize, Deserialize)]
struct Cookie {
    name: String,
    value: String,
    /// Unix seconds; None for a cookie without Max-Age/Expires.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires: Option<i64>,
}

pub struct Jar {
    cookies: Mutex<Vec<Cookie>>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn entry() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

impl Jar {
    /// The jar saved by the last run, or an empty one.
    pub fn load() -> Self {
        let cookies = entry()
            .and_then(|e| e.get_password().ok())
            .and_then(|s| serde_json::from_str::<Vec<Cookie>>(&s).ok())
            .unwrap_or_default();
        let jar = Jar { cookies: Mutex::new(cookies) };
        jar.expire();
        jar
    }

    fn expire(&self) {
        let t = now();
        self.cookies.lock().unwrap().retain(|c| c.expires.map_or(true, |e| e > t));
    }

    /// The Cookie header for the next request, if there is any cookie.
    pub fn header(&self) -> Option<String> {
        self.expire();
        let c = self.cookies.lock().unwrap();
        if c.is_empty() {
            return None;
        }
        Some(c.iter().map(|c| format!("{}={}", c.name, c.value)).collect::<Vec<_>>().join("; "))
    }

    /// There is a session cookie (the user is, or may be, signed in).
    pub fn has_session(&self) -> bool {
        self.expire();
        self.cookies.lock().unwrap().iter().any(|c| c.name == SESSION_COOKIE)
    }

    /// Takes the Set-Cookie headers of a response; saves the jar if it changed.
    pub fn store<'a>(&self, set_cookies: impl Iterator<Item = &'a str>) {
        let mut changed = false;
        {
            let mut jar = self.cookies.lock().unwrap();
            for raw in set_cookies {
                let Some(c) = parse(raw) else { continue };
                let before = jar.len();
                jar.retain(|x| x.name != c.name);
                let removed = jar.len() != before;
                let live = !c.value.is_empty() && c.expires.map_or(true, |e| e > now());
                if live {
                    jar.push(c);
                    changed = true;
                } else if removed {
                    changed = true;
                }
            }
        }
        if changed {
            self.save();
        }
    }

    /// Forgets every cookie, here and in the credential store (sign-out).
    pub fn clear(&self) {
        let was = {
            let mut jar = self.cookies.lock().unwrap();
            let was = !jar.is_empty();
            jar.clear();
            was
        };
        if was {
            if let Some(e) = entry() {
                let _ = e.delete_credential();
            }
        }
    }

    fn save(&self) {
        let Some(e) = entry() else { return };
        let cookies = self.cookies.lock().unwrap().clone();
        if cookies.is_empty() {
            let _ = e.delete_credential();
        } else if let Ok(s) = serde_json::to_string(&cookies) {
            let _ = e.set_password(&s);
        }
    }
}

/// One Set-Cookie header: name, value and when it expires (Max-Age wins over Expires).
fn parse(raw: &str) -> Option<Cookie> {
    let mut parts = raw.split(';');
    let (name, value) = parts.next()?.split_once('=')?;
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let mut max_age: Option<i64> = None;
    let mut expires: Option<i64> = None;
    for attr in parts {
        let (k, v) = attr.split_once('=').unwrap_or((attr, ""));
        match k.trim().to_ascii_lowercase().as_str() {
            "max-age" => max_age = v.trim().parse::<i64>().ok(),
            "expires" => {
                expires = httpdate::parse_http_date(v.trim())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64); // unreadable: a cookie for this run
            }
            _ => {}
        }
    }
    let expires = match max_age {
        Some(s) if s <= 0 => Some(0),
        Some(s) => Some(now() + s),
        None => expires,
    };
    Some(Cookie { name: name.to_string(), value: value.trim().to_string(), expires })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_session_and_deletion() {
        let c = parse("__Host-um_session=abc; Path=/; Secure; HttpOnly; SameSite=Lax").unwrap();
        assert_eq!((c.name.as_str(), c.value.as_str(), c.expires), ("__Host-um_session", "abc", None));
        let d = parse("__Host-um_session=; Path=/; Max-Age=0").unwrap();
        assert_eq!(d.expires, Some(0));
        let e = parse("x=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT").unwrap();
        assert_eq!(e.expires, Some(0));
        assert!(parse("novalue").is_none());
    }
}
