// Builds the web snapshot and the desktop app with its installer.
//
//   node scripts/build.mjs [extra `tauri build` arguments]
//
// Windows: an NSIS installer in src-tauri/target/release/bundle/nsis.
// The updater signature (.sig next to the installer) needs the private key:
// TAURI_SIGNING_PRIVATE_KEY (a path or the key) and
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD, or the files
// ~/.uplance/desktop-updater.key and ~/.uplance/desktop-updater.pass.
// Without a key the app is built without updater artifacts.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
const extra = process.argv.slice(2);

execFileSync(process.execPath, [join(root, "scripts", "build-web.mjs")], { stdio: "inherit" });

const keyFile = join(homedir(), ".uplance", "desktop-updater.key");
const passFile = join(homedir(), ".uplance", "desktop-updater.pass");
if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(keyFile)) {
  env.TAURI_SIGNING_PRIVATE_KEY = keyFile;
  if (existsSync(passFile)) env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = readFileSync(passFile, "utf8").trim();
}
const args = ["build"];
if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  console.warn("build: no updater signing key; building without updater artifacts");
  args.push("--config", JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
}
if (process.platform === "win32" && !extra.includes("--bundles") && !extra.includes("-b")) args.push("--bundles", "nsis");
args.push(...extra);

const cargoBin = join(homedir(), ".cargo", "bin");
env.PATH = `${cargoBin}${process.platform === "win32" ? ";" : ":"}${env.PATH ?? ""}`;
// The CLI from npm (npm ci in the repository root) through node, else `cargo tauri`.
const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
if (existsSync(cli)) execFileSync(process.execPath, [cli, ...args], { cwd: root, env, stdio: "inherit" });
else execFileSync("cargo", ["tauri", ...args], { cwd: join(root, "src-tauri"), env, stdio: "inherit" });
