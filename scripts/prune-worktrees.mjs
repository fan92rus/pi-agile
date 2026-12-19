#!/usr/bin/env node
// prune-worktrees.mjs — delete campaign leaf worktree directories that went idle longer than the
// max age (default 24h), across the persistent worktree roots (owner decision 2026-12-19: the
// `<SystemDrive>:\worktrees` container on win32, plus the drive root for roots created before it)
// and the legacy tmpdir roots.
//
// Age criterion: the newest mtime inside the leaf tree (bounded walk skipping node_modules and
// .git). A running leaf is written continuously and a campaign launch timeout (default 4h) bounds
// any live leaf far below the default age, so the age rule cannot eat a live leaf; an idle
// retention-on-failure leaf becomes prunable immediately.
//
// Usage: node scripts/prune-worktrees.mjs [--max-age-hours N] [--roots dir,dir] [--dry-run] [--budget-seconds N]
// Exit 0 on success (including "nothing to do" and a budget-exceeded partial scan); nonzero on a
// real error (bad args, unreadable root that was explicitly requested). The budget bounds the
// wall-clock scan: HDD + antivirus stat overhead can make a full walk take minutes, and the hook
// that fires this script on campaign launch runs it detached — a partial pass is acceptable,
// an unbounded one is not.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_ENTRIES = 50000;

function parseArgs(argv) {
  const opts = { maxAgeHours: 24, budgetSeconds: 900, roots: undefined, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--max-age-hours") {
      opts.maxAgeHours = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--budget-seconds") {
      opts.budgetSeconds = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--roots") {
      opts.roots = String(argv[i + 1] ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!Number.isFinite(opts.maxAgeHours) || opts.maxAgeHours <= 0) {
    throw new Error(`--max-age-hours must be a positive number (got ${argv.join(" ")})`);
  }
  if (!Number.isFinite(opts.budgetSeconds) || opts.budgetSeconds <= 0) {
    throw new Error(`--budget-seconds must be a positive number (got ${argv.join(" ")})`);
  }
  return opts;
}

/** Default roots: every `pi-agile-worktrees-*` directory under the win32 `worktrees` container
 *  (owner decision 2026-12-19: the drive root itself stays clean), under the drive root for the
 *  convention roots created before that decision, and under tmpdir for the legacy convention. The
 *  prefix stays exactly `pi-agile-worktrees-`: widening it would make the prune treat any sibling
 *  directory with that stem as a leaf container and delete its aged children. Missing parents
 *  contribute nothing.
 *  Exported with injectable inputs for tests: `SystemDrive` CANNOT be overridden for a spawned
 *  child on Windows (measured 2026-12-19 — a custom var passes through, SystemDrive comes back as
 *  the real drive), so the scan set is proven here rather than through the CLI. */
export function defaultRoots({
  platform = process.platform,
  systemDrive = process.env.SystemDrive,
  tmpdir = os.tmpdir(),
  read = (dir) => fs.readdirSync(dir, { withFileTypes: true }),
} = {}) {
  const parents = [];
  if (platform === "win32") {
    const drive = `${systemDrive ?? "C:"}${path.sep}`;
    parents.push(path.join(drive, "worktrees"));
    parents.push(drive);
  }
  parents.push(tmpdir);
  const roots = [];
  for (const parent of parents) {
    let entries;
    try {
      entries = read(parent);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith("pi-agile-worktrees-")) roots.push(path.join(parent, entry.name));
    }
  }
  return roots;
}

/** Newest mtime inside the leaf tree, bounded: node_modules and .git skipped, entry cap, wall-clock
 *  deadline (a partial walk yields a lower bound; the leaf is then judged on what was seen). */
function newestMtime(dir, deadline) {
  let newest = 0;
  let seen = 0;
  const walk = (current) => {
    if (seen >= MAX_ENTRIES || Date.now() > deadline) return;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= MAX_ENTRIES || Date.now() > deadline) return;
      // The .git pointer file is stamped at worktree creation and never rewritten: not evidence
      // of activity (node_modules and .git directories are skipped by SKIP_DIRS).
      if (entry.name === ".git") continue;
      seen += 1;
      const file = path.join(current, entry.name);
      try {
        const stat = fs.statSync(file);
        if (stat.mtimeMs > newest) newest = stat.mtimeMs;
      } catch { /* vanished mid-walk: not a candidate */ }
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(file);
    }
  };
  walk(dir);
  return newest;
}

/** Owning repository of a worktree leaf, derived from its .git pointer:
 *  gitdir "<repo>/.git/worktrees/<name>" → <repo>. Undefined when the leaf is not a worktree. */
function owningRepo(leafDir) {
  let pointer;
  try {
    pointer = fs.readFileSync(path.join(leafDir, ".git"), "utf8").trim();
  } catch {
    return undefined;
  }
  const match = /^gitdir:\s*(.+)$/m.exec(pointer);
  if (!match) return undefined;
  const gitdir = path.resolve(leafDir, match[1].trim());
  const marker = "/.git/worktrees/";
  const normalized = gitdir.replaceAll("\\", "/");
  const at = normalized.lastIndexOf(marker);
  if (at > 0) return normalized.slice(0, at).replaceAll("/", path.sep);
  return undefined;
}

function pruneMetadata(repo) {
  if (!repo || !fs.existsSync(repo)) return;
  spawnSync("git", ["-C", repo, "worktree", "prune"], { stdio: "ignore", timeout: 60000 });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const roots = opts.roots ?? defaultRoots();
  const cutoff = Date.now() - opts.maxAgeHours * 3600 * 1000;
  const deadline = Date.now() + opts.budgetSeconds * 1000;
  const pruned = [];
  const kept = [];
  let budgetExceeded = false;
  for (const root of roots) {
    if (Date.now() > deadline) { budgetExceeded = true; break; }
    if (!fs.existsSync(root)) {
      if (opts.roots) throw new Error(`root does not exist: ${root}`);
      continue;
    }
    let leaves;
    try {
      leaves = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch (error) {
      if (opts.roots) throw new Error(`cannot read root ${root}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const leaf of leaves) {
      if (Date.now() > deadline) { budgetExceeded = true; break; }
      const leafDir = path.join(root, leaf.name);
      const newest = newestMtime(leafDir, deadline);
      if (newest >= cutoff) {
        kept.push(leafDir);
        continue;
      }
      if (!opts.dryRun) {
        try {
          fs.rmSync(leafDir, { recursive: true, force: true });
          pruneMetadata(owningRepo(leafDir));
        } catch {
          // A leaf another process is deleting mid-walk: not a campaign failure.
          continue;
        }
      }
      pruned.push(leafDir);
    }
    // Leave no empty convention roots behind (N2): the root exists to hold leaf worktrees.
    if (!opts.dryRun) {
      try {
        if (fs.readdirSync(root).length === 0) fs.rmdirSync(root);
      } catch { /* vanished or busy: benign */ }
    }
  }
  for (const dir of pruned) console.log(`${opts.dryRun ? "would prune" : "pruned"}: ${dir}`);
  console.log(`prune-worktrees: ${pruned.length} ${opts.dryRun ? "would be pruned" : "pruned"}, ${kept.length} kept (max age ${opts.maxAgeHours}h, roots: ${roots.length})${budgetExceeded ? " [budget exceeded: partial scan]" : ""}`);
}

try {
  // CLI-only entry (same pattern as scripts/run-gate.mjs:193): importing this module for its
  // exported defaultRoots must not start a scan.
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
} catch (error) {
  console.error(`prune-worktrees: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}