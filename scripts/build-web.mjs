// Builds the web snapshot in ./web for the desktop app: VITE_DESKTOP=1,
// output in web/dist (src-tauri/tauri.conf.json embeds it). The davcore
// WebAssembly is prebuilt (scripts/sync-web.mjs), so no Go is needed.
//
//   node scripts/build-web.mjs
//
// Runs npm and the tools through node directly (no .cmd shims needed).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "web");
const node = process.execPath;
const env = { ...process.env, VITE_DESKTOP: "1" };
const run = (args) => execFileSync(node, args, { cwd: web, env, stdio: "inherit" });

if (!existsSync(join(web, "package.json"))) {
  console.error("build-web: web/ is empty; run `node scripts/sync-web.mjs` first");
  process.exit(1);
}
if (!existsSync(join(web, "node_modules"))) {
  const npm = process.env.npm_execpath && process.env.npm_execpath.endsWith(".js")
    ? process.env.npm_execpath
    : join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
  run([npm, "ci", "--no-audit", "--no-fund"]);
}
run([join(web, "node_modules", "typescript", "bin", "tsc"), "-b"]);
run([join(web, "node_modules", "vite", "bin", "vite.js"), "build"]);
console.log("build-web: web/dist ready (VITE_DESKTOP=1)");
