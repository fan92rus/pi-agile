// release-lib.mjs — shared engine for the release gate (pi-agile) and the Taskflow fork copy.
//
// One module, used by release.ps1 (pi-agile) and by D:/tmp/taskflow-upstream/scripts/release-sync.mjs
// (taskflow fork). Pure functions over the filesystem; every check returns a verdict object
// instead of throwing, so a release run reports ALL failures before exiting non-zero.
//
// Design rules learned the hard way (2026-12-01):
//  * compare CONTENT (sha256), never mtimes: a commit can change a file without moving its mtime,
//    and a fresh checkout gives every file a new mtime with unchanged content;
//  * return verdicts, do not throw: a red layer must not hide the other layers' results;
//  * tolerate path-separator and drive-letter case differences: MSYS, cmd and Node disagree on
//    "C:\Users" vs "/c/Users".

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const slash = (value) => value.split(path.sep).join("/");

/** Every regular file under dir, as posix-relative paths. Missing dir -> empty list. */
export function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(slash(path.relative(base, full)));
  }
  return out.sort();
}

/** Read JSON, returning { ok, value, error }. */
export function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Run a command; returns { code, stdout, stderr, timedOut }. Never throws. */
export function run(cmd, args, { cwd, env, timeout = 600_000 } = {}) {
  const result = spawnSync(cmd, args, {
    cwd, env: env ? { ...process.env, ...env } : process.env,
    encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, shell: false,
  });
  return {
    code: result.status ?? (result.error?.code === "ENOENT" ? 127 : 1),
    stdout: result.stdout ?? "", stderr: result.stderr ?? "",
    timedOut: result.error?.code === "ETIMEDOUT", notFound: result.error?.code === "ENOENT",
  };
}

/** Normalize text for comparison: unify newlines and drop a trailing newline. */
const norm = (text) => text.replace(/\r\n/g, "\n").replace(/\n+$/, "");

/**
 * Compare two directory trees by content. `filter` decides which relative paths take part in the
 * comparison ON BOTH SIDES: a target file outside the filter is not "extra" (it belongs to someone
 * else, e.g. the installer's own INSTALL.json next to managed assets). Newline-only differences
 * (CRLF vs LF) are reported separately as `eol`: a checkout with autocrlf is not a drift.
 */
export function compareTrees(sourceDir, targetDir, { filter = () => true } = {}) {
  const verdict = { ok: false, same: 0, missing: [], extra: [], different: [], eol: [], missingDir: [] };
  for (const [label, dir] of [["source", sourceDir], ["target", targetDir]]) {
    if (!fs.existsSync(dir)) verdict.missingDir.push(label);
  }
  if (verdict.missingDir.length) return verdict;
  const src = listFiles(sourceDir).filter(filter);
  const dst = new Set(listFiles(targetDir).filter(filter));
  for (const rel of src) {
    const a = path.join(sourceDir, rel);
    const b = path.join(targetDir, rel);
    if (!dst.has(rel)) { verdict.missing.push(rel); continue; }
    dst.delete(rel);
    const ta = fs.readFileSync(a, "utf8"), tb = fs.readFileSync(b, "utf8");
    if (ta === tb) { verdict.same++; continue; }
    if (norm(ta) === norm(tb)) { verdict.eol.push(rel); verdict.same++; continue; }
    verdict.different.push(rel);
  }
  verdict.extra = [...dst];
  verdict.ok = verdict.missing.length === 0 && verdict.different.length === 0 && verdict.extra.length === 0;
  return verdict;
}

/** Verdict -> list of human lines (empty when ok). */
export function describeTree(label, v, limit = 12) {
  if (v.missingDir.length) return [`${label}: directory missing (${v.missingDir.join(", ")})`];
  if (v.ok) return [`${label}: OK (${v.same} files${v.eol.length ? `, ${v.eol.length} EOL-only` : ""})`];
  const lines = [`${label}: DRIFT (same ${v.same}, missing ${v.missing.length}, extra ${v.extra.length}, different ${v.different.length})`];
  for (const rel of v.missing.slice(0, limit)) lines.push(`    missing in target: ${rel}`);
  for (const rel of v.extra.slice(0, limit)) lines.push(`    extra in target:   ${rel}`);
  for (const rel of v.different.slice(0, limit)) lines.push(`    differs:           ${rel}`);
  const rest = v.missing.length + v.extra.length + v.different.length - limit * 3;
  if (rest > 0) lines.push(`    ... and ${rest} more`);
  return lines;
}

/**
 * Mirror sourceDir -> targetDir (copy missing/different, delete extra). Returns the list of actions.
 * Refuses when source is missing or empty: an empty source must never wipe a live install.
 */
export function mirrorTree(sourceDir, targetDir, { filter = () => true, dryRun = false } = {}) {
  const files = listFiles(sourceDir).filter(filter);
  if (files.length === 0) return { ok: false, actions: [], error: `source empty or missing: ${sourceDir}` };
  const v = compareTrees(sourceDir, targetDir, { filter });
  const actions = [];
  if (!dryRun) fs.mkdirSync(targetDir, { recursive: true });
  for (const rel of v.different.concat(v.missing)) {
    if (!dryRun) {
      fs.mkdirSync(path.dirname(path.join(targetDir, rel)), { recursive: true });
      fs.copyFileSync(path.join(sourceDir, rel), path.join(targetDir, rel));
    }
    actions.push(`${v.missing.includes(rel) ? "add" : "update"} ${rel}`);
  }
  for (const rel of v.extra) {
    if (!dryRun) fs.rmSync(path.join(targetDir, rel), { force: true });
    actions.push(`remove ${rel}`);
  }
  return { ok: true, actions, ...(v.missingDir.includes("target") ? { created: true } : {}) };
}

/**
 * Run npm without a shell. On Windows `npm` is `npm.cmd`, which spawnSync(shell:false) cannot
 * start (ENOENT); the reliable cross-platform form is `node <npm-cli.js> <args>`.
 */
export function runNpm(args, { cwd, env, timeout = 600_000 } = {}) {
  const npmRoot = run(process.execPath, [path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), "--version"], { timeout: 30_000 });
  const cli = npmRoot.code === 0
    ? path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
    : null;
  if (!cli) return { code: 127, stdout: "", stderr: "npm-cli.js not found next to the node binary", timedOut: false, notFound: true };
  return run(process.execPath, [cli, ...args], { cwd, env, timeout });
}

/** The taskflow packages pi-agile vendors as tarballs (package.json dependencies). */
export const VENDORED_PACKAGES = ["pi-taskflow", "taskflow-core", "taskflow-mcp-core"];

/**
 * Drop the installed copy and the lock entry of every vendored package, so npm re-resolves it
 * from the tarball instead of trusting the lock's recorded integrity.
 *
 * Why (measured 2026-12-01): a re-vendored tarball keeps version 1.0.0 while its content
 * changes, so `npm install` reports "up to date" and leaves the OLD bytes in place — the dev
 * tree and the live install then silently run a stale engine. `npm install --force` does not
 * help; only removing the lock entry does. Returns the list of what was removed.
 */
export function dropVendoredFromInstall(repoDir) {
  const dropped = [];
  const lockPath = path.join(repoDir, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    let changed = false;
    for (const name of VENDORED_PACKAGES) {
      const key = `node_modules/${name}`;
      if (lock.packages?.[key]) {
        delete lock.packages[key];
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      dropped.push("package-lock.json entries");
    }
  }
  for (const name of VENDORED_PACKAGES) {
    const dir = path.join(repoDir, "node_modules", name);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      dropped.push(`node_modules/${name}`);
    }
  }
  return dropped;
}

/** Git state of a repo: { ok, head, branch, dirty[], ahead, behind, error }. */
export function gitState(repo) {
  const rev = run("git", ["rev-parse", "--short", "HEAD"], { cwd: repo, timeout: 30_000 });
  if (rev.code !== 0) return { ok: false, error: `not a git repo: ${rev.stderr.trim()}` };
  const dirty = run("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: repo, timeout: 30_000 })
    .stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const ab = run("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd: repo, timeout: 30_000 });
  const [ahead, behind] = ab.code === 0 ? ab.stdout.trim().split(/\s+/).map(Number) : [NaN, NaN];
  return { ok: true, head: rev.stdout.trim(), branch: run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo }).stdout.trim(), dirty, ahead, behind, noUpstream: ab.code !== 0 };
}

/**
 * CHANGELOG.md integrity. Catches a real defect present in pi-agile 0.2.10: two "### Fixed"
 * sections under one version, which hides that the second block was appended without a release.
 */
export function checkChangelog(text, version) {
  const problems = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let current = null;
  const heads = new Map();
  const versions = [];
  for (const line of lines) {
    const h2 = /^## (\S+)/.exec(line);
    if (h2) { current = h2[1]; versions.push(current); heads.set(current, new Set()); continue; }
    const h3 = /^### (\S+)/.exec(line);
    if (h3 && current) {
      if (heads.get(current).has(h3[1])) problems.push(`duplicate "### ${h3[1]}" under ${current}`);
      heads.get(current).add(h3[1]);
    }
  }
  if (versions.length === 0) problems.push("no \"## <version>\" headings found");
  if (versions.filter((v) => v === version).length !== 1) problems.push(`expected exactly one "## ${version}" section, found ${versions.filter((v) => v === version).length}`);
  if (versions[0] !== version) problems.push(`newest changelog section is ${versions[0]}, package.json says ${version}`);
  const dupVersions = versions.filter((v, i) => versions.indexOf(v) !== i);
  for (const v of dupVersions) problems.push(`duplicate "## ${v}" section`);
  return { ok: problems.length === 0, problems, versions };
}

/** Parse .mjs/.cjs import specifiers (static + dynamic string literals). */
export function importSpecifiers(code) {
  const out = [];
  const re = /(?:import|export)\s+(?:[^"'`;]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of code.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/**
 * Every relative import in the given files must resolve to an existing file, and that file must
 * be part of the shipped package (when `shipped` is given). This is the "untracked-loss" guard
 * (pi-agile-ic2.1): a file can exist in the repo, be imported, and still not ship.
 */
export function checkImports(files, { shipped } = {}) {
  const problems = [];
  let checked = 0;
  const extensions = ["", ".js", ".mjs", ".cjs", ".ts", ".json", "/index.js", "/index.ts"];
  for (const file of files) {
    const code = fs.readFileSync(file, "utf8");
    for (const spec of importSpecifiers(code)) {
      if (!spec.startsWith(".")) continue;
      checked++;
      const base = path.resolve(path.dirname(file), spec);
      const hit = extensions.map((ext) => base + ext).find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (!hit) { problems.push(`${file}: import "${spec}" does not resolve`); continue; }
      if (shipped) {
        const rel = slash(path.relative(shipped.root, hit));
        if (!shipped.includes(rel)) problems.push(`${file}: imports "${spec}" (${rel}) which is NOT shipped`);
      }
    }
  }
  return { ok: problems.length === 0, checked, problems };
}

/** npm pack --dry-run -> list of paths that would ship. Empty on failure. */
export function packedFiles(repo) {
  const r = runNpm(["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: repo, timeout: 120_000 });
  if (r.code !== 0) return { ok: false, files: [], error: r.stderr.trim() || r.stdout.trim() };
  try {
    const json = JSON.parse(r.stdout.slice(r.stdout.indexOf("[")));
    return { ok: true, files: json.flatMap((entry) => entry.files.map((f) => f.path)) };
  } catch (error) {
    return { ok: false, files: [], error: `cannot parse npm pack output: ${error.message}` };
  }
}

/** A minimal stdout reporter: every layer prints its own lines, the summary decides the exit code. */
export function makeReporter(stream = process.stdout) {
  const results = [];
  return {
    layer(name, verdict, lines = []) {
      const ok = verdict.ok === true && (verdict.problems ?? []).length === 0;
      // A layer that did not run must never look green: `skipped` prints its own marker and is
      // counted separately. Printing "OK" for an unchecked layer is a false green, and this gate
      // exists because false greens shipped bugs before.
      const skipped = ok && verdict.skipped === true;
      results.push({ name, ok, skipped, problems: verdict.problems ?? [] });
      stream.write(`\n[${skipped ? "SKIP" : ok ? " OK " : "FAIL"}] ${name}\n`);
      for (const line of lines) stream.write(`${line}\n`);
      for (const problem of (verdict.problems ?? []).slice(0, 40)) stream.write(`    - ${problem}\n`);
      if ((verdict.problems ?? []).length > 40) stream.write(`    ... and ${verdict.problems.length - 40} more\n`);
      return verdict;
    },
    get ok() { return results.every((r) => r.ok); },
    get skipped() { return results.filter((r) => r.skipped); },
    summary() {
      const failed = results.filter((r) => !r.ok).map((r) => r.name);
      const skipped = results.filter((r) => r.skipped).map((r) => r.name);
      const checked = results.length - skipped.length;
      stream.write(`\n${this.ok ? "RELEASE CHECK PASSED" : "RELEASE CHECK FAILED"}: ${checked - failed.length}/${checked} layers ok`);
      stream.write(skipped.length ? `, ${skipped.length} skipped (not checked): ${skipped.join(", ")}\n` : "\n");
      if (failed.length) stream.write(`failed: ${failed.join(", ")}\n`);
      return failed;
    },
  };
}
