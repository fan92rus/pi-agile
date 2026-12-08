// The tail's only bd WRITE goes through the one boundary (pi-agile-y0x.4): bd close is validated,
// its success line names action and target, and post-write normalization commits .beads/** when
// that is the sole dirt and recovers the dolt-server late write (the pi-agile-2wq / pi-agile-czm
// dirty-.beads class). No raw bd spawn remains here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { BdBoundaryError, runBd } from './lib/bd-boundary.mjs';
try {
  const id = process.env.TF_MVP_TASK_ID;
  // The merge phase writes this file into the same worktree immediately before this phase.
  // Dropping the fallback made every bd-close fail with 'TF_MVP_COMMIT is not set' (mx8nmkxl).
  const commitFile = join(process.env.TF_MVP_WORKTREE_CWD || process.cwd(), '.taskflow-mvp', 'merge-commit.txt');
  const commit = process.env.TF_MVP_COMMIT || (existsSync(commitFile) ? readFileSync(commitFile, 'utf8').trim() : '');
  if (!id) throw new Error('TF_MVP_TASK_ID is required');
  if (!commit) throw new Error('TF_MVP_COMMIT is not set; refusing to close before merge');
  const repo = process.env.TF_MVP_REPO || process.cwd();
  const identity = spawnSync('git', ['rev-parse', `${commit}^{commit}`], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  const parents = spawnSync('git', ['rev-list', '--parents', '-n', '1', commit], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (identity.error || identity.status !== 0 || identity.stdout.trim() !== commit
      || parents.error || parents.status !== 0 || parents.stdout.trim().split(/\s+/).length < 3
      || ancestor.error || ancestor.status !== 0) {
    throw new Error('merge commit is not a valid merged commit; refusing to close issue');
  }
  try {
    runBd(['close', id, '--transition-comment', `taskflow MVP: ${commit}`], { repo });
  } catch (error) {
    // Idempotent retry: bd exits non-zero with an 'already closed' message for THIS id. The
    // boundary reports the failed spawn as BdBoundaryError(BD_EXIT) whose message embeds bd's
    // raw output; strip its prefix and apply the same id-matching guard the raw spawn used: a
    // stale message about a DIFFERENT issue must not be mistaken for success (adversarial
    // review 2026-12-04). The already-closed path wrote nothing, so there is no write to
    // normalize; leftover .beads dirt belongs to the next boundary call (preflight/bd-export).
    if (!(error instanceof BdBoundaryError) || error.code !== 'BD_EXIT') throw error;
    const output = error.message.replace(/^br close exited \d+:\s*/, '');
    const idPattern = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(?:issue\\s+${idPattern}|\\b${idPattern}\\b)[^\\n]*\\b(?:already\\s+closed|closed)\\b`, 'i').test(output)
        && !/^(?:issue\s+)?already\s+closed\b/i.test(output)) throw error;
  }
  const dir = join(process.env.TF_MVP_WORKTREE_CWD || process.cwd(), '.taskflow-mvp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bd-owner.json'), `${JSON.stringify({ closed: true, id, commit }, null, 2)}\n`, 'utf8');
  console.log('BD CLOSE OK');
} catch (e) { console.error(`BD CLOSE FAIL: ${e.message}`); process.exit(1); }
