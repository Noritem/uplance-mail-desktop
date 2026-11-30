// Copies a snapshot of the Uplance Mail web app and the Go source of its
// WebAssembly module from the main repository into this one.
//
//   node scripts/sync-web.mjs [path/to/main-repo/web] [--no-wasm-build]
//
// - web/  <- <main>/web, without node_modules, build output, .env files,
//            test output and generated files.
// - wasm/ <- <main>/internal/dav/davcore and <main>/cmd/davcore-wasm (tests
//            and testdata included); wasm/go.mod gets the Go version and the
//            dependency versions of <main>/go.mod, then `go mod tidy`.
//
// Then scripts/build-wasm.mjs builds davcore.wasm from wasm/ into web/ (needs
// Go). With --no-wasm-build, or without Go, the main repository's last build
// is copied instead (web/public/assets/davcore-*.wasm, web/src/wasm/*.gen.*).
//
// Only committed work is copied: the sync stops when the copied paths of the
// main repository have uncommitted changes or untracked files, and it copies
// tracked files only (nothing git ignores, like a stray .npmrc). Where the
// snapshot comes from is written to web/SNAPSHOT: the tag (when HEAD has
// one), the commit and the git tree of each copied directory.

import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const src = args.find(a => !a.startsWith("--")) ?? process.env.UPLANCE_WEB_SRC ?? join(root, "..", "mail", "web");
const main = join(src, "..");
const dst = join(root, "web");
const wasmDir = join(root, "wasm");
const buildWasm = !args.includes("--no-wasm-build");

try {
  await stat(join(src, "package.json"));
  await stat(join(main, "go.mod"));
} catch {
  console.error(`sync-web: no web app or go.mod at ${src} (pass the main repository's web directory)`);
  process.exit(1);
}

// ── provenance: a clean, committed state of the main repository ─────────

const gitIn = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
let top;
try {
  top = gitIn(main, "rev-parse", "--show-toplevel");
} catch {
  console.error(`sync-web: ${main} is not a git repository; only a committed state is synced`);
  process.exit(1);
}
const git = (...a) => gitIn(top, ...a);
const inTop = p => relative(top, p).split(sep).join("/");
const webRel = inTop(src);
const PATHS = [webRel, inTop(join(main, "internal", "dav", "davcore")), inTop(join(main, "cmd", "davcore-wasm")), inTop(join(main, "go.mod"))];
const dirty = git("status", "--porcelain", "--untracked-files=all", "--", ...PATHS);
if (dirty) {
  console.error(`sync-web: uncommitted or untracked files in the main repository:\n${dirty}\ncommit or stash them first`);
  process.exit(1);
}
/** Tracked files under web/ (paths relative to web/): the only ones copied. */
const tracked = new Set(
  git("ls-files", "-z", "--", webRel).split("\0").filter(Boolean).map(f => relative(webRel, f).split(sep).join("/")),
);
const commit = git("rev-parse", "HEAD");
const tag = git("tag", "--points-at", "HEAD", "--sort=-version:refname").split("\n").filter(Boolean)[0] ?? "";
const snapshot = [
  `tag ${tag || "-"}`,
  `commit ${commit}`,
  ...PATHS.slice(0, 3).map(p => `tree ${git("rev-parse", `HEAD:${p}`)} ${p}`),
  "",
].join("\n");

// ── web/ ─────────────────────────────────────────────────────────────────

/** Never copied: dependencies, builds, secrets, test output, generated files. */
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", "test-results", "playwright-report", ".vite", ".tmp", ".cache"]);
const GENERATED = new Set(["src/wasm/wasm_exec.gen.js", "src/wasm/davcore.gen.ts", "public/assets"]);

function skip(path) {
  const rel = relative(src, path).split(sep).join("/");
  if (!rel) return false;
  const name = rel.split("/").pop();
  if (rel.split("/").some(p => SKIP_DIRS.has(p))) return true;
  if (name.startsWith(".env")) return true;
  if (/\.(log|tsbuildinfo)$/.test(name)) return true;
  return GENERATED.has(rel);
}

// A clean copy; installed dependencies stay (they are not part of the snapshot).
await mkdir(dst, { recursive: true });
for (const name of await readdir(dst)) {
  if (name !== "node_modules") await rm(join(dst, name), { recursive: true, force: true });
}
const copied = async p => {
  if (skip(p)) return false;
  const rel = relative(src, p).split(sep).join("/");
  return !rel || tracked.has(rel) || (await stat(p)).isDirectory();
};
await cp(src, dst, { recursive: true, filter: copied });
await writeFile(join(dst, "SNAPSHOT"), snapshot);
console.log(`sync-web: ${src} -> web/ (${tag || "untagged"} ${commit.slice(0, 12)})`);

// ── wasm/ (Go source) ────────────────────────────────────────────────────

for (const pkg of ["internal/dav/davcore", "cmd/davcore-wasm"]) {
  const to = join(wasmDir, ...pkg.split("/"));
  await rm(to, { recursive: true, force: true });
  await cp(join(main, ...pkg.split("/")), to, { recursive: true });
}
const esc = s => s.replace(/[./]/g, "\\$&");
const mainMod = await readFile(join(main, "go.mod"), "utf8");
let mod = await readFile(join(wasmDir, "go.mod"), "utf8");
const goVersion = mainMod.match(/^go (\S+)$/m)?.[1];
if (goVersion) mod = mod.replace(/^go \S+$/m, `go ${goVersion}`);
for (const dep of ["github.com/emersion/go-ical", "github.com/emersion/go-vcard", "github.com/teambition/rrule-go"]) {
  const v = mainMod.match(new RegExp(`^\\s*${esc(dep)} (\\S+)`, "m"))?.[1];
  if (v) mod = mod.replace(new RegExp(`(${esc(dep)}) \\S+`), `$1 ${v}`);
}
await writeFile(join(wasmDir, "go.mod"), mod);
console.log(`sync-web: Go source -> wasm/ (go ${goVersion})`);

let haveGo = true;
try { execFileSync("go", ["version"], { stdio: "ignore" }); } catch { haveGo = false; }
if (haveGo) execFileSync("go", ["mod", "tidy"], { cwd: wasmDir, stdio: "inherit" });

// ── davcore.wasm ─────────────────────────────────────────────────────────

if (buildWasm && haveGo) {
  execFileSync(process.execPath, [join(root, "scripts", "build-wasm.mjs")], { stdio: "inherit" });
} else {
  const assets = join(src, "public", "assets");
  const wasm = (await readdir(assets).catch(() => [])).filter(n => /^davcore-[0-9a-f]+\.wasm$/.test(n));
  if (wasm.length !== 1) {
    console.error(`sync-web: expected one davcore-*.wasm in ${assets}, found ${wasm.length}; run node scripts/build-wasm.mjs`);
    process.exit(1);
  }
  await mkdir(join(dst, "public", "assets"), { recursive: true });
  await cp(join(assets, wasm[0]), join(dst, "public", "assets", wasm[0]));
  for (const f of ["davcore.gen.ts", "wasm_exec.gen.js"]) await cp(join(src, "src", "wasm", f), join(dst, "src", "wasm", f));
  console.log(`sync-web: copied the main repository's ${wasm[0]}`);
}
