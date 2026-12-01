# Uplance Mail Desktop

The desktop app for [Uplance Mail](https://uplance.email), the
end-to-end encrypted mail service. It is the Uplance Mail web app in the
system webview, made with [Tauri v2](https://v2.tauri.app): small, low on
memory, and free.

- Windows (NSIS installer), macOS and Linux builds
- Your session stays in the operating system's credential store, never in
  the webview
- New-mail notifications, tray icon, mailto: links open compose
- Signed automatic updates (downloaded in the background, installed while the app sits in the tray)

Sign-up and payments open in your browser. Passkeys are bound to the
web addresses (uplance.email) and do not work in the app; sign in with your password
and, if you use it, your authenticator code (TOTP).

How it works: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Download

Installers for Windows, macOS and Linux:
https://github.com/uplance-email/uplance-mail-desktop/releases/latest

Windows builds are code-signed through the [SignPath Foundation](https://signpath.org)
(free code signing by [SignPath.io](https://about.signpath.io)); see the
[code signing policy](#code-signing-policy). Until that is in place the
installers are unsigned, and SmartScreen may warn: choose "More info", then
"Run anyway". On macOS, open the app the first time with right-click → Open.

## Build

Requirements: Node 22.12+, Rust stable, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
npm ci
node scripts/build.mjs
```

The Windows installer is written to
`src-tauri/target/release/bundle/nsis/`. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#building) for macOS and Linux.

## Where the parts come from

| Path | What | Origin | License |
|---|---|---|---|
| `src-tauri/`, `scripts/`, `docs/` | the desktop shell (Rust, Tauri v2) | this repository | GPL-3.0 |
| `web/` | the complete Uplance Mail web client (React, Vite, TypeScript), admin UI included, built here with `VITE_DESKTOP=1` | snapshot of the Uplance Mail main repository | GPL-3.0 |
| `wasm/` | Go source of `davcore.wasm` (vCard/iCalendar for sealed contacts and calendars): `internal/dav/davcore` and `cmd/davcore-wasm` | snapshot of the Uplance Mail main repository | GPL-3.0 |
| `web/public/assets/davcore-*.wasm`, `web/src/wasm/davcore.gen.ts` | `davcore.wasm` built from `wasm/` (`node scripts/build-wasm.mjs`) | generated | GPL-3.0 |
| `web/src/wasm/wasm_exec.gen.js` | Go's `wasm_exec.js` | the Go distribution | BSD-3-Clause (The Go Authors) |
| Go dependencies of `wasm/` | github.com/teambition/rrule-go, github.com/emersion/go-ical, github.com/emersion/go-vcard | `wasm/go.mod` | MIT |
| npm and Rust dependencies | see `web/package-lock.json` and `src-tauri/Cargo.lock`; the app lists the web bundle's third-party licences on its `/licenses` page | package registries | their own licenses |

Maintainers refresh `web/` and `wasm/` from the main repository with:

```sh
node scripts/sync-web.mjs ../mail/web
```

It copies both (committed files only; it stops on uncommitted or untracked
files there) and rebuilds `davcore.wasm` from `wasm/` (needs Go, the
version in `wasm/go.mod`). `web/SNAPSHOT` names the tag, commit and git
trees the snapshot came from. The built wasm is committed so the app also
builds without Go; the release workflow always rebuilds it from source. To
rebuild it yourself: `cd wasm && go test ./... && cd .. && node scripts/build-wasm.mjs`.

## Code signing policy

Free code signing for Windows is provided by [SignPath.io](https://about.signpath.io),
certificate by [SignPath Foundation](https://signpath.org) (being set up; see
[docs/SIGNING.md](docs/SIGNING.md)).

- Committers and reviewers: [Noritem](https://github.com/Noritem)
- Approvers: [Noritem](https://github.com/Noritem)

Only builds made by this repository's release workflow from a version tag are
signed, and every signing request is approved by hand.

**Privacy:** this program does not transfer any information to other networked
systems unless requested by the user or the person installing or operating it.
It talks to the Uplance Mail service you sign in to (uplance.email) and checks
GitHub for signed updates of the app itself. The service's privacy policy:
https://uplance.email/privacy

## License

Copyright (C) Uplance Mail contributors.

This program is free software: you can redistribute it and/or modify it
under the terms of the GNU General Public License as published by the Free
Software Foundation, version 3. It is distributed in the hope that it will
be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE)
for the full text. Parts from third parties keep their own licenses (see the
table above).
