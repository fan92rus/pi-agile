import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const WAIT_MS = 5 * 60 * 1000;
const STALE_MS = 10 * 60 * 1000;
const GRACE_MS = 5000;
const OWNER_FILE = 'owner.json';

const LOCK_WAIT_MS_ENV = 'TF_MVP_TEST_LOCK_WAIT_MS';
export const DEFAULT_LOCK_WAIT_MS = 600000;

/**
 * The one parser for TF_MVP_TEST_LOCK_WAIT_MS, shared by merge.mjs and gates.mjs
 * (audit 2026-12-04, leaf pi-agile-7c6.2). Both scripts used `Number(env || 600000)`:
 * 'abc' became a NaN deadline and '-1' a deadline in the past, and withLock compared
 * `Date.now() > NaN` forever, so the phase template killed the window mid-merge —
 * skipping the operator-stash restore and orphaning the merge lock. NaN, zero,
 * negative, fractional and overflow values fail here at phase start with an error
 * naming the variable and the bad value.
 */
export function parseLockWaitMs(raw) {
  if (raw === undefined || raw === '') return DEFAULT_LOCK_WAIT_MS;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${LOCK_WAIT_MS_ENV} must be a positive integer (milliseconds); got: ${String(raw)}`);
  }
  return value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function removeLock(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

function evictStale(dir) {
  // Rename first: only one waiter can win, so no waiter can delete a lock
  // that another process acquired after the stale owner was observed.
  const stalePath = `${dir}.stale-${Date.now()}-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(dir, stalePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
  removeLock(stalePath);
  return true;
}

function ownerAlive(dir) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8');
  } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : null;
  }
  try {
    const owner = JSON.parse(raw);
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) return false;
    try {
      process.kill(owner.pid, 0);
      return true;
    } catch (error) {
      return error?.code === 'EPERM';
    }
  } catch {
    return null;
  }
}

/**
 * Re-entrancy guard. A lock holder can start a nested run that asks for the same lock: the ic2
 * campaign's `gates` phase holds the suite lock, and inside that suite a test launches a campaign
 * whose leaf runs `gates` again (2026-12-01 — it waited the full 30-minute budget and stalled the
 * campaign). The holder publishes its token in the env var named by `ownerEnv`; a descendant that
 * sees the same token in the current owner file is already inside the critical section and must
 * proceed instead of waiting for itself.
 */
function inheritedOwner(dir, ownerEnv) {
  const token = ownerEnv ? process.env[ownerEnv] : '';
  if (!token) return '';
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8'));
    return owner?.token === token ? token : '';
  } catch {
    return '';
  }
}

export function releaseLock(lockPath, token) {
  const dir = path.resolve(String(lockPath));
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(dir, OWNER_FILE), 'utf8'));
    if (owner.token !== token) return false;
  } catch {
    // Without a readable owner file we cannot prove ownership; leave the
    // directory for stale eviction instead of deleting another owner's lock.
    return false;
  }
  removeLock(dir);
  return true;
}

/**
 * Serialize phases that touch the shared base repository. The lock is a
 * directory so acquisition is atomic on Windows and POSIX.
 */
export async function withLock(lockPath, fn, options = {}) {
  // The wait budget is validated at the boundary (audit 2026-12-04): a NaN deadline made
  // `Date.now() > deadline` false forever, so an unvalidated waitMs spun until the phase
  // template killed it. A non-positive-integer waitMs is a caller bug and fails here.
  const waitMs = options.waitMs ?? WAIT_MS;
  if (!Number.isSafeInteger(waitMs) || waitMs <= 0) {
    throw new Error(`withLock waitMs must be a positive integer (milliseconds); got: ${String(waitMs)}`);
  }
  if (!lockPath) return fn();
  const dir = path.resolve(String(lockPath));
  const ownerEnv = options.ownerEnv;
  if (inheritedOwner(dir, ownerEnv)) return fn();
  const staleMs = options.staleMs ?? STALE_MS;
  const graceMs = options.graceMs ?? GRACE_MS;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const deadline = Date.now() + waitMs;
  let token = '';
  while (true) {
    try {
      fs.mkdirSync(dir);
      token = randomUUID();
      fs.writeFileSync(path.join(dir, OWNER_FILE), `${JSON.stringify({ pid: process.pid, createdAt: Date.now(), token })}\n`, 'utf8');
      // Publish the token before running fn, so children spawned inside the critical
      // section inherit it and their nested runs recognise the lock as their own.
      if (ownerEnv) process.env[ownerEnv] = token;
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const alive = ownerAlive(dir);
      let age = 0;
      try { age = Date.now() - fs.statSync(dir).mtimeMs; } catch { age = STALE_MS; }
      // A live owner must never be evicted, no matter how long the phase runs.
      // A dead owner can be evicted right away: no live phase holds the lock.
      if (alive === false && age > graceMs) {
        evictStale(dir);
        continue;
      }
      // A missing owner file is only a problem if it never appeared; wait for
      // the stale timeout so a just-created lock is not stolen.
      if (alive === 'missing' && age > staleMs) {
        evictStale(dir);
        continue;
      }
      // An unreadable owner file is never evicted: another live owner may
      // have it open. `missing` is handled above only after the stale timeout.
      if (alive === null) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for merge lock: ${dir}`);
        await sleep(100);
        continue;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for merge lock: ${dir}`);
      await sleep(100);
    }
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseLock(dir, token);
    if (ownerEnv && process.env[ownerEnv] === token) delete process.env[ownerEnv];
  };
  // Scripts in this pilot call process.exit directly; an exit handler is the
  // only way to release the lock on both success and failure paths.
  process.on('exit', release);
  try {
    return await fn();
  } finally {
    release();
    process.off('exit', release);
  }
}
