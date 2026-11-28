//! mailto: links (RFC 6068) to the web app's compose URL:
//! /mail/inbox?compose=1&to=..&cc=..&subject=.. (web/src/features/mail/prefill.ts,
//! which checks every value again).

use percent_encoding::percent_decode_str;

pub fn compose_path(link: &str) -> Option<String> {
    let rest = link.strip_prefix("mailto:").or_else(|| link.strip_prefix("MAILTO:"))?;
    let (to, query) = rest.split_once('?').unwrap_or((rest, ""));
    // In mailto: a "+" is a plus (an address tag), never a space.
    let decode = |s: &str| percent_decode_str(s).decode_utf8_lossy().into_owned();
    let mut q = url::form_urlencoded::Serializer::new(String::new());
    q.append_pair("compose", "1");
    let to = decode(to);
    if !to.trim().is_empty() {
        q.append_pair("to", to.trim());
    }
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = decode(v);
        match k.to_ascii_lowercase().as_str() {
            "to" | "cc" if !v.trim().is_empty() => {
                q.append_pair(&k.to_ascii_lowercase(), v.trim());
            }
            "subject" => {
                q.append_pair("subject", &v);
            }
            _ => {} // body, bcc, other headers: not prefilled
        }
    }
    Some(format!("/mail/inbox?{}", q.finish()))
}

#[cfg(test)]
mod tests {
    use super::compose_path;

    #[test]
    fn mailto_to_compose() {
        assert_eq!(compose_path("mailto:a@b.de").unwrap(), "/mail/inbox?compose=1&to=a%40b.de");
        assert_eq!(
            compose_path("mailto:a@b.de?subject=Hallo%20Welt&cc=c@d.de").unwrap(),
            "/mail/inbox?compose=1&to=a%40b.de&subject=Hallo+Welt&cc=c%40d.de"
        );
        assert_eq!(compose_path("mailto:?to=x%2By@z.de").unwrap(), "/mail/inbox?compose=1&to=x%2By%40z.de");
        assert!(compose_path("https://x").is_none());
    }
}
