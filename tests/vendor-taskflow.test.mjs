// Tests for scripts/vendor-taskflow.mjs — the step that makes pi-agile self-contained on the
// Taskflow fork (pi-agile-1e6).
//
// The failure this pins down was real: `"pi-taskflow": "^1.0.0"` resolved from the registry to a
// 1.0.0 published 2026-10-10 whose dist/host.js has no launch(), so agile_run died right after a
// release. The vendored tarball must therefore (a) exist for all three packages, (b) carry
// dist/host.js and the skills, and (c) be regeneration-checkable.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(repoRoot, "scripts", "vendor-taskflow.mjs");
const vendor = path.join(repoRoot, "vendor");
const PKGS = ["taskflow-core", "taskflow-mcp-core", "pi-taskflow"];

/** Regular files inside a .tgz, parsed in-process (GNU tar misreads "D:\..." as a remote host). */
function entries(file) {
  const data = zlib.gunzipSync(fs.readFileSync(file));
  const names = [];
  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim(), 8) || 0;
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
    const type = String.fromCharCode(header[156] || 48);
    if (type === "0" || type === "\0") names.push(prefix ? `${prefix}/${name}` : name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

test("package-lock taskflow-core integrity matches the vendored tarball sha512", () => {
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
  const expected = `sha512-${createHash("sha512").update(fs.readFileSync(path.join(vendor, "taskflow-core-1.0.0.tgz"))).digest("base64")}`;
  assert.equal(lock.packages?.["node_modules/taskflow-core"]?.integrity, expected,
    "package-lock.json taskflow-core integrity must be recomputed from its vendored tarball");
});

test("all three fork packages are vendored as tarballs", () => {
  for (const p of PKGS) {
    const file = path.join(vendor, `${p}-1.0.0.tgz`);
    assert.ok(fs.existsSync(file), `${p} must be vendored: run node scripts/vendor-taskflow.mjs`);
    const files = entries(file);
    assert.ok(files.length > 0, `${p} tarball must not be empty`);
    assert.ok(files.some((f) => f.startsWith("package/dist/")), `${p} must ship dist/`);
  }
});

test("the vendored pi-taskflow carries the fork's host (launch()), its skills, and reads version 1.0.0", () => {
  const files = entries(path.join(vendor, "pi-taskflow-1.0.0.tgz"));
  assert.ok(files.includes("package/dist/host.js"), "dist/host.js must be present");
  assert.ok(files.some((f) => f.startsWith("package/dist/runner.js")), "dist/runner.js is needed for detached runs");
  assert.ok(files.some((f) => f.startsWith("package/skills/")), "the taskflow skill ships inside the package");
});

test("package.json consumes vendor/ and bundles pi-taskflow (the documented shape for a pi package)", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  for (const p of PKGS) {
    assert.match(pkg.dependencies?.[p] ?? "", new RegExp(`^file:vendor/${p}-1\\.0\\.0\\.tgz$`),
      `${p} must be a vendored file: dependency, not a registry range (registry 1.0.0 has no launch())`);
  }
  assert.ok((pkg.bundledDependencies ?? []).includes("pi-taskflow"),
    "pi-taskflow must be bundled, otherwise a release tarball omits the code Pi loads from its own module root");
  assert.ok(!pkg.peerDependencies?.["pi-taskflow"],
    "pi-taskflow is not a Pi host package: it belongs in dependencies + bundledDependencies (docs/packages.md)");
});

test("the installed pi-taskflow really exposes launch() (the failure mode was a host without it)", async () => {
  const hostDir = path.join(repoRoot, "node_modules", "pi-taskflow", "dist", "host.js");
  if (!fs.existsSync(hostDir)) return; // not installed in this checkout: nothing to prove, do not fail
  const { pathToFileURL } = await import("node:url");
  const mod = await import(pathToFileURL(hostDir).href);
  assert.equal(typeof mod.createTaskflowHost, "function", "createTaskflowHost must be exported");
  const host = mod.createTaskflowHost({}, { cwd: repoRoot });
  assert.equal(typeof host.launch, "function",
    "installed pi-taskflow has no launch(); a registry 1.0.0 got in — re-run npm run vendor && npm install");
});

test("a dist that was not rebuilt is refused before anything is packed", () => {
  // A stale dist would pass every content comparison, because --check compares committed tarballs
  // with a fresh pack of the CURRENT dist. The build stamp is what catches a forgotten rebuild, so
  // this guard runs before packing and needs no pnpm: a synthetic fork with a wrong stamp is enough.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "fork-stale-"));
  try {
    const git = (...a) => spawnSync("git", a, { cwd: scratch, encoding: "utf8" });
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "t@t"); git("config", "user.name", "t");
    for (const p of PKGS) {
      const dist = path.join(scratch, "packages", p, "dist");
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, "index.js"), "// built\n");
      fs.writeFileSync(path.join(scratch, "packages", p, "package.json"), JSON.stringify({ name: p, version: "1.0.0" }));
    }
    // stamp says a commit that is NOT the HEAD of this synthetic fork
    fs.writeFileSync(path.join(scratch, "packages", "taskflow-core", "dist", "build-info.json"),
      JSON.stringify({ gitCommit: "0000000000000000000000000000000000000000", buildTime: 1 }));
    fs.writeFileSync(path.join(scratch, "README.md"), "x\n");
    git("add", "."); git("commit", "--quiet", "-m", "fake fork");

    const r = spawnSync(process.execPath, [script], {
      encoding: "utf8", timeout: 120_000, env: { ...process.env, PI_TASKFLOW_FORK: scratch, PI_AGILE_VENDOR_DIR: path.join(scratch, "out") },
    });
    const text = r.stdout + r.stderr;
    assert.notEqual(r.status, 0, "a dist built from an older commit must be refused");
    assert.match(text, /dist was built from 0000000|not in the build/i, text.slice(0, 400));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("--check fails loudly when vendor/ is stale, and passes on the committed tarballs", () => {
  // A stale vendor/ is silent version skew: the committed tarball would ship old code. The check
  // never writes the repo — the fresh build goes to a temp dir, the comparison target is
  // PI_AGILE_VENDOR_DIR, so this test can corrupt a scratch copy without touching vendor/.
  const ok = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8", timeout: 600_000 });
  const output = ok.stdout + ok.stderr;
  assert.equal(ok.status, 0, `vendor --check must pass on the committed tarballs:\n${output}`);
  assert.match(output, /vendor-check OK/);

  // Prove the check can fail: point it at a scratch copy with one corrupted tarball.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-stale-"));
  try {
    for (const p of PKGS) fs.copyFileSync(path.join(vendor, `${p}-1.0.0.tgz`), path.join(scratch, `${p}-1.0.0.tgz`));
    fs.writeFileSync(path.join(scratch, "pi-taskflow-1.0.0.tgz"), "not a tarball");
    const stale = spawnSync(process.execPath, [script, "--check"], {
      encoding: "utf8", timeout: 600_000, env: { ...process.env, PI_AGILE_VENDOR_DIR: scratch },
    });
    const text = stale.stdout + stale.stderr;
    assert.notEqual(stale.status, 0, "a corrupted vendor/ must be reported as stale, not silently accepted");
    assert.match(text, /stale|is not committed|cannot be read/i);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("a scratch vendor run leaves the dev install alone", () => {
  // Measured 2026-12-01: writing tarballs into PI_AGILE_VENDOR_DIR also refreshed the DEV tree's
  // installed copies, so every run of this file's write-mode case deleted node_modules/pi-taskflow
  // (and taskflow-core, taskflow-mcp-core) plus their lock entries — the dev repo silently lost
  // its vendored dependency and every later `import "pi-taskflow/host"` failed.
  const lockPath = path.join(repoRoot, "package-lock.json");
  const lockBefore = fs.readFileSync(lockPath, "utf8");
  const installed = path.join(repoRoot, "node_modules", "pi-taskflow");
  const hadInstall = fs.existsSync(installed);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-scratch-"));
  try {
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8", timeout: 600_000, env: { ...process.env, PI_AGILE_VENDOR_DIR: scratch },
    });
    const text = run.stdout + run.stderr;
    assert.equal(run.status, 0, `write mode into a scratch dir must succeed:\n${text.slice(0, 600)}`);
    assert.doesNotMatch(text, /refreshed: dropped/, "a scratch run must not touch the dev install");
    assert.equal(fs.readFileSync(lockPath, "utf8"), lockBefore, "package-lock.json must be untouched");
    assert.equal(fs.existsSync(installed), hadInstall, "node_modules/pi-taskflow must survive a scratch run");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
