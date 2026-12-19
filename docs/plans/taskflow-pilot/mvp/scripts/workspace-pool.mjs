// workspace-pool.mjs — shared workspace pool primitives (openspec change shared-workspace-pool).
// A repository owns one pool root `<parent>/pi-agile-pool-<repoHash12>` (the parent ladder is the
// campaign worktree-root ladder; the key is derived on the TypeScript side, see
// extensions/pi-agile/workspace-pool.ts) holding prepared worktree slots `slot-00..slot-NN`.
// Epic-campaign leaves lease a slot at launch and the slot path is baked into the def as
// worktreeCwd; the runtime boundary (preflight.mjs acquireWorkspace / cleanup.mjs release) owns
// every git mutation, this module owns the pool state: lease records, quarantine, growth,
// release bookkeeping and the repository-declared dependency cache.
//
// The prefix `pi-agile-pool-` is deliberately NOT `pi-agile-worktrees-`: prune-worktrees.mjs
// discovers convention roots by that exact prefix, so pruning never scans a pool root.
//
// Lease record shape (one JSON file per slot under <poolRoot>/leases/<slot>.json):
//   { leaf, pid, campaign, acquiredAt, state: 'leased'|'released', releasedAt,
//     baseSha, quarantined, quarantineReason, touchedAt }
// `pid` is the process that minted/reclaimed the lease (the launching Pi session — the detached
// runner pid is unknown at mint time): a dead pid reclaims the slot, a live pid keeps it (an aged
// live-owner lease is quarantined, never handed to another leaf). `baseSha` is the sha the slot
// was left at by release; the next acquisition compares the slot HEAD against it and quarantines
// on drift (unmerged work is a leftover of a leaf that should have been merged — no salvage).

import fs from 'node:fs';
import path from 'node:path';

export const POOL_PREFIX = 'pi-agile-pool-';
const SLOT_NAME_RE = /^slot-\d{2,}$/;
const POOL_ROOT_NAME_RE = /^pi-agile-pool-[0-9a-f]{12}$/;

/** Baked-value shape guard: an ABSOLUTE path ending in <poolRoot>/slot-NN (slash-normalized).
 *  The campaign builder refuses any leafWorktrees value that does not match — a leaf is never
 *  given a worktree path outside the pool. */
export const POOL_SLOT_PATH_RE = /^(?:[A-Za-z]:)?\/(?:[^/\\]+\/)*pi-agile-pool-[0-9a-f]{12}\/slot-\d+$/;

/** Structural detection: <anything>/pi-agile-pool-<12hex>/slot-NN. No repo-key derivation —
 *  the runtime only needs to know whether a path IS a pool slot, not which repository owns it. */
export function isPoolSlotPath(candidate) {
  if (!candidate) return false;
  const parts = String(candidate).split(/[\\/]+/).filter(Boolean);
  return SLOT_NAME_RE.test(parts.at(-1) ?? '') && POOL_ROOT_NAME_RE.test(parts.at(-2) ?? '');
}

/** The pool root a slot lives in: the slot's parent directory. */
export function poolRootFor(slotPath) {
  return path.resolve(path.dirname(slotPath));
}

const leasesDirFor = (root) => path.join(root, 'leases');
const leasePathFor = (root, slot) => path.join(leasesDirFor(root), `${slot}.json`);
const slotIndexOf = (slot) => Number(slot.slice('slot-'.length));

/** Slot names under root: the union of slot DIRECTORIES and slot lease RECORDS, numerically
 *  sorted ('slot-00' first). A record without a directory is still a pool slot (the directory is
 *  recreated at acquisition — "destroy and recreate at the same path"); a missing root yields []. */
export function listSlotNames(root) {
  const names = new Set();
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && SLOT_NAME_RE.test(entry.name)) names.add(entry.name);
    }
  } catch { /* missing root: no directory slots */ }
  try {
    for (const file of fs.readdirSync(leasesDirFor(root))) {
      const match = /^(slot-\d{2,})\.json$/.exec(file);
      if (match) names.add(match[1]);
    }
  } catch { /* missing leases dir: directory slots only */ }
  return [...names].sort((a, b) => slotIndexOf(a) - slotIndexOf(b));
}

/** The next slot index: max existing (directory or record) + 1, zero-padded to two digits.
 *  Empty pool -> slot-00. */
export function nextSlotName(root) {
  const slots = listSlotNames(root);
  const next = slots.length ? slotIndexOf(slots.at(-1)) + 1 : 0;
  return `slot-${String(next).padStart(2, '0')}`;
}

function baseRecord(overrides = {}) {
  return {
    leaf: null, pid: 0, campaign: null, acquiredAt: null,
    state: 'released', releasedAt: null, baseSha: null,
    quarantined: false, quarantineReason: null, touchedAt: null,
    ...overrides,
  };
}

/** { record } for a readable lease, { record: null } for an absent one, { record: null, error }
 *  for a corrupt one — a corrupt record is state that cannot be attributed and the caller
 *  quarantines the slot instead of handing it out. */
export function readLeaseRecord(root, slot) {
  let text;
  try { text = fs.readFileSync(leasePathFor(root, slot), 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return { record: null };
    return { record: null, error: error.message };
  }
  try { return { record: JSON.parse(text) }; } catch (error) {
    return { record: null, error: error.message };
  }
}

/** Atomic lease creation: O_EXCL, so two concurrent acquisitions of the same slot can never
 *  both win — the loser gets false and re-evaluates (or grows). */
export function mintLease(root, slot, { leaf, pid, campaign = null, now = Date.now() }) {
  fs.mkdirSync(leasesDirFor(root), { recursive: true });
  const record = baseRecord({ leaf, pid, campaign, acquiredAt: now, state: 'leased', touchedAt: now });
  try {
    const handle = fs.openSync(leasePathFor(root, slot), 'wx');
    try { fs.writeFileSync(handle, `${JSON.stringify(record, null, 2)}\n`, 'utf8'); } finally { fs.closeSync(handle); }
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

/** Merge-patch update of a lease record (absent record -> patched base record). */
export function updateLeaseRecord(root, slot, patch) {
  fs.mkdirSync(leasesDirFor(root), { recursive: true });
  const { record } = readLeaseRecord(root, slot);
  const merged = { ...baseRecord(), ...(record ?? {}), ...patch };
  fs.writeFileSync(leasePathFor(root, slot), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

export function deleteLeaseRecord(root, slot) {
  try { fs.rmSync(leasePathFor(root, slot), { force: true }); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

/** Quarantine marker: keys on the retention/anomaly REASON, never on the retention flag —
 *  a success retention must not quarantine. An update after quarantine does not un-quarantine;
 *  only a reclaim (dead-owner lease reassignment) clears the marker. */
export function markQuarantine(root, slot, reason) {
  const { record } = readLeaseRecord(root, slot);
  if (record) {
    return updateLeaseRecord(root, slot, { quarantined: true, quarantineReason: reason, touchedAt: Date.now() });
  }
  return updateLeaseRecord(root, slot, {
    quarantined: true, quarantineReason: reason,
    state: 'released', touchedAt: Date.now(),
  });
}

/** Release bookkeeping: the slot goes back to the pool (state released) with the sha it was
 *  left at — the anomaly baseline for the next acquisition. Tolerates an absent record
 *  (the same tolerance releaseWorkspace has: cleanup runs on fatal paths where an earlier
 *  step may have removed state already). The quarantine marker is preserved: release must
 *  never un-quarantine a diagnostic slot. */
export function releaseSlotRecord(root, slot, { baseSha = null, now = Date.now() } = {}) {
  return updateLeaseRecord(root, slot, { state: 'released', releasedAt: now, baseSha, touchedAt: now });
}

/** The dependency cache a repository declares (`.taskflow/depcache`, symmetric to setup.sh):
 *  one repo-relative path per line, `#` comments and blank lines ignored. Absent file -> []
 *  (the repository keeps nothing across release and pays the cold cost on every reuse). */
export function readDepcache(worktree) {
  let text;
  try { text = fs.readFileSync(path.join(worktree, '.taskflow', 'depcache'), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

/** Success-retention reasons (integration still pending) return the slot to the pool; every
 *  other retention reason (diagnostics, focus-failed) quarantines it. */
export function isSuccessRetentionReason(reason) {
  return typeof reason === 'string' && reason.startsWith('focus-success');
}

export function isProcessAlivePid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

export const POOL_LEASE_STALE_MS_DEFAULT = 8 * 60 * 60 * 1000;
export const POOL_IDLE_MS_DEFAULT = 168 * 60 * 60 * 1000; // 7 days (proposal)
export const POOL_IDLE_HOURS_DEFAULT = POOL_IDLE_MS_DEFAULT / 3_600_000;

/** Evaluate one slot for a requesting leaf: returns the lease record when the slot is taken
 *  (fresh mint, reuse of this leaf's lease, reclaim of a dead owner's lease, or takeover of a
 *  released slot), null when the slot must be skipped (held by a live owner, quarantined,
 *  corrupt-and-now-quarantined). */
function takeSlot(root, slot, { leaf, pid, campaign, now, staleMs, isProcessAlive, log }) {
  let { record, error } = readLeaseRecord(root, slot);
  if (error) {
    markQuarantine(root, slot, `corrupt-lease-record: ${error}`);
    log(`POOL: slot ${slot} quarantined (corrupt lease record: ${error})`);
    return null;
  }
  if (!record) {
    if (mintLease(root, slot, { leaf, pid, campaign, now })) return readLeaseRecord(root, slot).record;
    ({ record, error } = readLeaseRecord(root, slot));
    if (error || !record) return null;
  }
  if (record.quarantined) return null;
  if (record.state === 'released') {
    // A released slot serves the next campaign: takeover keeps baseSha (the anomaly baseline).
    log(`POOL: slot ${slot} re-leased (released by ${record.leaf ?? 'unknown'})`);
    return updateLeaseRecord(root, slot, { leaf, pid, campaign, acquiredAt: now, state: 'leased', releasedAt: null, touchedAt: now });
  }
  // state === 'leased'
  if (record.leaf === leaf) {
    // Idempotent re-lease: a resumed/relaunched launch reuses its own slot, never mints a second.
    return updateLeaseRecord(root, slot, { pid, campaign, acquiredAt: now, touchedAt: now });
  }
  if (!isProcessAlive(record.pid)) {
    log(`POOL: slot ${slot} reclaimed (dead owner pid ${record.pid}, leaf ${record.leaf})`);
    return updateLeaseRecord(root, slot, { leaf, pid, campaign, acquiredAt: now, state: 'leased', releasedAt: null, quarantined: false, quarantineReason: null, touchedAt: now });
  }
  if (now - (record.acquiredAt ?? 0) > staleMs) {
    markQuarantine(root, slot, `stale-lease-alive-owner: leaf ${record.leaf} pid ${record.pid} acquired ${new Date(record.acquiredAt ?? 0).toISOString()}`);
    log(`POOL: slot ${slot} quarantined (aged lease, owner pid ${record.pid} still alive)`);
    return null;
  }
  return null;
}

/** Acquire one slot for a leaf: reuse this leaf's lease, take a released slot, reclaim a dead
 *  owner's lease, skip held/quarantined/corrupt slots — and on exhaustion GROW the pool with a
 *  new slot-NN directory (a leaf is never given a path outside the pool). The grow attempt is
 *  race-aware: a lost O_EXCL mint means another launch took the new slot, so the scan restarts
 *  and grows past it instead of handing out a slot whose lease was not acquired. */
export function acquireLeafSlot({ root, leaf, pid, campaign = null, now = Date.now(), staleMs = POOL_LEASE_STALE_MS_DEFAULT, isProcessAlive = isProcessAlivePid, grow = true, log = () => {} } = {}) {
  if (!leaf || !/^[A-Za-z0-9._-]+$/.test(String(leaf))) throw new Error(`acquireLeafSlot: unsafe leaf id: ${leaf}`);
  fs.mkdirSync(leasesDirFor(root), { recursive: true });
  const context = { leaf, pid, campaign, now, staleMs, isProcessAlive, log };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    for (const slot of listSlotNames(root)) {
      const record = takeSlot(root, slot, context);
      if (record) {
        // A slot is a directory: records whose directory is gone (manual removal, pre-creation
        // quarantine) are recreated in place at the same path — never at a substituted one.
        fs.mkdirSync(path.join(root, slot), { recursive: true });
        return { slot, created: false, record };
      }
    }
    if (!grow) throw new Error(`workspace-pool: no free slot in ${root}`);
    const slot = nextSlotName(root);
    fs.mkdirSync(path.join(root, slot), { recursive: true });
    if (mintLease(root, slot, { leaf, pid, campaign, now })) {
      log(`POOL: slot ${slot} created (pool grown)`);
      return { slot, created: true, record: readLeaseRecord(root, slot).record };
    }
    // Lost the mint race: another launch holds the fresh slot; rescan and grow past it.
    log(`POOL: slot ${slot} lost to a concurrent launch; growing past it`);
  }
  throw new Error(`workspace-pool: could not acquire a slot in ${root} after repeated mint races`);
}