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
  // npm's own script: next to node.exe on Windows, under lib/ on macOS and Linux.
  const candidates = [
    process.env.npm_execpath,
    join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js"),
    join(dirname(node), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].filter(p => p && p.endsWith(".js") && existsSync(p));
  if (candidates.length === 0) {
    console.error("build-web: npm-cli.js not found next to node; install npm or run `npm ci` in web/ yourself");
    process.exit(1);
  }
  // --ignore-scripts: no install scripts of dependencies (the release job
  // later holds the signing key); the build tools' native parts come as
  // prebuilt optionalDependencies and need none.
  run([candidates[0], "ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
}
run([join(web, "node_modules", "typescript", "bin", "tsc"), "-b"]);
run([join(web, "node_modules", "vite", "bin", "vite.js"), "build"]);
console.log("build-web: web/dist ready (VITE_DESKTOP=1)");
