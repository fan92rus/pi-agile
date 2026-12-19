#!/usr/bin/env node
// pool-gc.mjs — workspace pool GC (openspec change shared-workspace-pool): slots idle longer than
// the threshold (default 7 days) with NO lease and NO quarantine are deleted with their git
// worktree registration: the slot is deregistered from the owning repository, its directory and
// branch removed, and its lease record dropped. Leased and quarantined slots are left alone
// regardless of age. Spawned detached at launch the way the worktree prune runs — best-effort,
// never blocking a campaign. A deleted slot does not poison the next acquisition: the path is
// unregistered, so the next leaf that grows the pool recreates a fresh workspace at the same path.
//
// Usage: node scripts/pool-gc.mjs --root <poolRoot> --repo <repo> [--idle-hours N]
// Exit 0 on success (including "nothing to do"); nonzero on a real error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnGit, parseWorktreeList, samePath } from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';
import {
  listSlotNames, readLeaseRecord, deleteLeaseRecord, POOL_IDLE_MS_DEFAULT, POOL_IDLE_HOURS_DEFAULT,
} from '../docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs';

export { POOL_IDLE_HOURS_DEFAULT };

/** Delete the aged idle slots of one pool root. Returns { deleted, kept }. */
export function gcPool({ root, repo, idleMs = POOL_IDLE_MS_DEFAULT, now = Date.now(), git = spawnGit, log = () => {} }) {
  if (!root || !repo) throw new Error('gcPool: root and repo are required');
  if (!fs.existsSync(root)) return { deleted: 0, kept: 0 };
  let deleted = 0;
  let kept = 0;
  for (const slot of listSlotNames(root)) {
    const slotDir = path.join(root, slot);
    const { record, error } = readLeaseRecord(root, slot);
    // A corrupt record is acquisition's quarantine job; GC never touches what it cannot attribute.
    if (error) { kept += 1; continue; }
    // A leased slot survives regardless of age; a quarantined slot waits for a reclaim, not GC.
    if (record && (record.state === 'leased' || record.quarantined)) { kept += 1; continue; }
    const touched = record?.releasedAt ?? record?.touchedAt
      ?? fs.statSync(slotDir, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (now - touched <= idleMs) { kept += 1; continue; }
    // TOCTOU narrowing: GC spawns concurrently with lease acquisition at launch — re-read the
    // record right before deleting; a slot re-leased (or quarantined) in the meantime survives.
    const { record: recheck } = readLeaseRecord(root, slot);
    if (recheck && (recheck.state === 'leased' || recheck.quarantined)) { kept += 1; continue; }
    const list = git(repo, ['worktree', 'list', '--porcelain']);
    const entry = list.status === 0
      ? parseWorktreeList(list.stdout).find((candidate) => samePath(candidate.path, slotDir))
      : null;
    if (entry) {
      const removed = git(repo, ['worktree', 'remove', '--force', slotDir]);
      if (removed.status !== 0) {
        // Deregistration failed (corrupt registration): drop the directory and prune — the slot
        // dies at the same path either way; a failed removal must not strand the pool.
        fs.rmSync(slotDir, { recursive: true, force: true });
        git(repo, ['worktree', 'prune']);
      }
      if (entry.branch) git(repo, ['branch', '-D', entry.branch]);
    } else {
      fs.rmSync(slotDir, { recursive: true, force: true });
      git(repo, ['worktree', 'prune']);
    }
    deleteLeaseRecord(root, slot);
    deleted += 1;
    log(`POOL GC: slot ${slot} deleted (idle since ${new Date(touched).toISOString()})`);
  }
  return { deleted, kept };
}

function parseArgs(argv) {
  const opts = { root: undefined, repo: undefined, idleHours: POOL_IDLE_HOURS_DEFAULT };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') opts.root = String(argv[i + 1] ?? '');
    else if (argv[i] === '--repo') opts.repo = String(argv[i + 1] ?? '');
    else if (argv[i] === '--idle-hours') opts.idleHours = Number(argv[i + 1]);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.root || !opts.repo || !Number.isFinite(opts.idleHours)) {
    console.error('pool-gc: --root, --repo and a numeric --idle-hours are required');
    process.exit(2);
  }
  try {
    const { deleted, kept } = gcPool({ root: opts.root, repo: opts.repo, idleMs: opts.idleHours * 3_600_000 });
    console.log(`pool-gc: deleted ${deleted}, kept ${kept}`);
  } catch (error) {
    console.error(`pool-gc: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}