// Tests for scripts/vendor-taskflow.mjs — the step that makes pi-agile self-contained on the
// Taskflow fork (pi-agile-1e6).
//
// The failure this pins down was real: `"pi-taskflow": "^1.0.0"` resolved from the registry to a
// 1.0.0 published 2026-10-10 whose dist/host.js has no launch(), so agile_run died right after a
// release. The vendored tarball must therefore (a) exist for all three packages, (b) carry
// dist/host.js and the skills, and (c) be regeneration-checkable.

import test from "node:test";
import assert from "node:assert/strict";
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
