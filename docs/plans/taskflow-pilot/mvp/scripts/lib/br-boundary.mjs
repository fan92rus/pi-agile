// The one boundary for every br mutation the pi-agile scripts make.
//
// Three 2026-12-04 failures are one design gap (pi-agile-y0x epic): br state lives OUTSIDE the
// campaign's own flow — the orchestrator's br create/update auto-stage .beads/issues.jsonl and
// preflight's clean check then kills the leaf (pi-agile-2wq); the dolt-server rewrites the same
// file AFTER a manual commit, so the next run dies again (pi-agile-czm); and br prints 'Updated'
// while erasing a description when the text meant to fill it was empty (pi-agile-1yg). Each
// script used to patch its own copy of that problem. Now one module owns it:
//
//   - validate: an empty --description or a missing/empty --description-file is refused unless the
//     caller passes --allow-empty-description explicitly. The flag is consumed here and is
//     never forwarded to br (br would reject an unknown flag).
//   - normalize: after a br write, wait for `git status` to stabilize, commit ONLY .beads/**
//     when the dirt set holds a .beads change, re-check, and retry up to 3 rounds for the
//     dolt-server late write. The dirt guard diffs against a pre-write snapshot (runBr captures
//     it right before spawning br): only paths NEWLY introduced inside the write window fail,
//     so a parallel session's pre-existing WIP never blocks a healthy leaf close. A blanket
//     `:(exclude).beads` allowlist in the clean check would hide real changes, so exclusion is
//     never an option.
//
// Reads (br show/list/...) skip normalization; every other action is treated as a write.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Every failure that crosses the boundary carries a stable code for callers to branch on. */
export class BrBoundaryError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'BrBoundaryError';
    this.code = code;
    Object.assign(this, extra);
  }
}

// Actions that never write state. Everything else is treated as a write and normalized.
const READ_ACTIONS = new Set(['show', 'list', 'ls', 'query', 'search', 'stats', 'info', 'where']);
// Actions whose first positional argument names an issue (the success line reports it as target).
const TARGET_ACTIONS = new Set(['update', 'close', 'reopen', 'edit', 'delete', 'show', 'sync']);
const ALLOW_EMPTY_FLAG = '--allow-empty-description';
const DEFAULT_READ_TIMEOUT_MS = 30_000;
const DEFAULT_WRITE_TIMEOUT_MS = 120_000;
// Read actions retain timeoutMs = 30_000; all actions pass the effective timeout as timeout: timeoutMs.

/** Parse TF_MVP_BR_BIN the way every phase script always has: whitespace split, quotes stripped. */
export function parseBrCommand(env = process.env) {
  const raw = env.TF_MVP_BR_BIN || 'br';
  return (raw.match(/"[^"]*"|'[^']*'|\S+/g) || ['br']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
}

// Synchronous sleep without spawning a process: Atomics.wait is allowed on Node's main thread.
const sleepSync = (ms) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Full `git status --porcelain=v1 -z` parsed into path names.
 * -z keeps every record's two status columns intact: the line-based parser that ran here once
 * took trimmed output and slice(3), eating the leading dot of ' M .beads/issues.jsonl' and
 * failing the leaf's own merge gate (eax.5).
 */
export function statusPaths(repo, options = {}) {
  // -uall (diff-audit-r8 R8-01): without it git collapses an entirely-untracked subtree to one
  // '.pi/' entry and the ancestor-branch exemption would swallow real dirt inside it.
  const r = spawnSync('git', ['status', '--porcelain=v1', '-z', '-uall'], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: options.timeoutMs ?? 30_000 });
  if (r.error) throw new BrBoundaryError(`git status failed to start: ${r.error.message}`, 'GIT_FAILED');
  if (r.status !== 0) throw new BrBoundaryError(`git status exited ${r.status}: ${(r.stderr || r.stdout || '').trim()}`, 'GIT_FAILED');
  return r.stdout.split('\0').filter(Boolean).map((record) => record.slice(3));
}

/** True for br-owned paths: .beads itself or anything under it. */
const isBeadsEntry = (entry) => {
  const normalized = String(entry).replaceAll('\\', '/');
  return normalized === '.beads' || normalized.startsWith('.beads/');
};

/** Partition dirt into br-owned (.beads/**) and everything else. */
export function splitBeadsDirt(paths) {
  const beads = [];
  const other = [];
  for (const entry of paths) (isBeadsEntry(entry) ? beads : other).push(entry);
  return { beads, other };
}

/**
 * Refuse the pi-agile-1yg shape of accident: a mutation whose description/body text is empty
 * because an upstream step produced nothing. Only an explicit --allow-empty-description
 * (already consumed by runBr) or the allowEmptyDescription option gets past.
 */
export function validateBrMutationArgs(args, { repo = process.cwd(), action = 'invocation', allowEmptyDescription = false } = {}) {
  if (allowEmptyDescription) return;
  const refuse = (message) => {
    throw new BrBoundaryError(`br ${action} refused: ${message} (pass ${ALLOW_EMPTY_FLAG} explicitly to allow it)`, 'REFUSED_EMPTY');
  };
  const checkBodyFile = (value) => {
    if (value === undefined || String(value).trim() === '') refuse('--description-file path is empty');
    const file = path.resolve(repo, String(value));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse(`--description-file ${value} does not exist`);
    if (fs.statSync(file).size === 0 || fs.readFileSync(file, 'utf8').trim() === '') refuse(`--description-file ${value} is empty`);
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i]);
    if (arg === '--description') {
      const value = args[i + 1];
      if (value === undefined || String(value).trim() === '') refuse('--description is empty');
    } else if (arg.startsWith('--description=')) {
      if (arg.slice('--description='.length).trim() === '') refuse('--description is empty');
    } else if (arg === '--description-file') {
      checkBodyFile(args[i + 1]);
    } else if (arg.startsWith('--description-file=')) {
      checkBodyFile(arg.slice('--description-file='.length));
    }
  }
}

/**
 * Poll `git status` until the set of dirty paths stops changing (dolt-server may rewrite
 * .beads/** after the br process exits), bounded by maxWaitMs. Returns the last observed set.
 */
export function waitForQuiescence(repo, options = {}) {
  const { intervalMs = 250, stableRounds = 3, maxWaitMs = 5_000, sleep = sleepSync } = options;
  const started = Date.now();
  let previous = null;
  let stable = 0;
  for (;;) {
    const paths = statusPaths(repo);
    const same = previous !== null && paths.length === previous.length && paths.every((entry, index) => entry === previous[index]);
    if (same) {
      stable += 1;
      if (stable >= stableRounds - 1) return paths;
    } else {
      stable = 0;
      previous = paths;
    }
    if (Date.now() - started >= maxWaitMs) return paths;
    sleep(intervalMs);
  }
}

function commitBeads(repo, message) {
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    if (r.error) throw new BrBoundaryError(`git ${args[0]} failed to start: ${r.error.message}`, 'GIT_FAILED');
    if (r.status !== 0) throw new BrBoundaryError(`git ${args[0]} exited ${r.status}: ${(r.stderr || r.stdout || '').trim()}`, 'GIT_FAILED');
    return r.stdout.trim();
  };
  // Stage everything under .beads (modified, deleted, new) and commit. Unrelated dirt can never
  // ride along: the pathspec is .beads-only, and the retry loop reaches this point only when the
  // commit-decision set holds a .beads change — pre-write snapshot paths outside .beads are
  // excluded from the decision, and any NEW non-.beads path already failed the guard this round.
  git(['add', '-A', '--', '.beads']);
  git(['commit', '-m', message]);
  return git(['rev-parse', 'HEAD']);
}

/**
 * The post-write contract (acceptance pi-agile-y0x.2 (2)): wait for git status to stabilize,
 * commit ONLY .beads/** when the dirt set holds a .beads change, re-check, and retry up to
 * maxAttempts rounds for the dolt-server late write. Unrelated dirt fails naming those paths
 * (code UNRELATED_DIRT, with the paths on error.paths); dirt that survives every round fails
 * with code UNSTABLE. Returns { commits, attempts } — commits are the new commit shas, in order.
 *
 * baselinePaths (optional, default empty) is the pre-write snapshot: paths dirty BEFORE the
 * write (parallel sessions' WIP, audit dirs) are never blamed on this br write — they are
 * excluded from the dirt guard, from the retry loop's commit decision and from the UNSTABLE
 * naming (.beads stays committable and stays UNSTABLE-visible: the boundary owns it). Empty
 * keeps the absolute guard: every dirty path outside .beads fails, exactly as before.
 */
export function normalizeAfterBrWrite(repo, options = {}) {
  const {
    maxAttempts = 3,
    intervalMs = 250,
    stableRounds = 3,
    maxWaitMs = 5_000,
    message = 'chore(br): commit br state',
    sleep = sleepSync,
    // Paths the caller owns and never commits here (taskflow bookkeeping such as
    // .pi/taskflows/** is written by live runs; treating it as UNRELATED_DIRT fails a
    // healthy leaf close on infrastructure noise).
    ignoredPrefixes = [],
    // Pre-write snapshot (runBr captures `git status` right before spawning br): dirt that
    // already existed when the write started is not this write's to answer for. Empty/absent =
    // the absolute guard (direct callers keep today's semantics).
    baselinePaths = [],
  } = options;
  const quiescence = { intervalMs, stableRounds, maxWaitMs, sleep };
  const commits = [];
  // Snapshot membership, normalized the way splitBeadsDirt normalizes (git reports /, callers
  // may pass \). Empty baseline -> nothing is a snapshot path -> absolute guard semantics.
  const baseline = new Set(baselinePaths.map((entry) => String(entry).replaceAll('\\', '/')));
  const fromBaseline = (entry) => baseline.has(String(entry).replaceAll('\\', '/'));
  const notIgnored = (entry) => {
    const normalized = String(entry).replaceAll('\\', '/');
    return !ignoredPrefixes.some((prefix) => {
      const p = String(prefix).replaceAll('\\', '/');
      if (normalized === p || normalized.startsWith(p.endsWith('/') ? p : `${p}/`)) return true;
      // git porcelain collapses untracked subtrees to their parent ('.pi/'): an entry that is
      // itself an ANCESTOR of an ignored prefix is bookkeeping too.
      const dir = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
      return dir !== '' && p.startsWith(`${dir}/`);
    });
  };
  const assertNoUnrelatedDirt = (paths) => {
    const { other } = splitBeadsDirt(paths.filter(notIgnored));
    // Diff semantics: only paths the write window itself introduced fail the guard; snapshot
    // paths were dirt before the write and stay their owner's problem.
    const offenders = other.filter((entry) => !fromBaseline(entry));
    if (offenders.length) throw new BrBoundaryError(`unrelated repository dirt around br write: ${offenders.join(', ')}`, 'UNRELATED_DIRT', { paths: offenders });
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const paths = waitForQuiescence(repo, quiescence).filter(notIgnored);
    assertNoUnrelatedDirt(paths);
    // Commit decision: snapshot paths trigger no commit and do not block termination, but .beads
    // stays committable even when the snapshot already held it — the trigger stays .beads-driven.
    // With an empty baseline this is exactly the old `if (!paths.length) return`.
    const committable = paths.filter((entry) => isBeadsEntry(entry) || !fromBaseline(entry));
    if (!committable.length) return { commits, attempts: attempt };
    commits.push(commitBeads(repo, message));
  }
  const final = waitForQuiescence(repo, quiescence);
  assertNoUnrelatedDirt(final);
  // UNSTABLE names only what this write window failed to settle: snapshot-derived non-.beads
  // paths are tolerated (they were dirt before the write); .beads paths always count.
  const unsettled = final.filter((entry) => isBeadsEntry(entry) || !fromBaseline(entry));
  if (unsettled.length) {
    throw new BrBoundaryError(`br state kept changing after ${maxAttempts} commits; the dolt-server late write did not settle: ${unsettled.join(', ')}`, 'UNSTABLE', { paths: unsettled });
  }
  return { commits, attempts: maxAttempts + 1 };
}

/** runBr's normalization options: the caller's object plus the write-window pre-write baseline.
 * A caller-supplied baselinePaths is UNIONED with the snapshot — extra pre-write dirt is still
 * pre-write dirt, so the union only widens what the guard tolerates, never narrows it. */
function withSnapshotBaseline(options, snapshot) {
  return { ...options, baselinePaths: [...(options.baselinePaths ?? []), ...(snapshot ?? [])] };
}

/**
 * Run one br invocation through the boundary: validate the mutation arguments, spawn br, log
 * the action and target on success, then normalize the repository when the action writes.
 *
 * options: { repo, env, timeoutMs, allowEmptyDescription, normalize, log }
 *   normalize: undefined = auto (write actions normalize, reads do not); false = never;
 *   true = always; object = normalizeAfterBrWrite options (implies normalize).
 * Returns the spawn result (plus a `normalization` property when it normalized).
 *
 * A normalizing write snapshots `git status` right before spawning br and passes it as the dirt
 * guard's pre-write baseline (a caller-supplied baselinePaths is unioned with the snapshot, never
 * replaced). Reads and normalize:false writes take no snapshot and keep their prior behavior.
 */
export function runBr(args, options = {}) {
  const {
    repo = process.cwd(),
    env = process.env,
    timeoutMs,
    allowEmptyDescription = false,
    normalize,
    log = (line) => console.log(line),
  } = options;
  if (!Array.isArray(args) || args.length === 0) throw new BrBoundaryError('br invocation has no action', 'USAGE');
  const filtered = [];
  let allowEmpty = allowEmptyDescription;
  for (const arg of args) {
    if (arg === ALLOW_EMPTY_FLAG) { allowEmpty = true; continue; }
    filtered.push(arg);
  }
  const action = filtered.find((arg) => !String(arg).startsWith('-'));
  if (!action) throw new BrBoundaryError('br invocation has no action', 'USAGE');
  validateBrMutationArgs(filtered, { repo, action, allowEmptyDescription: allowEmpty });
  const actionIndex = filtered.findIndex((arg) => !String(arg).startsWith('-'));
  const next = filtered[actionIndex + 1];
  const target = TARGET_ACTIONS.has(action) && next !== undefined && !String(next).startsWith('-') ? next : undefined;
  const effectiveTimeoutMs = timeoutMs ?? (READ_ACTIONS.has(action) ? DEFAULT_READ_TIMEOUT_MS : DEFAULT_WRITE_TIMEOUT_MS);
  const brCmd = parseBrCommand(env);
  // Pre-write snapshot for the diff guard (br-owner-unrelated-dirt-diff): dirt that exists right
  // before the spawn belongs to whoever put it there first (parallel sessions, audit dirs), not
  // to this br write. Taken only when the action will normalize; a git failure here propagates
  // before any state change, so the write never runs blind.
  const willNormalize = normalize === undefined ? !READ_ACTIONS.has(action) : Boolean(normalize);
  const preWriteSnapshot = willNormalize ? statusPaths(repo) : null;
  const result = spawnSync(brCmd[0], [...brCmd.slice(1), ...filtered], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: effectiveTimeoutMs });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT' && action === 'close' && target) {
      let observedState = 'unavailable';
      let verifiedClosed = false;
      try {
        waitForQuiescence(repo);
        const records = fs.readFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
        const issue = records.find((record) => String(record.id) === String(target));
        observedState = issue?.status ?? 'target not found';
        verifiedClosed = String(issue?.status).toLowerCase() === 'closed';
      } catch (error) {
        observedState = `unavailable: ${error.message}`;
      }
      if (!verifiedClosed) {
        throw new BrBoundaryError(`br ${action} timed out after ${effectiveTimeoutMs}ms; observed state: ${observedState}; original error: ${result.error.message}`, 'BR_TIMEOUT');
      }
      log(`BR OK (verified after timeout): close ${target}`);
      const shouldNormalize = normalize === undefined ? !READ_ACTIONS.has(action) : Boolean(normalize);
      if (!shouldNormalize) return { ...result, timeoutVerified: true };
      const normalizeOptions = normalize !== null && typeof normalize === 'object' ? normalize : {};
      return { ...result, timeoutVerified: true, normalization: normalizeAfterBrWrite(repo, withSnapshotBaseline(normalizeOptions, preWriteSnapshot)) };
    }
    if (result.error.code === 'ETIMEDOUT') throw new BrBoundaryError(`br ${action} timed out after ${effectiveTimeoutMs}ms: ${result.error.message}`, 'BR_TIMEOUT');
    throw new BrBoundaryError(`br ${action} failed to start: ${result.error.message}`, 'SPAWN_FAILED');
  }
  if (result.status !== 0) {
    throw new BrBoundaryError(`br ${action} exited ${result.status}: ${(result.stderr || result.stdout || '').trim()}`, 'BR_EXIT');
  }
  log(`BR OK: ${action}${target ? ` ${target}` : ''}`);
  const shouldNormalize = normalize === undefined ? !READ_ACTIONS.has(action) : Boolean(normalize);
  if (!shouldNormalize) return result;
  const normalizeOptions = normalize !== null && typeof normalize === 'object' ? normalize : {};
  return { ...result, normalization: normalizeAfterBrWrite(repo, withSnapshotBaseline(normalizeOptions, preWriteSnapshot)) };
}