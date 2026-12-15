// Vendor the Taskflow fork into pi-agile as npm tarballs.
//
// Why this exists (pi-agile-1e6): extensions/pi-agile/taskflow-launch.ts imports "pi-taskflow/host"
// and needs the fork's `launch()`. Pi loads packages with separate module roots, so that import
// resolves from pi-agile's OWN node_modules — never from the Pi settings source. Declaring
// "pi-taskflow": "^1.0.0" therefore installs whatever the registry has (1.0.0, published
// 2026-10-10, no launch()), and agile_run fails right after a release with
// "Installed pi-taskflow does not expose launch()".
//
// The fix is the documented one for a pi package that ships resources (docs/packages.md):
// put it in `dependencies` AND `bundledDependencies`, so the release tarball carries the code.
// A `file:` symlink to the fork does NOT work: npm then packs the whole external tree as `../`
// paths (measured: 1029 stray files). Tarballs do: npm installs real directories and the bundle
// contains only the package's own files.
//
// Usage:
//   node scripts/vendor-taskflow.mjs            # pack into vendor/
//   node scripts/vendor-taskflow.mjs --check    # verify vendor/ matches a fresh build (no writes)
//
// The fork location: PI_TASKFLOW_FORK, else ../taskflow next to this repo, else
// D:/Documents/Repositories/taskflow.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { dropVendoredFromInstall } from "./release-lib.mjs";

/** Recursively sort object keys so semantically equal JSON compares equal byte for byte. */
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonicalJson(value[k])]));
  }
  return value;
}

/**
 * Digest of one archive entry.
 *
 * `package.json` is digested as KEY-SORTED JSON: pnpm rewrites `workspace:*` dependencies
 * asynchronously and the resulting key order varies between packs (the fork's own
 * scripts/pack-release-packages.mjs exists for exactly this reason). Byte comparison would report a
 * stale vendor bundle for an unchanged build. Every other file is compared byte for byte.
 */
function contentDigest(name, body) {
  if (name.endsWith("package.json")) {
    try { return "json:" + JSON.stringify(canonicalJson(JSON.parse(body.toString("utf8")))); }
    catch { /* not JSON: fall through to bytes */ }
  }
  return "sha256:" + createHash("sha256").update(body).digest("hex");
}

/**
 * Map entry name -> contentDigest, read in-process (no `tar`: GNU tar reads "D:\..." as a remote
 * host and fails with "Cannot connect to D:").
 */
function tarContents(buffer) {
  const data = zlib.gunzipSync(buffer);
  const files = new Map();
  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break; // end-of-archive marker
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const sizeField = header.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim();
    const size = parseInt(sizeField, 8) || 0;
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
    const typeflag = String.fromCharCode(header[156] || 48);
    const full = prefix ? `${prefix}/${name}` : name;
    const body = data.subarray(offset + 512, offset + 512 + size);
    if (typeflag === "0" || typeflag === "\0") files.set(full, contentDigest(full, body));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Names of regular files inside a .tgz (kept for callers that only need the list). */
function tarEntries(buffer) {
  return [...tarContents(buffer).keys()];
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const PACKAGES = ["taskflow-core", "taskflow-mcp-core", "pi-taskflow"];

function findFork() {
  const candidates = [
    process.env.PI_TASKFLOW_FORK,
    path.resolve(repo, "..", "taskflow"),
    "D:/Documents/Repositories/taskflow",
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(path.join(c, "packages", "pi-taskflow", "package.json"))) return c;
  return null;
}

const fork = findFork();
if (!fork) {
  console.error("vendor-taskflow: cannot find the Taskflow fork. Set PI_TASKFLOW_FORK to the fork root");
  console.error("  (the directory that contains packages/pi-taskflow).");
  process.exit(2);
}

// dist/ is gitignored in the fork: vendoring a stale or missing build is worse than failing here.
for (const p of PACKAGES) {
  const dist = path.join(fork, "packages", p, "dist");
  if (!fs.existsSync(dist) || !fs.readdirSync(dist).length) {
    console.error(`vendor-taskflow: ${p}/dist is missing or empty. Build the fork first:`);
    console.error(`  cd ${fork} && corepack pnpm --filter ${PACKAGES.join(" --filter ")} run build`);
    process.exit(2);
  }
}

// A stale dist passes every content comparison: `--check` compares committed tarballs against a
// fresh PACK OF THE CURRENT dist, so forgetting to rebuild would go unnoticed. taskflow-core's build
// stamp records the commit it was built from, so the gate asks what the range between the stamp and
// HEAD changed in the fork's tracked content: only paths that can alter a packed dist file force a
// rebuild. Bookkeeping (br's state under .beads/) moves HEAD without changing one packed byte, so a
// bookkeeping-only range passes and the digest comparison below stays the authority on staleness.
function isBookkeeping(p) {
  // Denylist, root-anchored: only paths that provably cannot appear in a tarball packed from any
  // vendored package. Everything else is a build input — including fork-root configuration and the
  // root README.md, which the fork build copies into every package (copy-readme.mjs). Widening this
  // set requires evidence the path lies outside every package's packed file list.
  return p === ".beads" || p.startsWith(".beads/");
}
const stampFile = path.join(fork, "packages", "taskflow-core", "dist", "build-info.json");
const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: fork, encoding: "utf8", timeout: 60_000 });
if (head.status === 0) {
  const headCommit = (head.stdout || "").trim();
  let stamped = "";
  try { stamped = JSON.parse(fs.readFileSync(stampFile, "utf8")).gitCommit ?? ""; } catch { /* reported below */ }
  if (!stamped) {
    console.error(`vendor-taskflow: ${stampFile} is missing or has no gitCommit; rebuild the fork.`);
    process.exit(2);
  }
  if (stamped !== headCommit) {
    // Net content diff between the two trees, not a commit list: an edit reverted inside the range
    // nets to no difference. --no-renames keeps both sides of a rename in the path list.
    const range = spawnSync("git", ["diff", "--name-only", "--no-renames", stamped, headCommit], { cwd: fork, encoding: "utf8", timeout: 60_000 });
    const changed = range.status === 0 ? (range.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean) : null;
    if (!changed || changed.some((p) => !isBookkeeping(p))) {
      const drift = (changed ?? []).filter((p) => !isBookkeeping(p));
      console.error(`vendor-taskflow: dist was built from ${stamped.slice(0, 7)} but the fork HEAD is ${headCommit.slice(0, 7)}`);
      if (changed) {
        console.error(`  ${drift.length} path(s) changed since that commit can alter the packed content:`);
        for (const p of drift.slice(0, 5)) console.error(`    ${p}`);
      } else {
        console.error("  the stamp does not resolve in this repository, so the range cannot be ranked — an unrankable range is never treated as no code change");
      }
      console.error("  rebuild before vendoring:");
      console.error(`  cd ${fork} && corepack pnpm --filter ${PACKAGES.join(" --filter ")} run build`);
      process.exit(1);
    }
    // Bookkeeping-only range: HEAD moved, but nothing the build consumes changed. Continue to packing.
  }
}

const outDir = check
  ? fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP ?? "/tmp"), "vendor-check-"))
  : (process.env.PI_AGILE_VENDOR_DIR ? path.resolve(process.env.PI_AGILE_VENDOR_DIR) : path.join(repo, "vendor"));
fs.mkdirSync(outDir, { recursive: true });

const problems = [];

for (const p of PACKAGES) {
  // corepack, not bare pnpm: pnpm is not on PATH on this machine.
  // Packing is repeated on failure because pnpm's store is shared: when the release gate runs the
  // test suite in parallel with other subprocess-heavy tests, a pack can lose that race and fail
  // for reasons that have nothing to do with the sources. A persistent failure still fails loudly.
  // Measured 2026-12-01: with the parallel suite and a campaign running, three attempts were not
  // enough — the store contention outlived 2s+4s of backoff. Six attempts with growing pauses cost
  // a green run nothing and let a busy machine finish.
  const attempts = 6;
  let lastError = "";
  let ok = false;
  for (let attempt = 1; attempt <= attempts && !ok; attempt += 1) {
    const r = spawnSync("corepack", ["pnpm", "pack", "--pack-destination", outDir], {
      cwd: path.join(fork, "packages", p), encoding: "utf8", timeout: 300_000, shell: process.platform === "win32",
    });
    ok = r.status === 0;
    if (!ok) {
      lastError = (r.stderr || r.stdout || "").trim().split("\n").slice(-4).join("\n");
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 3_000 * attempt));
    }
  }
  if (!ok) {
    console.error(`vendor-taskflow: pack ${p} failed after ${attempts} attempts:\n${lastError}`);
    process.exit(1);
  }
}

console.log(`vendor-taskflow: packed from ${fork}`);
const staged = {};
for (const p of PACKAGES) {
  const file = path.join(outDir, `${p}-1.0.0.tgz`);
  if (!fs.existsSync(file)) {
    problems.push(`expected tarball missing: ${path.basename(file)}`);
    continue;
  }
  staged[p] = { file, contents: tarContents(fs.readFileSync(file)), size: fs.statSync(file).size };
  console.log(`  ${path.basename(file).padEnd(30)} ${(staged[p].size / 1024 / 1024).toFixed(2)} MB  ${staged[p].contents.size} files`);
}

if (check) {
  // Compare CONTENT with what is committed: any difference means vendor/ is stale. The committed
  // copy is <repo>/vendor (or PI_AGILE_VENDOR_DIR); the fresh build stays in a temp dir, so a check
  // never writes the repo.
  const committedDir = process.env.PI_AGILE_VENDOR_DIR ? path.resolve(process.env.PI_AGILE_VENDOR_DIR) : path.join(repo, "vendor");
  for (const p of PACKAGES) {
    const committed = path.join(committedDir, `${p}-1.0.0.tgz`);
    if (!staged[p]) continue;
    if (!fs.existsSync(committed)) { problems.push(`${path.basename(committed)} is not committed yet`); continue; }
    let have;
    try { have = tarContents(fs.readFileSync(committed)); }
    catch (error) { problems.push(`${path.basename(committed)} cannot be read (${error.message})`); continue; }
    const fresh = staged[p].contents;
    const missing = [...fresh.keys()].filter((f) => !have.has(f));
    const extra = [...have.keys()].filter((f) => !fresh.has(f));
    const differing = [...fresh.keys()].filter((f) => have.has(f) && have.get(f) !== fresh.get(f));
    if (missing.length || extra.length || differing.length) {
      problems.push(`${path.basename(committed)} is stale: ${missing.length} file(s) new, ${extra.length} removed, ${differing.length} changed`
        + (differing.length ? ` (e.g. ${differing.slice(0, 3).join(", ")})` : ""));
    }
  }
  const lockPath = path.join(repo, "package-lock.json");
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const lockIntegrity = lock.packages?.["node_modules/taskflow-core"]?.integrity ?? "<missing>";
    const tarballPath = path.join(committedDir, "taskflow-core-1.0.0.tgz");
    const tarballIntegrity = `sha512-${createHash("sha512").update(fs.readFileSync(tarballPath)).digest("base64")}`;
    if (lockIntegrity !== tarballIntegrity) {
      problems.push(`package-lock.json taskflow-core integrity mismatch: lock=${lockIntegrity}; tarball=${tarballIntegrity}`);
    }
  } catch (error) {
    problems.push(`cannot verify package-lock.json against taskflow-core tarball (${error.message})`);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  if (problems.length) {
    console.error("\nvendor-check FAILED:");
    for (const x of problems) console.error("  - " + x);
    console.error("\nRe-run: node scripts/vendor-taskflow.mjs");
    process.exit(1);
  }
  console.log("\nvendor-check OK: committed tarballs match a fresh build of the fork");
  process.exit(0);
}

// The dependency is pointless unless the tarball really carries the fork's launch() and its skill.
for (const [p, info] of Object.entries(staged)) {
  let files;
  try { files = tarEntries(fs.readFileSync(info.file)); }
  catch (error) { problems.push(`${p}: cannot read tarball (${error.message})`); continue; }
  if (p === "pi-taskflow") {
    if (!files.some((f) => f.endsWith("package/dist/host.js"))) problems.push("pi-taskflow tarball has no dist/host.js");
    if (!files.some((f) => /package\/skills\//.test(f))) problems.push("pi-taskflow tarball has no skills/ (the crew skill ships with it)");
  }
  console.log(`  ${p}: ${files.length} files`);
}

if (problems.length) {
  console.error("\nvendor-taskflow FAILED:");
  for (const x of problems) console.error("  - " + x);
  process.exit(1);
}
console.log("\nvendor-taskflow OK: vendor/ is ready; package.json depends on it and bundles pi-taskflow.");

// A tarball keeps version 1.0.0 while its content changes, and npm resolves a file: dependency
// from the lock's integrity: without this the next `npm install` says "up to date" and keeps the
// OLD engine, in the dev tree and in the live install alike.
// Never in a scratch run: tests point PI_AGILE_VENDOR_DIR at a temp dir and would otherwise strip
// the dev tree's dependencies (measured — the vendored packages vanished from node_modules for
// exactly this reason).
const dropped = process.env.PI_AGILE_VENDOR_DIR ? [] : dropVendoredFromInstall(repo);
if (dropped.length) console.log(`refreshed: dropped ${dropped.join(", ")} so npm re-resolves the new tarballs`);

console.log("\nnext: npm install   (it rewrites package-lock.json — commit it; then node --test tests/pi-rpc-campaign-launch.test.mjs)");
