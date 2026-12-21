import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeFields } from './inline-leaf.mjs';
import { BrBoundaryError, normalizeAfterBrWrite, runBr } from './lib/br-boundary.mjs';
import { parseOwnerBlocked } from './lib/owner-blocked.mjs';
import { parseResumeCheckpoint } from './lib/resume-plan.mjs';
import {
  isPoolSlotPath, poolRootFor, readLeaseRecord, updateLeaseRecord, markQuarantine,
  releaseSlotRecord, readDepcache,
} from './workspace-pool.mjs';

export function checkFilesHint(filesValue, hintValue) {
  if (hintValue === undefined) return { added: [], removed: [], skipped: true, message: 'PREFLIGHT: drift check skipped (TF_MVP_FILES_HINT not set)' };
  const normalize = (entry) => String(entry).trim().replaceAll('\\', '/');
  const brFiles = (Array.isArray(filesValue) ? filesValue : String(filesValue || '').split(/[;,\n]/)).map(normalize).filter(Boolean);
  const hints = String(hintValue).split(',').map(normalize).filter(Boolean);
  const inHint = (file) => hints.some((hint) => file === hint || file.startsWith(`${hint.replace(/\/$/, '')}/`));
  const added = brFiles.filter((file) => !inHint(file));
  const removed = hints.filter((hint) => !brFiles.some((file) => file === hint || file.startsWith(`${hint.replace(/\/$/, '')}/`)));
  return { added, removed, skipped: false };
}

// === DEPENDENCY INTEGRITY (pi-agile-1vm.2) ===
// After the pi-agile-y0x campaign `npm ls` reported five unmet dependencies (pi-taskflow,
// taskflow-core, taskflow-mcp-core, fast-check, @stryker-mutator/core) and the first independent
// test run failed 480 of 524 with ERR_MODULE_NOT_FOUND. A leaf worktree owns no dependencies: it
// links the base repository's node_modules (see main() below), so a base tree that lost packages -
// an interrupted install, a cleanup that followed a directory link, a stale vendor tarball -
// becomes hundreds of anonymous import failures inside the gate, with no package name and no
// remedy. The check below runs BEFORE gates, resolves every declared dependency from the
// WORKTREE (the tree the suite really runs in), and reports the missing packages plus `npm install`
// as the remedy instead of a stack trace. Root cause of the y0x gap is unconfirmed, so this is
// detection only: it never installs, prunes or rewrites anything.

/** Every package the suite needs: what package.json declares as a real dependency. Optional peers never gate a campaign. */
export function requiredDependencies(manifest) {
  const names = new Set();
  for (const group of [manifest?.dependencies, manifest?.devDependencies]) {
    for (const name of Object.keys(group ?? {})) {
      const trimmed = String(name).trim();
      if (trimmed) names.add(trimmed);
    }
  }
  return [...names].sort();
}

/** The manifest gates run against: the worktree first (that is where the suite runs), then the base repo. */
export function readDependencyManifest({ worktree, repo }) {
  for (const root of [worktree, repo]) {
    if (!root) continue;
    const file = path.join(root, 'package.json');
    if (!fs.existsSync(file)) continue;
    try { return { manifest: JSON.parse(fs.readFileSync(file, 'utf8')), file }; }
    catch (error) { throw new Error(`could not read the dependency manifest at ${file}: ${error.message}`); }
  }
  return null;
}

/**
 * Resolve one package's entry point FROM THE WORKTREE. Node's resolver first - that is exactly what
 * a require in the leaf does. An ESM-only package (pi-taskflow declares "exports" with no require
 * condition) is not CJS-resolvable even when it is installed, so fall back to the installed
 * manifest: "the package is in the tree" is all the gate's ESM imports need.
 */
export function resolveDependencyEntry(name, { worktree, requireFrom = createRequire }) {
  try {
    return { name, resolved: requireFrom(path.join(worktree, 'preflight.mjs')).resolve(name) };
  } catch (error) {
    const manifest = path.join(worktree, 'node_modules', ...String(name).split('/'), 'package.json');
    if (fs.existsSync(manifest)) return { name, resolved: manifest };
    return { name, missing: true, reason: `not installed in the worktree dependency tree (${error?.code || 'unresolvable'})` };
  }
}

/** The operator-facing failure: every missing package by name, then the one command that fixes it. */
export function dependencyFailure({ missing, required, worktree, repo }) {
  return [
    `PREFLIGHT: the worktree dependency tree is incomplete - ${missing.length} of ${required.length} declared packages do not resolve from ${worktree}`,
    ...missing.map((entry) => `  - ${entry.name}: ${entry.reason}`),
    `remedy: run \`npm install\` in ${repo || 'the base repository'}, then relaunch the campaign`,
  ].join('\n');
}

/**
 * status: 'skipped' (no manifest, or nothing declared), 'ok', or 'failed' with the message above.
 * A fixture repository without a package.json keeps working: there is nothing to resolve.
 */
export function checkDependencyTree({ repo, worktree, requireFrom, log = () => {} }) {
  const read = readDependencyManifest({ worktree, repo });
  if (!read) return { status: 'skipped', required: [], missing: [], message: `PREFLIGHT: no package.json in ${worktree || repo}; the dependency check is skipped` };
  const required = requiredDependencies(read.manifest);
  if (!required.length) return { status: 'skipped', required: [], missing: [], message: `PREFLIGHT: ${read.file} declares no dependencies; the dependency check is skipped` };
  const missing = required.map((name) => resolveDependencyEntry(name, { worktree, requireFrom })).filter((entry) => entry.missing);
  if (missing.length) return { status: 'failed', required, missing, message: dependencyFailure({ missing, required, worktree, repo }) };
  log(`PREFLIGHT: all ${required.length} declared dependencies resolve from the worktree (${read.file})`);
  return { status: 'ok', required, missing: [], message: '' };
}

/** Top-level entries of a dependency tree, or null when there is no tree. One readdir, no stat. */
export function dependencyTreeEntries(dir) {
  const target = path.join(dir, 'node_modules');
  try { return fs.readdirSync(target).sort(); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`could not read ${target}: ${error.message}`);
  }
}

/**
 * A phase that runs git or npm commands around a leaf workspace must not touch the base tree the
 * workspace links into. Any top-level entry that disappears is that phase's damage, and it is
 * reported by name here instead of leaving the next suite run to print anonymous
 * ERR_MODULE_NOT_FOUND lines. Additions (a concurrent install) are not damage; content rewrites
 * inside a package are out of scope - no phase writes into node_modules by design.
 */
export function assertDependencyTreeIntact({ dir, before, phase }) {
  const after = dependencyTreeEntries(dir) ?? [];
  const lost = (before ?? []).filter((entry) => !after.includes(entry));
  if (!lost.length) return;
  const shown = lost.slice(0, 5).join(', ') + (lost.length > 5 ? ', ...' : '');
  throw new Error(`${phase} deleted ${lost.length} of ${before.length} entries from ${path.join(dir, 'node_modules')}: ${shown}; the worktree links here instead of copying, restore them with \`npm install\` in ${dir}`);
}

// === WORKSPACE BOUNDARY (pi-agile-y0x.1) ===
// One owner for every git worktree/branch mutation of a leaf workspace. The 2026-12-04 failures
// (pi-agile-vae, pi-agile-9mm) were one gap: acquisition was a single `git worktree add` whose
// failure surfaced only a progress line, and release ran only on the success path - so a killed
// run leaked a locked worktree + branch and the next run died on 'branch already exists'.
// preflight.mjs (acquire), cleanup.mjs (release) and the campaign's fatal-path hook
// (extensions/pi-agile/campaign.ts onFail -> cleanup) all go through this boundary; nothing else
// may call `git worktree ...` or delete the campaign branch directly.

export const WORKTREE_ADD_ATTEMPTS = 3;
// Backoff after each failed `git worktree add`, in ms: 0.5 s, 2 s, 5 s. The final entry also
// elapses after the LAST failure, before the throw: an immediate manual retry then starts with
// the Windows file locks (antivirus/indexer) already released - the pi-agile-vae retry passed
// 100% with zero changes minutes later.
export const WORKTREE_ADD_BACKOFF_MS = [500, 2_000, 5_000];

// Staleness threshold for interrupted-pack temporaries (openspec prepare-self-heal): a live
// pack operation owns fresh `tmp_pack_*` files; anything older than this is garbage of an
// interrupted pack (relampa mxq58e60: "warning: garbage found"). 5 minutes is conservative
// against the measured 30.7 s clean `git worktree add` and the 1 h backdating the fixtures use.
export const TMP_PACK_STALE_AFTER_MS = 5 * 60_000;

// Ordinary git calls keep their historical 30 s deadline. Only `git worktree add` gets the
// longer deadline below: a detached focus-only campaign hit the old 30 s add timeout at 64-76%
// of a 1415-file/~114 MB checkout (four prepares racing on one base repo). Serializing prepares
// removes the race; the larger add deadline also covers slow mounts and antivirus scans.
export const GIT_CALL_TIMEOUT_MS = 30_000;

// The per-call timeout (ms) for `git worktree add`, default 120 s. TF_MVP_WORKTREE_TIMEOUT_MS
// overrides it (positive integer, milliseconds) for slower mounts; unset or empty keeps 120 s.
// The variable applies ONLY to `git worktree add` - every other git call keeps GIT_CALL_TIMEOUT_MS.
export const WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120_000;

export function worktreeAddTimeoutMs(env = process.env) {
  const raw = env?.TF_MVP_WORKTREE_TIMEOUT_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return WORKTREE_ADD_TIMEOUT_DEFAULT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`TF_MVP_WORKTREE_TIMEOUT_MS must be a positive integer number of milliseconds; got "${raw}"`);
  }
  return value;
}

// Runner PATH can transiently lose git (ENOENT observed in workspace-prepare, relampa run
// mxo4vu53): resolve an absolute git.exe once and retry the spawn a bounded number of times on
// process-pressure/transient codes only — never masks real git failures.
const GIT_ABSOLUTE_CANDIDATES = [
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
];
let resolvedGit;
function resolveGitBinary() {
  if (resolvedGit !== undefined) return resolvedGit;
  resolvedGit = process.platform === 'win32'
    ? (GIT_ABSOLUTE_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? 'git')
    : 'git';
  return resolvedGit;
}
const TRANSIENT_SPAWN_CODES = new Set(['ENOENT', 'ETIMEDOUT', 'EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE']);
export const spawnGit = (cwd, args, timeoutMs = GIT_CALL_TIMEOUT_MS) => {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync(resolveGitBinary(), args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: timeoutMs });
    if (!TRANSIENT_SPAWN_CODES.has(result.error?.code) || attempt >= 3) return result;
    sleepSync(200 * attempt);
  }
};

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// git prints worktree paths with forward slashes and lowercases them on case-insensitive
// filesystems; comparisons normalize both sides so one path never reads as two worktrees.
const normalizePath = (value) => {
  const normalized = String(value ?? '').replaceAll('\\', '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};
export const samePath = (a, b) => normalizePath(a) === normalizePath(b);

// `git worktree list --porcelain` -> [{ path, head, branch?, locked?, detached?, prunable?, bare? }].
// Entries are blank-line separated; `branch` loses its refs/heads/ prefix; a quoted path (control
// characters, quotes or backslashes inside) is C-unquoted.
export function parseWorktreeList(stdout) {
  const unquote = (value) => {
    if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
    return value.slice(1, -1).replace(/\\(.)/g, (match, ch) => {
      if (ch === 'n') return '\n';
      if (ch === 't') return '\t';
      if (ch === 'r') return '\r';
      if (ch === '"' || ch === '\\') return ch;
      return match;
    });
  };
  const entries = [];
  let current = null;
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.trim()) { if (current) { entries.push(current); current = null; } continue; }
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'worktree') {
      if (current) entries.push(current);
      current = { path: unquote(value) };
      continue;
    }
    if (!current) continue;
    if (key === 'HEAD') current.head = value;
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'locked') current.locked = value || true;
    else if (key === 'detached') current.detached = true;
    else if (key === 'prunable') current.prunable = value || true;
    else if (key === 'bare') current.bare = true;
  }
  if (current) entries.push(current);
  return entries;
}

// A spawnSync result means "timed out" when the kill carries ETIMEDOUT, or when the process died
// by signal with no spawn error at all (measured on Node v22 Windows: timeout -> { status: null,
// signal: 'SIGTERM', error: 'spawnSync git ETIMEDOUT' }; the ETIMEDOUT branch is the real
// discriminator, the signal clause is a belt-and-braces fallback).
export function isTimeoutResult(result) {
  if (result?.error && /ETIMEDOUT/.test(String(result.error.message ?? ''))) return true;
  return result?.status === null && Boolean(result?.signal) && !result?.error;
}

// Full diagnostics per failure: the timeout value OR the exit code, AND the complete git stderr.
// The old error carried only whatever survived in stderr, and on Windows the progress line
// ("Updating files: 10% ...") was often all that reached the campaign error, hiding the real
// cause (pi-agile-vae).
const gitFailure = (args, result, timeoutMs) => [
  `git ${args.join(' ')}`,
  isTimeoutResult(result) ? `timed out after ${timeoutMs} ms`
    : result.error ? `spawn error: ${result.error.message}`
    : `exit code: ${result.status}`,
  `stderr: ${(result.stderr || '').trim() || '(empty)'}`,
  (result.stdout || '').trim() ? `stdout: ${result.stdout.trim()}` : null,
].filter(Boolean).join('; ');

// Bounded retry schedule for `git worktree add` (openspec prepare-self-heal): at most
// WORKTREE_ADD_ATTEMPTS attempts with the unchanged 500/2000/5000 ms backoff, and the residual
// heal BETWEEN attempts - a timed-out attempt leaves its own partial locked worktree, which
// makes the next attempt fail pointlessly without cleanup (relampa mxq58e60). A failing cleanup
// step is logged and never masks the add failure; after the final attempt the throw carries
// every attempt's full diagnostics (command, timeout value, stderr). No path loops unboundedly.
export function retryWorktreeAdd({ repo, args, git = spawnGit, sleep = sleepSync, log = () => {}, timeoutMs, heal }) {
  const failures = [];
  for (let attempt = 1; attempt <= WORKTREE_ADD_ATTEMPTS; attempt += 1) {
    // The timeout rides as the third git argument; injected test gits ignore it.
    const result = git(repo, args, timeoutMs);
    if (!result.error && result.status === 0) {
      if (failures.length) log(`WORKSPACE: git worktree add succeeded on attempt ${attempt}/${WORKTREE_ADD_ATTEMPTS} after ${failures.length} transient failure(s)`);
      return;
    }
    const detail = gitFailure(args, result, timeoutMs);
    failures.push(detail);
    log(`WORKSPACE: ${detail}`);
    // One backoff step per failure (0.5 s, 2 s, 5 s): a transient Windows file lock clears in
    // seconds; the wait after the final failure lets an immediate manual retry start clean.
    sleep(WORKTREE_ADD_BACKOFF_MS[Math.min(attempt - 1, WORKTREE_ADD_BACKOFF_MS.length - 1)]);
    // Cleanup between attempts only - no attempt follows the last one. The heal runs after the
    // backoff so the killed process has had time to release its Windows file locks. The last
    // attempt's own residual stays for the next prepare run to heal (restart idempotence).
    if (attempt < WORKTREE_ADD_ATTEMPTS && heal) {
      try { heal(); }
      catch (error) { log(`WORKSPACE: residual heal between attempts failed: ${error.message}`); }
    }
  }
  throw new Error(`Could not create worktree after ${WORKTREE_ADD_ATTEMPTS} attempts:\n- ${failures.join('\n- ')}`);
}

function addWorktreeWithRetry({ repo, worktree, branch, head, git, sleep, log, timeoutMs }) {
  // parallel-10way: create the worktree from the recorded base SHA, not a re-resolved HEAD. A
  // concurrent merge can move main between prepareWorkspace's `rev-parse HEAD` and this call; using
  // the recorded SHA keeps base-sha.txt equal to the worktree's checkout (the race the unlocked
  // preflight would otherwise introduce).
  const startRef = head || 'HEAD';
  retryWorktreeAdd({
    repo,
    args: ['worktree', 'add', '-b', branch, worktree, startRef],
    git, sleep, log, timeoutMs,
    // Leaf boundary: the between-attempt heal also drops the stale target branch - the
    // `worktree add -b` retry needs the name free after a timed-out attempt created it.
    heal: () => healResidualState({ repo, worktree, git, log, dropStaleBranch: true, branch }),
  });
}

// The node_modules junction must be unlinked before any recursive removal: `git worktree remove
// --force` is a recursive delete and on Windows walks a directory link into its TARGET - measured
// 2026-12-01, removing campaign worktrees emptied the base repo's node_modules (cleanup-deps.test.mjs
// pins this). Shared by removeWorktreeWorkspace and the pool release (the directory survives there).
function unlinkDependencyLink(worktree, log) {
  const linkedDeps = path.join(worktree, 'node_modules');
  try {
    if (fs.lstatSync(linkedDeps).isSymbolicLink()) {
      fs.unlinkSync(linkedDeps);
      log('WORKSPACE: unlinked the worktree node_modules link before removal');
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new Error(`could not unlink the worktree node_modules link: ${error.message}`);
  }
}

// Removes the worktree directory AND its registration. The junction is unlinked
// FIRST (unlinkDependencyLink above).
function removeWorktreeWorkspace({ repo, worktree, git, log, locked = false }) {
  unlinkDependencyLink(worktree, log);
  if (locked) {
    const unlocked = git(repo, ['worktree', 'unlock', worktree]);
    if (unlocked.error) throw new Error(`git worktree unlock failed for ${worktree}: ${unlocked.error.message}`);
    if (unlocked.status !== 0 && !/not locked/i.test(unlocked.stderr || '')) {
      throw new Error(`could not unlock the worktree at ${worktree}: ${(unlocked.stderr || '').trim() || `exit ${unlocked.status}`}`);
    }
  }
  const baseDepsBefore = dependencyTreeEntries(repo);
  const removed = git(repo, ['worktree', 'remove', '--force', worktree]);
  if (removed.error) throw new Error(`git worktree remove failed for ${worktree}: ${removed.error.message}`);
  if (removed.status !== 0) {
    // A corrupted registration must not strand the workspace on a fatal path: drop the
    // directory and prune. The junction is already unlinked, so this never touches the base
    // repo's dependencies.
    log(`WORKSPACE: git worktree remove failed (${(removed.stderr || '').trim()}); falling back to directory removal + prune`);
    fs.rmSync(worktree, { recursive: true, force: true });
    const pruned = git(repo, ['worktree', 'prune']);
    if (pruned.error || pruned.status !== 0) {
      throw new Error(`could not prune after a failed worktree removal: ${(pruned.stderr || pruned.error?.message || '').trim()}`);
    }
  }
  if (fs.existsSync(worktree)) throw new Error(`the worktree at ${worktree} still exists after removal`);
  // The old check only noticed a tree that went to ZERO entries; a partial wipe (the Windows
  // recursive delete stops halfway, a cleanup killed mid-walk) passed it and surfaced later as
  // missing packages inside the gate. Any lost top-level entry is now named.
  assertDependencyTreeIntact({ dir: repo, before: baseDepsBefore, phase: 'worktree removal' });
}

// Residual-state self-heal (openspec prepare-self-heal-residual-locked-worktrees-orphan-git-
// tmp-pack-garbage-idempotent-re-run): clear the target repo's own residuals before
// `git worktree add`, because residual competition - not slow checkout - is what makes the add
// hit its spawn timeout (relampa mxq58e60: locked worktree reason 'initializing' + orphaned
// git.exe + tmp_pack_* garbage; clean add 30.7 s, under residuals >180 s). Scope guard: only
// the target repository, only the target worktree path, no process kill/signal, no work
// destruction (a locked mid-add registration holds no mergeable work; healthy trees are never
// removed). Every step is best-effort: a failing cleanup is logged and MUST NOT mask the add
// failure that follows - the retry contract names that failure instead.
//
// Steps:
//  1. prune prunable registrations - but SKIP the global prune while a prunable registration
//     sits at the target path: pruning underneath would re-route the caller's decision tree
//     (epic-prepare's registered-but-missing refusal, pinned by tests/epic-prepare.test.mjs,
//     must stay reachable). Foreign dead registrations are pruned when the target is clean.
//  2. remove a LOCKED worktree registration at the target path through removeWorktreeWorkspace
//     (junction-safe: the node_modules link is unlinked before the recursive removal).
//  3. leaf boundary only (dropStaleBranch): drop the target branch when it exists and no
//     remaining registration checks it out - the `worktree add -b` retry schedule needs the
//     name free between attempts. epic-prepare never passes this flag: the epic branch is the
//     work, and REATTACH re-adds on the surviving tip.
//  4. delete `tmp_pack_*` temporaries older than tmpPackMaxAgeMs from the target repo's
//     object-store pack directory.
// Returns { actions } describing what was done; it never throws (a broken repo surfaces as
// logged step failures plus the subsequent add diagnostics).
export function healResidualState({ repo, worktree, git = spawnGit, log = () => {}, dropStaleBranch = false, branch = null, tmpPackMaxAgeMs = TMP_PACK_STALE_AFTER_MS }) {
  if (!repo || !worktree) throw new Error('healResidualState: repo and worktree are required');
  const actions = [];
  const safe = (step, fn) => {
    try { return fn(); }
    catch (error) { log(`WORKSPACE: residual heal step "${step}" failed: ${error.message}`); return null; }
  };
  // One list view drives the prune guard and the locked-worktree step.
  const list = safe('worktree list', () => {
    const result = git(repo, ['worktree', 'list', '--porcelain']);
    if (result.error) throw new Error(`git worktree list failed: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`git worktree list failed: ${(result.stderr || '').trim()}`);
    return parseWorktreeList(result.stdout);
  });
  if (list) {
    const targetPrunable = list.some((entry) => entry.prunable && samePath(entry.path, worktree));
    if (targetPrunable) {
      log(`WORKSPACE: residual heal: a prunable registration sits at the target path ${worktree}; skipping the global prune so the caller's decision tree stays authoritative`);
    } else {
      const pruned = safe('worktree prune', () => git(repo, ['worktree', 'prune']));
      if (pruned && !pruned.error && pruned.status === 0) actions.push('prune');
      else if (pruned && pruned.status !== 0) log(`WORKSPACE: git worktree prune failed: ${(pruned.stderr || '').trim()}`);
    }
    // A locked registration at the target path is the residual of a killed add: unlock +
    // remove it (junction-safe) so the add below starts from clean state.
    const targetEntry = list.find((entry) => samePath(entry.path, worktree));
    let removedTarget = false;
    if (targetEntry?.locked) {
      log(`WORKSPACE: residual heal: removing the locked worktree at ${worktree}`);
      const removed = safe('worktree removal', () => {
        removeWorktreeWorkspace({ repo, worktree, git, log, locked: true });
        return true;
      });
      removedTarget = Boolean(removed);
      if (removedTarget) actions.push(`removed-locked-worktree:${worktree}`);
    }
    // Leaf boundary only: free the branch name for the `worktree add -b` retry. The check uses
    // the live entries (the removed target registration no longer checks anything out); a
    // branch checked out anywhere else is left alone - acquireWorkspace refuses that shape.
    if (dropStaleBranch && branch) {
      const live = list.filter((entry) => !(removedTarget && samePath(entry.path, worktree)));
      const checkedOut = live.some((entry) => entry.branch === branch);
      if (!checkedOut) {
        const ref = safe('branch probe', () => git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]));
        if (ref && !ref.error && ref.status === 0) {
          const dropped = safe('branch drop', () => git(repo, ['branch', '-D', branch]));
          if (dropped && !dropped.error && dropped.status === 0) {
            log(`WORKSPACE: residual heal: dropping the stale branch ${branch}`);
            actions.push(`dropped-branch:${branch}`);
          } else if (dropped && dropped.status !== 0 && !/not found|no such branch/i.test(dropped.stderr || '')) {
            log(`WORKSPACE: residual heal: could not delete the stale branch ${branch}: ${(dropped.stderr || '').trim() || `exit ${dropped.status}`}`);
          }
        }
      }
    }
  }
  // Stale interrupted-pack temporaries: only files, only past the staleness threshold.
  const packDir = safe('pack dir probe', () => {
    const result = git(repo, ['rev-parse', '--git-path', 'objects/pack']);
    if (result.error) throw new Error(`git rev-parse --git-path objects/pack failed: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`git rev-parse --git-path objects/pack failed: ${(result.stderr || '').trim()}`);
    const resolved = String(result.stdout).trim();
    if (!resolved) throw new Error('git returned no objects/pack path');
    return path.isAbsolute(resolved) ? resolved : path.resolve(repo, resolved);
  });
  if (packDir) {
    let entries;
    try { entries = fs.readdirSync(packDir); } catch { entries = null; } // no pack directory yet: nothing to clean
    if (entries) {
      const now = Date.now();
      for (const name of entries) {
        if (!name.startsWith('tmp_pack_')) continue;
        const file = path.join(packDir, name);
        let stat;
        try { stat = fs.statSync(file); } catch { continue; }
        if (!stat.isFile() || now - stat.mtimeMs <= tmpPackMaxAgeMs) continue;
        try {
          fs.rmSync(file, { force: true });
          log(`WORKSPACE: residual heal: removed the stale pack temporary ${name} (older than ${tmpPackMaxAgeMs} ms)`);
          actions.push(`removed-tmp-pack:${name}`);
        } catch (error) {
          log(`WORKSPACE: residual heal: could not remove ${file}: ${error.message}`);
        }
      }
    }
  }
  return { actions };
}

// Reuse path of acquisition: a healthy worktree already sitting at the target path on the
// target branch. Dirty work is preserved as a salvage patch, the branch is re-pointed at the
// fresh base, and the PREVIOUS run's cycle bookkeeping is cleared. A worktree whose HEAD cannot
// be resolved is refused by name instead of salvaged - the salvage path needs a diffable HEAD.
function reuseExistingWorktree({ repo, worktree, branch, head, taskId, runId, resumeRunId, poolMode = false, git, log }) {
  const run = (cwd, args) => {
    const result = git(cwd, args);
    if (result.error) throw new Error(`git ${args.join(' ')} timed out or failed in ${cwd}: ${result.error.message}`);
    return result;
  };
  const resolvedRepo = run(repo, ['rev-parse', '--show-toplevel']);
  if (resolvedRepo.status !== 0) throw new Error('Could not resolve base repository root');
  const commonDir = (cwd) => {
    const result = git(cwd, ['rev-parse', '--git-common-dir']);
    if (result.error) throw new Error(`git rev-parse --git-common-dir timed out or failed in ${cwd}: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`git rev-parse --git-common-dir failed in ${cwd}: ${(result.stderr || '').trim()}`);
    return path.resolve(cwd, result.stdout.trim());
  };
  const actualCommonDir = normalizePath(commonDir(worktree) || '');
  const currentBranch = git(worktree, ['branch', '--show-current']);
  if (currentBranch.error) throw new Error(`git branch --show-current timed out or failed in ${worktree}: ${currentBranch.error.message}`);
  if (currentBranch.status !== 0) throw new Error(`git branch --show-current failed in ${worktree}: ${(currentBranch.stderr || '').trim()}`);
  if (!actualCommonDir) throw new Error(`Could not resolve git common directory for ${worktree}`);
  const expectedCommonDir = normalizePath(commonDir(repo) || '');
  const worktreeRoot = git(worktree, ['rev-parse', '--show-toplevel']);
  if (worktreeRoot.error || worktreeRoot.status !== 0) {
    throw new Error(`Could not resolve worktree root at ${worktree}: ${worktreeRoot.stderr || worktreeRoot.error?.message || ''}`);
  }
  if (samePath(path.resolve(worktreeRoot.stdout.trim()), path.resolve(resolvedRepo.stdout.trim()))) {
    throw new Error(`Worktree path resolves to the base repository; refusing to modify ${repo}`);
  }
  const baseSha = head ?? run(repo, ['rev-parse', 'HEAD']).stdout.trim();
  // Pool slots are identified by their lease, not by their branch (openspec shared-workspace-pool):
  // a slot carrying a previous leaf's branch is re-pointed at the new leaf branch below. The
  // repository-identity refusal stands; non-pool paths keep today's refusal unchanged.
  if (actualCommonDir !== expectedCommonDir || (!poolMode && currentBranch.stdout.trim() !== branch)) {
    throw new Error(`Existing worktree at ${worktree} belongs to a different repository or branch (expected ${branch}); remove it and retry`);
  }
  const checkpointFile = path.join(worktree, '.taskflow-mvp', 'resume-checkpoint.json');
  const checkpoint = parseResumeCheckpoint(fs.existsSync(checkpointFile) ? fs.readFileSync(checkpointFile, 'utf8') : null);
  // Explicit HEAD check: `run` only throws on a spawn error, so a non-zero `rev-parse HEAD`
  // (corrupt worktree, deleted branch ref) used to pass silently into the salvage path.
  const workHeadResult = git(worktree, ['rev-parse', 'HEAD']);
  if (workHeadResult.error || workHeadResult.status !== 0) {
    throw new Error(`Existing worktree at ${worktree} has no resolvable HEAD; remove it and retry`);
  }
  const workHead = workHeadResult.stdout.trim();
  if (resumeRunId && checkpoint?.runId === resumeRunId && checkpoint.baseSha === baseSha && workHead === baseSha) {
    // A current-run stamped checkpoint is the one exception to physical cleanup: the source
    // diff AND the stamped review artifacts are exactly what a truncated resume def needs.
    // Everything else still goes through the salvage + cleanup path below (pi-agile-5oj.3).
    log(`WORKSPACE: preserving stamped resume checkpoint ${resumeRunId} at ${worktree}`);
    return { mode: 'reused', resumedRunId: resumeRunId };
  }
  const status = run(worktree, ['status', '--porcelain', '--untracked-files=all']);
  if (status.status !== 0) throw new Error(`Could not inspect existing worktree at ${worktree}: ${(status.stderr || '').trim()}`);
  // Self-heal of a stale reused base (owner decision 2026-12-14, self-healing-leaf-workspaces):
  // a clean reuse whose branch carries zero commits beyond origin/main holds no new work, so it
  // is reset onto the fresh main tip instead of the recorded base — that base can lag main across
  // runs (observed: worktree base two commits behind main, gate red only in the worktree). Dirty
  // trees and branches with real commits keep the salvage-and-repoint path below unchanged, and a
  // repository without a resolvable origin/main keeps it too, so remote-less fixtures are safe.
  const freshMain = git(worktree, ['rev-parse', '--verify', 'origin/main']);
  let resetTarget = null;
  if (!freshMain.error && freshMain.status === 0 && !status.stdout.trim()) {
    const freshSha = freshMain.stdout.trim();
    const ahead = git(worktree, ['rev-list', '--count', `${freshSha}..HEAD`]);
    if (freshSha && !ahead.error && ahead.status === 0 && ahead.stdout.trim() === '0') resetTarget = freshSha;
  }
  if (resetTarget) log(`WORKSPACE: resetting the clean zero-ahead reuse at ${worktree} onto the fresh origin/main tip ${resetTarget}`);
  if (!resetTarget && status.stdout.trim()) {
    const safe = (value) => String(value).replace(/[^a-zA-Z0-9._-]/g, '_');
    const patchPath = path.join(path.dirname(worktree), `${path.basename(worktree)}-salvage-${safe(taskId)}-${safe(runId)}.patch`);
    const tracked = run(worktree, ['diff', '--binary', 'HEAD']);
    if (tracked.status !== 0) throw new Error(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${(tracked.stderr || '').trim()}`);
    let patch = tracked.stdout;
    for (const line of status.stdout.split(/\r?\n/)) {
      if (!line.startsWith('?? ')) continue;
      const relative = line.slice(3);
      const nullPath = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const untracked = run(worktree, ['diff', '--no-index', '--binary', '--', nullPath, relative]);
      // git diff --no-index returns 1 when it successfully reports differences.
      if (untracked.status !== 1 && untracked.status !== 0) throw new Error(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${(untracked.stderr || '').trim()}`);
      patch += untracked.stdout;
    }
    try { fs.writeFileSync(patchPath, patch, { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { throw new Error(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${error.message}`); }
  }
  const moved = run(worktree, ['checkout', '--force', '-B', branch, resetTarget ?? baseSha]);
  if (moved.status !== 0) throw new Error(`Could not move existing worktree to the new base: ${(moved.stderr || '').trim()}`);
  const cleaned = run(worktree, ['clean', '-fd']);
  if (cleaned.status !== 0) throw new Error(`Could not clean reused worktree after salvage: ${(cleaned.stderr || '').trim()}`);
  // A reused worktree still carries the PREVIOUS run's cycle bookkeeping (diff-cycle-*.patch,
  // blockers-cycle-*.json, snapshots/cycle-*). merge-gate treats their presence as "a final cycle ran
  // but its result is missing" and fails the leaf before it starts (seen live: pi-agile-vc3 run
  // mx6anz2p died with SNAPSHOT OK cycle-0 then that exact error). Stale cycle artifacts must not
  // survive a preflight; current-run files (base-sha.txt, task.json, acceptance/criteria) are
  // rewritten or harmless.
  // readdirSync returns bare names, so directory entries never contain '/': the previous
  // 'snapshots[/]cycle-' alternative was dead code and stale snapshots/cycle-N dirs survived
  // preflight, killing merge-gate with 'final cycle artifacts exist but its result is missing'
  // (seen live: pi-agile-24h.1 run mx7olwna, stale cycle-1 from 19:40 of run mx7hytcn).
  const metadataDir = path.join(worktree, '.taskflow-mvp');
  if (fs.existsSync(metadataDir)) {
    for (const entry of fs.readdirSync(metadataDir)) {
      if (/^(diff|blockers)-cycle-/.test(entry)
          || ['diff-final.patch', 'diff-final-sha256.txt', 'review-fingerprint-final.txt', 'review-gate.json', 'reviewed-sha.txt'].includes(entry)) {
        fs.rmSync(path.join(metadataDir, entry), { recursive: true, force: true });
      } else if (entry === 'snapshots') {
        for (const snap of fs.readdirSync(path.join(metadataDir, 'snapshots')))
          if (/^cycle-/.test(snap)) fs.rmSync(path.join(metadataDir, 'snapshots', snap), { recursive: true, force: true });
      }
    }
  }
  log(`WORKSPACE: reusing the existing worktree at ${worktree} on branch ${branch}`);
  return { mode: 'reused' };
}

/**
 * Idempotent acquisition of the leaf workspace: one boundary owns every worktree/branch mutation.
 * A stale LOCKED worktree is unlocked and removed; an existing branch checked out nowhere is
 * deleted; a branch checked out in ANOTHER worktree is refused with the owning path; the fresh
 * `git worktree add` retries transient failures (2-3 attempts, 0.5/2/5 s backoff) while recording
 * full git stderr + exit code per attempt, under TF_MVP_WORKTREE_TIMEOUT_MS (default 120 s) - the
 * variable is read once per acquisition and applies ONLY to the `git worktree add` call. Returns
 * { mode: 'created' | 'reused' } so the caller can release only what it created on a fatal step.
 */
export function acquireWorkspace({ repo, worktree, branch, head, taskId = 'leaf', runId = 'unknown-run', resumeRunId, git = spawnGit, sleep = sleepSync, log = (message) => console.log(message) }) {
  if (!repo || !worktree || !branch) throw new Error('acquireWorkspace: repo, worktree and branch are required');
  // Read the env override BEFORE any git call: an invalid value must fail before side effects.
  const addTimeoutMs = worktreeAddTimeoutMs();
  const run = (cwd, args) => {
    const result = git(cwd, args);
    if (result.error) throw new Error(`git ${args.join(' ')} timed out or failed in ${cwd}: ${result.error.message}`);
    return result;
  };
  // Pool mode (openspec shared-workspace-pool): a pool slot is leased to a leaf by the launcher
  // BEFORE the def is built; acquisition re-verifies the lease under the prepare lock (ownership
  // loss fails the leaf cleanly, the slot untouched) and treats unattributable state as an
  // anomaly: quarantine, never salvage, never modify. Non-pool paths keep today's behavior.
  const pool = isPoolSlotPath(worktree) ? verifyPoolLease({ worktree, taskId }) : null;
  // Residual self-heal before anything else (openspec prepare-self-heal): a locked registration
  // at the target path, prunable registrations and stale tmp_pack garbage are cleared first, so
  // the first attempt does not die on residual competition. The first-attempt branch drop stays
  // with step 2 below; the between-attempt heal (addWorktreeWithRetry) carries the leaf drop.
  healResidualState({ repo, worktree, git, log });
  const list = run(repo, ['worktree', 'list', '--porcelain']);
  if (list.status !== 0) throw new Error(`git worktree list failed in ${repo}: ${(list.stderr || '').trim()}`);
  const entries = parseWorktreeList(list.stdout);

  // 1. The branch checked out in ANOTHER worktree is refused with the owning path: deleting or
  //    re-creating it would corrupt that worktree.
  const owner = entries.find((entry) => entry.branch === branch && !samePath(entry.path, worktree));
  if (owner) throw new Error(`branch ${branch} is checked out in another worktree: ${owner.path}; finish or remove it before relaunching`);

  const entry = entries.find((candidate) => samePath(candidate.path, worktree));
  if (pool && entry && fs.existsSync(worktree)) {
    // Unattributable state (tracked modifications, HEAD drift, unreadable HEAD) is a leftover of a
    // leaf that should have been merged: quarantine the slot, write no salvage patch beside the pool.
    assertPoolSlotClean({ pool, worktree, git });
  }
  if (fs.existsSync(worktree) && !entry) {
    if (pool) {
      // A path that resolves into another repository is refused with the repository-identity
      // message and left untouched; an unregistered non-empty directory cannot be attributed.
      const commonDirResult = git(worktree, ['rev-parse', '--git-common-dir']);
      if (!commonDirResult.error && commonDirResult.status === 0) {
        throw new Error(`Existing worktree at ${worktree} belongs to a different repository than ${repo}; refusing to modify it`);
      }
      if (fs.readdirSync(worktree).length > 0) {
        markQuarantine(pool.root, pool.slot, 'unregistered-nonempty-directory');
        throw new Error(`POOL: ${worktree} is an unregistered non-empty directory (state cannot be attributed); quarantined, refusing to modify it`);
      }
    }
    // Option A (owner decision 2026-12-13, re-runs after failed cleanup): an unregistered directory
    // is orphan bookkeeping — no git state points at it and at most a partial checkout remains,
    // so removal holds no mergeable work (same rationale as the stale-locked case below).
    log(`WORKSPACE: path ${worktree} exists but is not a registered git worktree; removing the orphan directory and re-acquiring`);
    fs.rmSync(worktree, { recursive: true, force: true });
    run(repo, ['worktree', 'prune']);
  }
  if (entry && !entry.locked) {
    const outcome = reuseExistingWorktree({ repo, worktree, branch, head, taskId, runId, resumeRunId, poolMode: Boolean(pool), git, log });
    if (pool) stampPoolAcquisition({ pool, worktree, git });
    return outcome;
  }
  if (entry?.locked) {
    // A killed `git worktree add` leaves the worktree locked (reason 'initializing',
    // pi-agile-9mm): unlock + remove, then re-acquire fresh. A partial checkout holds no
    // mergeable work, so the salvage-patch path does not apply here.
    log(`WORKSPACE: stale locked worktree at ${worktree}; unlocking and removing before re-acquire`);
    removeWorktreeWorkspace({ repo, worktree, git, log, locked: true });
  }

  // 2. A branch that exists but is checked out nowhere is stale bookkeeping from a killed run:
  //    delete it so the fresh `worktree add -b` below is idempotent across retries.
  const branchRef = git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]);
  if (branchRef.error) throw new Error(`git rev-parse --verify failed: ${branchRef.error.message}`);
  if (branchRef.status === 0) {
    log(`WORKSPACE: branch ${branch} exists but is checked out nowhere; deleting it before re-acquire`);
    const dropped = git(repo, ['branch', '-D', branch]);
    if (dropped.error) throw new Error(`git branch -D ${branch} failed: ${dropped.error.message}`);
    if (dropped.status !== 0 && !/not found|no such branch/i.test(dropped.stderr || '')) {
      throw new Error(`could not delete the stale branch ${branch}: ${(dropped.stderr || '').trim() || `exit ${dropped.status}`}`);
    }
  }

  // 3. Fresh acquisition: retry + full diagnostics live in the boundary, not in the caller.
  addWorktreeWithRetry({ repo, worktree, branch, head, git, sleep, log, timeoutMs: addTimeoutMs });
  if (pool) stampPoolAcquisition({ pool, worktree, git });
  return { mode: 'created' };
}

/** Pool lease re-verification under the prepare lock: the slot must carry a live, unquarantined
 *  lease naming the requesting leaf. Ownership loss (or a corrupt/unreadable record) fails the
 *  leaf before ANY mutation of the slot. */
function verifyPoolLease({ worktree, taskId }) {
  const root = poolRootFor(worktree);
  const slot = path.basename(worktree);
  const { record, error } = readLeaseRecord(root, slot);
  if (error) throw new Error(`POOL: slot ${slot} has a corrupt lease record (${error}); refusing to touch it`);
  if (!record || record.state !== 'leased' || record.quarantined) {
    const state = record ? `${record.state}${record.quarantined ? ', quarantined' : ''}` : 'no record';
    throw new Error(`POOL: slot ${slot} is not leased to ${taskId} (state: ${state}); ownership loss - refusing to touch the slot`);
  }
  if (record.leaf !== taskId) {
    throw new Error(`POOL: slot ${slot} is leased to ${record.leaf}, not ${taskId}; ownership loss - refusing to touch the slot`);
  }
  return { root, slot, record };
}

/** Anomaly gate before a pool slot is touched: tracked modifications or a HEAD that drifted from
 *  the release baseline are unmerged work — quarantine, never salvage. Untracked/ignored state is
 *  release bookkeeping (clean removes it), not an anomaly; declared dependency-cache paths are
 *  ignored or excluded, so plain status never flags them. */
function assertPoolSlotClean({ pool, worktree, git }) {
  const status = git(worktree, ['status', '--porcelain']);
  if (status.error) throw new Error(`POOL: cannot inspect ${worktree}: ${status.error.message}`);
  if (status.status !== 0) throw new Error(`POOL: cannot inspect ${worktree}: ${(status.stderr || '').trim()}`);
  const trackedDirty = status.stdout.split(/\r?\n/).filter((line) => line && !line.startsWith('??'));
  if (trackedDirty.length) {
    markQuarantine(pool.root, pool.slot, `tracked-modifications-at-acquisition: ${trackedDirty.slice(0, 3).join(', ')}`);
    throw new Error(`POOL: slot ${pool.slot} holds tracked modifications at acquisition (unattributable state); quarantined, no salvage`);
  }
  const head = git(worktree, ['rev-parse', 'HEAD']);
  if (head.error || head.status !== 0) {
    markQuarantine(pool.root, pool.slot, 'unresolvable-head');
    throw new Error(`POOL: slot ${pool.slot} has no resolvable HEAD; quarantined, refusing to modify it`);
  }
  if (pool.record.baseSha && head.stdout.trim() !== pool.record.baseSha) {
    markQuarantine(pool.root, pool.slot, `head-drift: slot at ${head.stdout.trim()}, release baseline ${pool.record.baseSha}`);
    throw new Error(`POOL: slot ${pool.slot} HEAD drifted from its release baseline (unmerged work); quarantined, no salvage`);
  }
}

/** Stamp the acquisition: the lease record carries the sha the slot now sits at (the baseline the
 *  next release compares against) and the touch time. */
function stampPoolAcquisition({ pool, worktree, git }) {
  const head = git(worktree, ['rev-parse', 'HEAD']);
  if (head.status !== 0) return; // a failed stamp must not fail an already-acquired workspace
  updateLeaseRecord(pool.root, pool.slot, { baseSha: head.stdout.trim(), touchedAt: Date.now() });
}

/**
 * Pool release (openspec shared-workspace-pool): return the slot to the pool instead of destroying
 * it. The lease must name the releasing leaf (ownership loss fails without touching the slot); the
 * node_modules junction is unlinked first (same measured hazard as removal), tracked modifications
 * are reset, the slot is switched off the leaf branch and the branch deleted, git-ignored state is
 * removed EXCEPT the repository-declared dependency cache (.taskflow/depcache), and the directory
 * itself survives for the next leaf. Tolerates an already-absent directory/branch the way
 * releaseWorkspace does (cleanup runs on fatal paths where an earlier step may have removed state).
 */
export function releasePoolSlot({ repo, worktree, branch, taskId, git = spawnGit, log = (message) => console.log(message) }) {
  if (!repo || !worktree || !branch || !taskId) throw new Error('releasePoolSlot: repo, worktree, branch and taskId are required');
  const root = poolRootFor(worktree);
  const slot = path.basename(worktree);
  const { record, error } = readLeaseRecord(root, slot);
  if (error) throw new Error(`POOL RELEASE FAIL: slot ${slot} has a corrupt lease record (${error})`);
  if (!record || record.state !== 'leased' || record.quarantined || record.leaf !== taskId) {
    throw new Error(`POOL RELEASE FAIL: slot ${slot} is not leased to ${taskId} (ownership loss); the slot is untouched`);
  }
  const run = (cwd, args) => {
    const result = git(cwd, args);
    if (result.error) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.error.message}`);
    return result;
  };
  let headSha = record.baseSha;
  if (fs.existsSync(worktree)) {
    unlinkDependencyLink(worktree, log);
    const list = run(repo, ['worktree', 'list', '--porcelain']);
    const entry = parseWorktreeList(list.stdout).find((candidate) => samePath(candidate.path, worktree));
    if (entry) {
      run(worktree, ['reset', '--hard']); // discard tracked modifications
      run(worktree, ['checkout', '--detach']); // switch the slot off the leaf branch
      const keep = readDepcache(worktree);
      const cleaned = run(worktree, ['clean', '-ffdx', ...keep.flatMap((kept) => ['-e', kept])]);
      if (cleaned.status !== 0 && !/No such file or directory/.test(cleaned.stderr || '')) {
        throw new Error(`POOL: git clean failed in ${worktree}: ${(cleaned.stderr || '').trim() || `exit ${cleaned.status}`}`);
      }
      const head = git(worktree, ['rev-parse', 'HEAD']);
      if (head.status === 0) headSha = head.stdout.trim();
    } else {
      log(`POOL: ${worktree} is not a registered worktree; release bookkeeping only`);
    }
  }
  const dropped = git(repo, ['branch', '-D', branch]);
  if (dropped.status !== 0 && !/not found|no such branch/i.test(dropped.stderr || '')) {
    throw new Error((dropped.stderr || '').trim() || `git branch -D exited ${dropped.status}`);
  }
  releaseSlotRecord(root, slot, { baseSha: headSha });
  log(`POOL: slot ${slot} released to the pool (tracked reset, branch ${branch} deleted, directory kept)`);
}

/**
 * Release of the leaf workspace: unlink the node_modules junction, remove the worktree
 * (unlocking a locked one first), prune, delete the branch. Tolerates already-absent
 * worktree/branch - it runs in `finally` on fatal leaf/campaign paths where an earlier step
 * may have removed them already.
 */
export function releaseWorkspace({ repo, worktree, branch, git = spawnGit, log = (message) => console.log(message) }) {
  if (!repo || !worktree || !branch) throw new Error('releaseWorkspace: repo, worktree and branch are required');
  const run = (cwd, args) => {
    const result = git(cwd, args);
    if (result.error) throw new Error(`git ${args.join(' ')} timed out or failed in ${cwd}: ${result.error.message}`);
    return result;
  };
  const list = run(repo, ['worktree', 'list', '--porcelain']);
  if (list.status !== 0) throw new Error(`git worktree list failed in ${repo}: ${(list.stderr || '').trim()}`);
  const entry = parseWorktreeList(list.stdout).find((candidate) => samePath(candidate.path, worktree));
  if (entry || fs.existsSync(worktree)) {
    removeWorktreeWorkspace({ repo, worktree, git, log, locked: Boolean(entry?.locked) });
  }
  const pruned = run(repo, ['worktree', 'prune']);
  if (pruned.status !== 0) throw new Error(`git worktree prune failed in ${repo}: ${(pruned.stderr || '').trim()}`);
  const dropped = run(repo, ['branch', '-D', branch]);
  if (dropped.status !== 0 && !/not found|no such branch/i.test(dropped.stderr || '')) {
    throw new Error((dropped.stderr || '').trim() || `git branch -D exited ${dropped.status}`);
  }
}

// === PREPARE WORKSPACE (agile-focus-worktree 2.1/2.2) ===
// Additive boundary for the worktree-prepare phase. Legacy preflight keeps its br and clean-tree
// validation in main(); this export owns only acquisition, the dependency junction, the dependency
// tree check, the base SHA stamp and marker-bounded bookkeeping exclusions.
export const PREPARE_MARKER = 'taskflow-mvp-prepare';

const escapePrepareKey = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const prepareBegin = ({ taskId, runId }) => `# >>> ${PREPARE_MARKER} taskId=${taskId} runId=${runId}`;
const prepareEnd = ({ taskId, runId }) => `# <<< ${PREPARE_MARKER} taskId=${taskId} runId=${runId}`;

function assertPrepareKey(label, value) {
  if (!/^[A-Za-z0-9._-]+$/.test(String(value))) throw new Error(`unsafe ${label} for prepare exclusions: ${value}`);
}

/**
 * Fresh leaf start = fresh blocker state. The blocker mirror lives OUTSIDE the worktree
 * (campaign: <worktreeRoot>/<leaf.id>-blockers), so a rerun of the same leaf reuses the
 * directory and stale plan.json/work.json from the previous run survive into plan-author's
 * fix-round feedback. Remove exactly the two mirror files (never the directory itself,
 * never other entries); a missing directory or file is a no-op. Retry re-dispatches inside
 * one run never reach prepare, so the current run's mirrors stay intact.
 */
export function resetBlockerMirrors({ blockerDir, log = () => {} }) {
  if (!blockerDir) return [];
  const removed = [];
  for (const name of ['plan.json', 'work.json']) {
    const file = path.join(blockerDir, name);
    try {
      if (!fs.existsSync(file)) continue;
      fs.rmSync(file, { force: true });
      removed.push(name);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`could not reset blocker mirror ${file}: ${error.message}`);
    }
  }
  if (removed.length) log(`WORKSPACE: reset stale blocker mirrors in ${blockerDir}: ${removed.join(', ')}`);
  return removed;
}

/**
 * Worktree-relative git exclusion pattern for the blocker mirror. A mirror inside the worktree is
 * excluded directly; a per-repo blocker directory is mirrored at the same path inside the worktree.
 * A blocker directory outside both trees has no worktree path to exclude.
 */
export function blockerExclusionPattern({ worktree, repo, blockerDir }) {
  if (!blockerDir) return '/.pi/agile-focus-blockers/';
  const relative = (root) => {
    if (!root) return null;
    const value = path.relative(root, blockerDir).replaceAll('\\', '/');
    if (!value || value === '..' || value.startsWith('../') || path.isAbsolute(value)) return null;
    return value;
  };
  const value = relative(worktree) ?? relative(repo);
  return value ? `/${value.replace(/\/$/, '')}/` : null;
}

/** Git resolves info/exclude through the common git dir for linked worktrees; always ask git. */
function resolvePrepareExcludeFile({ repo, worktree, git }) {
  const cwd = fs.existsSync(worktree) ? worktree : repo;
  const result = git(cwd, ['rev-parse', '--git-path', 'info/exclude']);
  if (result.error) throw new Error(`git rev-parse --git-path info/exclude failed in ${cwd}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git rev-parse --git-path info/exclude failed in ${cwd}: ${(result.stderr || '').trim()}`);
  const resolved = String(result.stdout).trim();
  if (!resolved) throw new Error(`git returned no info/exclude path in ${cwd}`);
  return path.isAbsolute(resolved) ? resolved : path.resolve(cwd, resolved);
}

/** Add one marker-bounded exclusion block. Repeating the same task/run is a no-op. */
export function writePrepareExclusions({ repo, worktree, blockerDir, taskId = 'leaf', runId = 'unknown-run', git = spawnGit, log = () => {} }) {
  assertPrepareKey('taskId', taskId);
  assertPrepareKey('runId', runId);
  const file = resolvePrepareExcludeFile({ repo, worktree, git });
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const begin = prepareBegin({ taskId, runId });
  if (text.split(/\r?\n/).includes(begin)) {
    log(`PREPARE: exclusion block already present for ${taskId}/${runId} in ${file}`);
    return { file, added: false, patterns: [] };
  }
  const patterns = ['/.taskflow-mvp/'];
  const blocker = blockerExclusionPattern({ worktree, repo, blockerDir });
  if (blocker) patterns.push(blocker);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const prefix = text && !/(\r?\n)$/.test(text) ? eol : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, prefix + [begin, ...patterns, prepareEnd({ taskId, runId }), ''].join(eol), 'utf8');
  log(`PREPARE: excluded worktree bookkeeping for ${taskId}/${runId} in ${file}`);
  return { file, added: true, patterns };
}

/**
 * Remove prepare marker blocks from the shared info/exclude; operator lines and other tasks stay
 * untouched. Default: only the exact taskId/runId pair (both keys escaped), so cleaning one
 * retained run never deletes another run's block. The named option `legacyBlocks` widens removal
 * to every block of the same task — the documented non-detached fallback, where prepare wrote
 * 'unknown-run' while cleanup reads 'legacy' — and logs each removed block as evidence.
 */
export function removePrepareExclusions({ repo, worktree, taskId = 'leaf', runId = 'unknown-run', legacyBlocks = false, git = spawnGit, log = () => {} }) {
  assertPrepareKey('taskId', taskId);
  assertPrepareKey('runId', runId);
  const file = resolvePrepareExcludeFile({ repo, worktree, git });
  if (!fs.existsSync(file)) return { file, removed: 0 };
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const kept = [];
  const begin = legacyBlocks
    ? new RegExp(`^# >>> ${PREPARE_MARKER} taskId=${escapePrepareKey(taskId)} runId=(\\S+)$`)
    : new RegExp(`^# >>> ${PREPARE_MARKER} taskId=${escapePrepareKey(taskId)} runId=${escapePrepareKey(runId)}$`);
  let removed = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const match = begin.exec(lines[index]);
    if (!match) {
      kept.push(lines[index]);
      continue;
    }
    // Exact mode has no capture group: the matched run id is the literal one passed in.
    const blockRunId = match[1] ?? runId;
    const end = `# <<< ${PREPARE_MARKER} taskId=${taskId} runId=${blockRunId}`;
    const close = lines.indexOf(end, index + 1);
    if (close === -1) throw new Error(`unclosed ${PREPARE_MARKER} exclusion block for ${taskId}/${blockRunId} in ${file}`);
    log(`CLEANUP: removed prepare exclusion block taskId=${taskId} runId=${blockRunId} from ${file}`);
    index = close;
    removed += 1;
  }
  if (removed) {
    fs.writeFileSync(file, kept.join(text.includes('\r\n') ? '\r\n' : '\n'), 'utf8');
    log(`CLEANUP: removed ${removed} prepare exclusion block(s) for ${taskId} from ${file}`);
  }
  return { file, removed };
}

/**
 * One call for the new worktree-prepare phase: base SHA, idempotent acquisition, dependency link,
 * dependency-tree check, SHA stamp and exclusions. Returns { mode, baseSha } for the caller.
 */
// Timeout for the repo-owned .taskflow/setup.sh dependency setup (default 600 s). Cache reuse
// (--prefer-offline, pnpm store, ~/.pub-cache) is the script's own concern, not enforced here.
export const SETUP_TIMEOUT_MS = 600_000;
// On Windows a bare "bash" can resolve to System32\bash.exe (WSL), which dies before
// reading the script when the default distro disk is locked. Prefer Git Bash explicitly.
const WIN_BASH_CANDIDATES = [
  'C:/Program Files/Git/usr/bin/bash.exe',
  'C:/Program Files (x86)/Git/usr/bin/bash.exe',
];
function resolveBash(tool) {
  if (tool !== 'bash' || process.platform !== 'win32') return tool;
  const gitBash = WIN_BASH_CANDIDATES.find((p) => fs.existsSync(p));
  return gitBash ?? tool;
}
// Host-spawned campaign processes can carry a PATH without the Git Bash bin dirs (run mxoevavj):
// bash itself resolves through the absolute probe above, but coreutils inside the script (`mkdir`,
// line 3 of the fixture) then exit 127. Prepend the resolved Git root's bin dirs so the script's own
// command lookup is PATH-independent; an unresolved bare `bash` (no Git install) keeps ambient env.
function runToolEnv(bin) {
  if (process.platform !== 'win32' || !bin.includes('/')) return undefined;
  const root = path.resolve(path.dirname(bin), '..', '..');
  const extra = [path.join(root, 'usr', 'bin'), path.join(root, 'mingw64', 'bin')];
  return { ...process.env, PATH: [...extra, process.env.PATH].filter(Boolean).join(';') };
}
// Exported for reuse: epic-prepare.mjs (RESUME dependency repair) runs the repo setup.sh through
// the same Git-Bash resolution and PATH hardening instead of keeping a second spawn site.
export const defaultRunTool = (tool, args, cwd, timeoutMs) => {
  const bin = resolveBash(tool);
  return spawnSync(bin, args, {
    cwd, encoding: 'utf8', shell: process.platform === 'win32' && bin === tool, windowsHide: true, timeout: timeoutMs,
    env: runToolEnv(bin),
  });
};

export function acquireWorkspacePhase({ repo, worktree, branch, head, taskId = 'leaf', runId = 'unknown-run', resumeRunId, blockerDir = process.env.TF_MVP_BLOCKER_DIR, git = spawnGit, sleep, onAcquired, log = () => {} }) {
  if (!repo || !worktree || !branch) throw new Error('prepareWorkspace: repo, worktree and branch are required');
  const run = (cwd, args) => {
    const result = git(cwd, args);
    if (result.error) throw new Error(`git ${args.join(' ')} timed out or failed in ${cwd}: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${(result.stderr || '').trim()}`);
    return result;
  };
  const baseSha = head || run(repo, ['rev-parse', 'HEAD']).stdout.trim();
  if (!baseSha) throw new Error('prepareWorkspace: could not resolve base HEAD');
  const outcome = acquireWorkspace({ repo, worktree, branch, head: baseSha, taskId, runId, resumeRunId, git, sleep, log });
  // Report ownership immediately: a later fatal step in prepare must still release a worktree
  // this run created, while a reused worktree keeps its unsaved work (pi-agile-y0x.1).
  if (onAcquired) onAcquired(outcome.mode);
  return { mode: outcome.mode, baseSha };
}

export function finishWorkspace({ repo, worktree, baseSha, taskId = 'leaf', runId = 'unknown-run', blockerDir = process.env.TF_MVP_BLOCKER_DIR, git = spawnGit, runTool = defaultRunTool, log = () => {} }) {
  // Dependency setup is repo-owned: the repository declares .taskflow/setup.sh and we run it in the
  // worktree. No hardcoded per-ecosystem branches; cache reuse (--prefer-offline, pnpm store, pub-cache)
  // is the script's own concern. Absent file => skip (the campaign-start gate enforces presence).
  const setupScript = path.join(worktree, '.taskflow', 'setup.sh');
  if (!fs.existsSync(setupScript)) {
    log('PREFLIGHT: no .taskflow/setup.sh in the worktree; dependency setup skipped');
  } else {
    const result = runTool('bash', [setupScript], worktree, SETUP_TIMEOUT_MS);
    if (result.error) throw new Error(`prepareWorkspace: could not run .taskflow/setup.sh in ${worktree}: ${result.error.message}`);
    if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].map((part) => String(part ?? '').trim()).filter(Boolean).join('\n');
    throw new Error(`prepareWorkspace: .taskflow/setup.sh failed in ${worktree} (exit ${result.status})${detail ? `:\n${detail}` : ' with no output; the script exited non-zero silently'}`);
  }
    log('PREFLIGHT: ran repo .taskflow/setup.sh in the worktree');
  }
  const tree = checkDependencyTree({ repo, worktree, log });
  if (tree.status === 'failed') throw new Error(tree.message);
  if (tree.status === 'skipped') log(tree.message);
  const metadata = path.join(worktree, '.taskflow-mvp');
  fs.mkdirSync(metadata, { recursive: true });
  fs.writeFileSync(path.join(metadata, 'base-sha.txt'), `${baseSha}\n`, 'utf8');
  writePrepareExclusions({ repo, worktree, blockerDir, taskId, runId, git, log });
}

// Composition kept for direct callers (tests, legacy preflight main): acquire then finish.
export function prepareWorkspace(params) {
  const acquired = acquireWorkspacePhase(params);
  finishWorkspace({ ...params, baseSha: acquired.baseSha });
  return acquired;
}

const fail = (message) => { console.error(message); process.exit(1); };
const { TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: branch, TF_MVP_TASK_ID: taskId, TF_MVP_ACCEPTANCE_FILE: acceptance, TF_MVP_CRITERIA_FILE: criteria } = process.env;
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

function main() {
if (![repo, worktree, branch, taskId, acceptance, criteria].every(Boolean)) fail('Missing required TF_MVP_* environment variable');
const run = (cwd, args) => spawnGit(cwd, args, 30_000);
// The orchestrator's br create/update auto-stage .beads/** and the dolt-server rewrites it late
// (pi-agile-2wq, pi-agile-czm): normalize that through the one boundary BEFORE the clean check.
// The check itself stays a full `git status --porcelain` — a blanket allowlist that excludes
// .beads would hide real changes outside it, so exclusion is never an option.
try {
  normalizeAfterBrWrite(repo);
} catch (error) {
  fail(`br boundary: ${error.message}`);
}
const clean = run(repo, ['status', '--porcelain']);
if (clean.error) fail(`git status timed out or failed: ${clean.error.message}`);
if (clean.status !== 0) fail(`git status failed with exit ${clean.status}: ${(clean.stderr || '').trim()}`);
if (clean.stdout.trim()) fail('Base repo must be clean');
for (const [label, file] of [['taskId', taskId], ['acceptanceFile', acceptance], ['criteriaFile', criteria]]) {
  if (label === 'taskId') {
    // Every br invocation goes through the boundary (pi-agile-y0x.2): validation, the success
    // line and write normalization live there; a read only needs the parsed stdout.
    let stdout;
    try {
      stdout = runBr(['show', file, '--json'], { repo, normalize: false }).stdout;
    } catch (error) {
      if (error instanceof BrBoundaryError && error.code === 'BR_EXIT') fail(`Task does not exist: ${file}`);
      fail(`br show failed: ${error.message}`);
    }
    let task;
    try { task = JSON.parse(stdout); } catch { fail('Could not parse br task JSON'); }
    // br show --json returns the issue with a description and NO Files field (the old
    // task.Files lookup was dead code): parse the Files:/Файлы: field through the SAME parser
    // the campaign launch uses (pi-agile-7c6.1), so drift compares like with like.
    const shown = Array.isArray(task) ? task[0] : task;
    const filesValue = codeFields(String(shown?.description ?? '')).filesHint;
    const drift = checkFilesHint(filesValue, process.env.TF_MVP_FILES_HINT);
    if (drift.skipped) console.log(drift.message);
    // Files is now an optional planning hint, not a hard fence: br additions are informational.
    if (drift.added.length) console.warn(`filesHint drift: br added ${drift.added.join(', ')}; informational only`);
    if (drift.removed.length) console.warn(`filesHint drift: br removed ${drift.removed.join(', ')}; informational only`);
  } else if (!fs.existsSync(file)) fail(`${label} does not exist: ${file}`);
}
// The workspace boundary owns every worktree/branch mutation (pi-agile-y0x.1). The new
// worktree-prepare phase and legacy preflight now share one acquisition block; a fatal step AFTER
// acquisition releases only what THIS run created, never a reused worktree with unsaved work.
let created = false;
try {
  prepareWorkspace({
    repo, worktree, branch,
    taskId, runId: process.env.TF_MVP_RUN_ID || 'unknown-run',
    resumeRunId: process.env.TF_MVP_RESUME_RUN_ID || '',
    onAcquired: (mode) => { created = mode === 'created'; },
    log: (message) => console.log(message),
  });
  const metadata = path.join(worktree, '.taskflow-mvp');
  const acceptanceText = fs.readFileSync(acceptance, 'utf8');
  const ownerBlocked = parseOwnerBlocked(acceptanceText);
  fs.writeFileSync(path.join(metadata, 'owner-blocked.json'), `${JSON.stringify(ownerBlocked, null, 2)}\n`, 'utf8');
  console.log('PREFLIGHT OK');
} catch (error) {
  if (created) {
    try { releaseWorkspace({ repo, worktree, branch }); }
    catch (releaseError) { console.error(`PREFLIGHT: workspace release after the fatal step failed: ${releaseError.message}`); }
  }
  fail(error.message);
}
}
