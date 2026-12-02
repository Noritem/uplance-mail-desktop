# Architecture

Uplance Mail Desktop is the Uplance Mail web app in one system webview
(WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux), wrapped by a
small Rust program built with [Tauri v2](https://v2.tauri.app). The goal is
the lowest memory use possible for a full mail client: no bundled browser
engine, one window, no 3D effects, no service worker.

```
 webview (http://uplance.localhost/ on Windows, uplance://localhost/ elsewhere)
   |  pages, scripts, wasm  -> embedded in the binary (src-tauri/src/proxy.rs)
   |  fetch("/api/...")     -> Rust proxy -> https://uplance.email/api/...
   |  server events         <- Rust holds GET /api/events, emits Tauri events
   |  notify / sse_open     -> Tauri commands (the only IPC the page may use)
   v
 Rust: cookie jar (OS credential store), tray, notifications, mailto:, updater
```

## The app's own origin

The built web app (`web/dist`) is embedded in the executable by Tauri's asset
embedding (compressed at build time). It is served from a custom URI scheme,
`uplance`, registered with `register_asynchronous_uri_scheme_protocol`. On
Windows WebView2 maps it to `http://uplance.localhost/`, which browsers treat
as a secure context, so WebCrypto, WebAssembly and workers behave as on
`https://uplance.email`. Paths without a file fall back to
`index.html` (the single-page app's routes); a missing file is a 404.

HTML answers carry the web app's Content-Security-Policy, adapted to this
origin (`app.security.csp` in `src-tauri/tauri.conf.json`, the one source):
scripts only from the app itself plus `'wasm-unsafe-eval'` and, by its hash,
the inline theme script of `index.html` (Tauri adds the hash at build time,
as `spa.go` does on the server), Trusted Types with the web app's
policy names, `connect-src` limited to the app origin and Tauri's IPC
endpoint. Tauri's own protocol (`http://tauri.localhost`), which serves the
same files but is never used, sends the same CSP and is never navigated to. Cloudflare Turnstile is not allowed (sign-up happens in the
browser, see below). No remote script is ever loaded.

## API proxy

Every request to `/api/*` on the app origin is answered by Rust
(`proxy.rs`), which forwards it with `reqwest` (rustls, HTTPS only, no
redirects) to `https://uplance.email/api/*`:

- method, query string and body are passed on unchanged;
- a request the app's page cannot have sent is refused with 403 first:
  `Sec-Fetch-Site` other than `same-origin`/`none`, an `Origin` other than
  the app origin (a sandboxed frame sends `null`), or a non-GET request
  without `Origin` (fetch and XMLHttpRequest always send it there);
- of the request headers only `Content-Type`, `Accept`, `Accept-Language`,
  `X-CSRF-Token`, `X-Uplance-Account` (the account slot, below), `Range`,
  `If-None-Match` and `If-Modified-Since` are passed on. `Origin`, `Referer` and the webview's `Sec-Fetch-*` headers are
  not; the server gets a fixed `Sec-Fetch-Site: same-origin`, so its
  browser checks (cross-origin protection, Fetch Metadata) see the app's
  own request;
- the `User-Agent` is `UplanceMail-Desktop/<version> (<OS>)`;
- the answer's status, headers and body go back to the page, without
  `Set-Cookie` and without transport headers.

The web app's CSRF handling is unchanged: it reads the token from
`/api/me` and sends `X-CSRF-Token` with every non-GET request.

## Cookie storage

The session cookie (`__Host-um_session`) never reaches the webview. Rust
keeps the cookies of `uplance.email` in its own small jar (`jar.rs`)
and adds them to every proxied request. The jar is saved, as JSON, in the
operating system's credential store via the `keyring` crate:

| OS      | Store                                   |
|---------|-----------------------------------------|
| Windows | Credential Manager (generic credential) |
| macOS   | Keychain                                |
| Linux   | Secret Service (GNOME Keyring, KWallet) |

The entry is `cloud.uplance.mail.desktop` / `session-cookies` (on Windows
the generic credential `session-cookies.cloud.uplance.mail.desktop`).

**Several accounts.** Up to five accounts can be signed in at once, as in
the web app (main repository, docs/ARCHITECTURE.md 5i). Each has an account
slot 0 to 4 with its own session cookie (`__Host-um_session`,
`__Host-um_session_1`, ...), all in the one jar. The page acts as one slot
at a time and names it on every request (`X-Uplance-Account`, or `_acct=` in
the query for links); switching accounts loads the page again. A slot's
cookie is forgotten when that account signs out (`POST /api/auth/logout`
naming the slot, also when the server cannot be reached) or when the server
says its session is gone (a 401 `unauthorized` answer outside `/api/auth/`
for that slot, or a 401 on its event stream). The proxy reads the slot
exactly as the server does (`jar.rs request_slot`): a request the server
refuses (two values, a value out of range, header and query disagreeing)
forgets no cookie. `POST /api/auth/logout-all`
("Sign out of all accounts") wipes the jar; the credential store entry is
deleted once the jar is empty, and by the Windows uninstaller (not when an
update runs it).

The keys that decrypt the mailbox are not affected by this: as in the web
app they live only in the page's memory (and its session storage). After a
restart the session is still signed in, and the app asks for the password
to unlock the mailbox, like a reloaded browser tab whose tab was closed.

## Server events (SSE bridge)

The web app listens to `GET /api/events` with `EventSource`. Custom-scheme
answers are complete responses and cannot stream, so in the desktop build
(`VITE_DESKTOP=1`) `web/src/api/events.ts` uses `DesktopEventSource`
(`web/src/desktop/events.ts`) instead:

1. the page calls the command `sse_open` with a stream number;
2. Rust (`sse.rs`) opens `/api/events?_acct=<slot>` for the page's account
   slot (the command's `slot` argument; 0 when absent) with the jar's
   cookies, parses the event stream and emits each event as the Tauri event
   `uplance:sse` `{stream, type, data}`;
3. `DesktopEventSource` turns them back into named events, so the rest of
   the web app (`useServerEvents`) is unchanged.

Rust reconnects with a backoff (1 s, doubling to 30 s) when the connection
drops or stays silent for 75 s; the server's `ready` on the new stream makes
the page reload what it shows, as in the browser. Without a session cookie
for the slot it waits until the user signs in. A 401 forgets the slot's
cookie and sends `unauthorized`, which signs the page out.

## Notifications, tray, mailto:

With several accounts all of this follows the **active account** (the one
the window shows): only its event stream is open, so new-mail
notifications are its own, and a mailto: link or a notification click opens
in it (compose then offers "Send from account" to pick another). The tray
lock forgets the keys of every account in the window.

- **New mail** (`web/src/desktop/index.ts`): on `message.added`, while the
  window is not in front, the page checks that the message is new and unseen
  in the inbox and calls the command `notify`. Rust shows a system
  notification (tauri-plugin-notification). It names sender and subject only
  if the user's setting (Settings, Notifications, "full") allows it, else it
  says "Neue Nachricht" / "New message". The subject of sealed mail is
  decrypted by the page with its own keys; nothing new is told to the server.
- **Tray**: show/hide, check for or install an update, quit. Closing the
  window hides it to the tray (notifications keep working); on Windows the
  hidden WebView2 is asked to use little memory. After 15 minutes in the
  tray Rust emits `uplance:lock` and the page forgets the mailbox keys
  (`forgetKeys(false)`, the session stays), as a closed browser tab would;
  when the window is shown again the unlock dialog asks for the password.
- **Downloads**: WebView2's SmartScreen check stays on (wry's default
  browser arguments turn it off; the app passes its own without that).
- **mailto:** the app registers as a mailto: handler (deep-link plugin; on
  Windows the installer also declares the capability so the app appears
  under Settings, Default apps, where the user picks it). A mailto: link
  opens compose (`/mail/inbox?compose=1&to=...&subject=...`). A second start
  of the app hands its link to the running one (single-instance plugin).
  mailto: links inside the app open compose in the app too.

## External links

The window only ever shows the app origin. Any other navigation, and any
`window.open` or `target="_blank"` link to another origin, is cancelled and
the URL is opened in the system browser (`on_navigation`, `on_new_window`,
tauri-plugin-opener, called from Rust; the page cannot call the opener).
This covers payments (`https://pay.uplance.email`), the legal pages and help
when they link out, and any link in a message.

## Updater

tauri-plugin-updater reads
`https://github.com/uplance-email/uplance-mail-desktop/releases/latest/download/latest.json`
at start (after 20 s) and every hour. Updates are signed with a
minisign key; the public key is in `src-tauri/tauri.conf.json`, the private
key and its password are kept outside the repository (on the maintainer's
machine, and as the CI secrets `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Until the first release the URL
answers 404; every failure is ignored quietly. A found update is downloaded in
the background at once and installed by itself when the window has been
closed to the tray (or minimized) for two minutes; drafts autosave long
before that. Until then the tray offers "restart and update now" and one
notification says it is ready. On Windows the NSIS installer runs in passive
mode and starts the new version; elsewhere the app restarts. An update
installed from the tray brings the app back in the tray (a marker file in
the app data directory), so it never pops the window up.

## Security

- Capabilities (`src-tauri/capabilities/main.json`): the page may only
  listen to events and call `sse_open`, `sse_close` and `notify`. No shell,
  no file system, no opener, no other plugin command. The app manifest in
  `build.rs` declares just these three commands.
- `withGlobalTauri` is off; the page talks to the IPC object directly
  (`web/src/desktop/bridge.ts`).
- Devtools are not compiled into release builds.
- The CSP above applies to every page; the API answers keep the server's own
  sandboxing CSP.
- HTTPS only to one host; no redirects are followed.

## What differs from the web app

| | Web app | Desktop app |
|---|---|---|
| Sign-up | in the app (Turnstile) | opens https://uplance.email/signup in the browser; Turnstile is bound to the real domain |
| Passkeys | yes | no: passkeys are bound to the web origins (uplance.email, mail.uplance.cloud); the app's origin is different. The button is hidden; sign in with password and TOTP |
| Two-factor (TOTP) | yes | yes |
| Session cookie | browser cookie | Rust jar in the OS credential store |
| Server events | EventSource | Rust stream bridged by Tauri events |
| Notifications | Web Push (service worker) | native, while the app runs (also hidden in the tray) |
| Service worker | only with push | never |
| Seasonal effects | 3D (three.js) or 2D | 2D canvas only, three.js is never loaded |
| Homepage `/` | marketing page | goes straight to the mailbox or sign-in |
| Contacts/calendar wasm | loaded when those pages open | same |
| Windows/tabs | many | one window; in-app links that ask for a new tab open in it |

The web-side switches are all behind `import.meta.env.VITE_DESKTOP === "1"`,
so the web app built without the flag is unchanged.

## Building

The web source is a snapshot of the main repository's `web/` directory
(`node scripts/sync-web.mjs <path-to-main-repo>/web`). Only committed files
are copied: the sync stops on uncommitted or untracked files in the copied
paths, and `web/SNAPSHOT` records the tag, the commit and the git trees it
came from. The contacts and
calendar WebAssembly (`davcore.wasm`) is built from the Go source in `wasm/`
(`node scripts/build-wasm.mjs`, Go as in `wasm/go.mod`); the sync copies
that source too. A built copy is committed so the app also builds without
Go; the release workflow always rebuilds it from source.

Requirements on every OS: Node 22.12 or newer, Rust (stable), and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci                      # the Tauri CLI
node scripts/build.mjs      # web app with VITE_DESKTOP=1, then `tauri build`
```

- **Windows**: Visual Studio 2022 Build Tools (C++), WebView2 (preinstalled
  on Windows 10/11). Output: `src-tauri/target/release/bundle/nsis/*.exe`.
- **macOS**: Xcode command line tools. Output: `.app` and `.dmg` in
  `src-tauri/target/release/bundle/`. Not notarized: the first start needs
  right-click, Open.
- **Linux** (Debian/Ubuntu): `libwebkit2gtk-4.1-dev libappindicator3-dev
  librsvg2-dev patchelf libdbus-1-dev`. Output: `.deb` and `.AppImage`.

`build.mjs` signs the updater artifacts only when it has the key
(`TAURI_SIGNING_PRIVATE_KEY`, or the file `~/.uplance/desktop-updater.key`)
and its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; the password is
never read from a file. Without them it builds without updater artifacts.
For development: `node scripts/build-web.mjs`, then
`node node_modules/@tauri-apps/cli/tauri.js dev` (debug build with devtools;
it serves the same embedded `web/dist`).

Releases are built by `.github/workflows/release.yml` on a `v*` tag.
