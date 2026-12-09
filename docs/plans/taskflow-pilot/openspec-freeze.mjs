#!/usr/bin/env node
// Deterministic, read-only content fingerprint for one OpenSpec change.
// Usage:
//   node openspec-freeze.mjs sha --repo <absolute-repo> --slug <slug>
//   node openspec-freeze.mjs check --repo <absolute-repo> --slug <slug> --expected <sha256>
//   node openspec-freeze.mjs check --repo <absolute-repo> --slug <slug> --freeze <absolute-freeze.json>

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const VALUES = new Set(["repo", "slug", "expected", "freeze"]);

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "sha" && command !== "check") {
    fail("USAGE: node openspec-freeze.mjs <sha|check> --repo <absolute-repo> --slug <slug> [--expected <sha>|--freeze <file>]");
  }
  const args = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) fail(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (!VALUES.has(key) || args[key] !== undefined || i + 1 >= rest.length) {
      fail(`invalid or duplicate option: ${token}`);
    }
    args[key] = rest[++i];
  }
  if (!args.repo || !args.slug) fail("both --repo and --slug are required");
  if (!path.isAbsolute(args.repo)) fail(`--repo must be absolute: ${args.repo}`);
  if (command === "check" && !args.expected && !args.freeze) {
    fail("check requires --expected or --freeze");
  }
  if (command === "check" && args.expected && args.freeze) {
    fail("check accepts either --expected or --freeze, not both");
  }
  if (args.freeze && !path.isAbsolute(args.freeze)) {
    fail(`--freeze must be absolute: ${args.freeze}`);
  }
  return { command, args };
}

function changeDirFor(repo, slug) {
  if (!SLUG_RE.test(slug)) fail(`refused unsafe change slug: ${slug}`);
  const root = path.resolve(repo);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    fail(`repo is not a directory: ${root}`);
  }
  const changeDir = path.resolve(root, "openspec", "changes", slug);
  const prefix = root + path.sep;
  if (changeDir !== root && !changeDir.startsWith(prefix)) {
    fail(`change directory escapes the repo: ${changeDir}`);
  }
  if (!statSync(changeDir, { throwIfNoEntry: false })?.isDirectory()) {
    fail(`change directory not found: ${changeDir}`);
  }
  if (lstatSync(changeDir).isSymbolicLink()) fail(`refused symlinked change directory: ${changeDir}`);
  return { root, changeDir };
}

function filesUnder(changeDir) {
  const found = [];
  const walk = (dir) => {
    if (lstatSync(dir).isSymbolicLink()) fail(`refused symlink: ${dir}`);
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) fail(`refused symlink: ${full}`);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        found.push(path.relative(changeDir, full).split(path.sep).join("/"));
      } else {
        fail(`refused non-regular file: ${full}`);
      }
    }
  };
  walk(changeDir);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function fingerprint(changeDir, files) {
  const hash = createHash("sha256");
  for (const rel of files) {
    const bytes = readFileSync(path.join(changeDir, ...rel.split("/")));
    hash.update(Buffer.from(`${rel}\0${bytes.length}\0`, "utf8"));
    hash.update(bytes);
  }
  return hash.digest("hex");
}

function gitDrift(root, slug) {
  const scope = `openspec/changes/${slug}`;
  try {
    const out = execFileSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=all", "--", scope], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      // Untracked files are the normal state of a just-authored change; the
      // recorded file list, not git, decides whether their names drifted.
      .filter((line) => !line.startsWith("?? "))
      .map((line) => line.slice(3).replace(/\\/g, "/"))
      .filter((rel) => rel.startsWith(`${scope}/`))
      .map((rel) => rel.slice(scope.length + 1))
      .sort();
  } catch {
    return [];
  }
}

function check(args) {
  const { root, changeDir } = changeDirFor(args.repo, args.slug);
  const files = filesUnder(changeDir);
  const actual = fingerprint(changeDir, files);
  let expected = args.expected;
  let recorded = null;
  if (args.freeze) {
    const freeze = JSON.parse(readFileSync(args.freeze, "utf8"));
    expected = freeze.sha256;
    if (typeof expected !== "string") fail(`freeze has no sha256 string: ${args.freeze}`);
    if (Array.isArray(freeze.files)) recorded = freeze.files.map(String);
  }
  const drift = gitDrift(root, args.slug);
  if (recorded) {
    for (const rel of recorded) if (!files.includes(rel)) drift.push(`missing:${rel}`);
    for (const rel of files) if (!recorded.includes(rel)) drift.push(`added:${rel}`);
  }
  const uniqueDrift = [...new Set(drift)].sort();
  if (actual !== expected && uniqueDrift.length === 0) uniqueDrift.push("sha256");
  console.log(JSON.stringify({ ok: actual === expected, expected, actual, drift: uniqueDrift }));
  process.exit(actual === expected ? 0 : 1);
}

const { command, args } = parseArgs(process.argv.slice(2));
const { changeDir } = changeDirFor(args.repo, args.slug);
if (command === "sha") {
  const files = filesUnder(changeDir);
  console.log(JSON.stringify({ slug: args.slug, sha256: fingerprint(changeDir, files), files }));
} else {
  check(args);
}
