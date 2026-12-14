// The tail's only br WRITE goes through the one boundary (pi-agile-y0x.4): br close is validated,
// its success line names action and target, and post-write normalization commits .beads/** when
// that is the sole dirt and recovers the dolt-server late write (the pi-agile-2wq / pi-agile-czm
// dirty-.beads class). No raw br spawn remains here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { BrBoundaryError, runBr } from './lib/br-boundary.mjs';
try {
  const id = process.env.TF_MVP_TASK_ID;
  // The merge phase writes this file into the same worktree immediately before this phase.
  // Dropping the fallback made every br-close fail with 'TF_MVP_COMMIT is not set' (mx8nmkxl).
  const commitFile = join(process.env.TF_MVP_WORKTREE_CWD || process.cwd(), '.taskflow-mvp', 'merge-commit.txt');
  const commit = process.env.TF_MVP_COMMIT || (existsSync(commitFile) ? readFileSync(commitFile, 'utf8').trim() : '');
  if (!id) throw new Error('TF_MVP_TASK_ID is required');
  if (!commit) throw new Error('TF_MVP_COMMIT is not set; refusing to close before merge');
  const repo = process.env.TF_MVP_REPO || process.cwd();
  // Epic campaigns merge into the epic branch in TF_MVP_MERGE_REPO (dedicated epic worktree); the
  // handoff SHA lives there, not on base HEAD. Validate the merge commit against the merge target,
  // keep br writes on the tracker repo (.beads is shared across worktrees, so runBr stays on repo).
  const mergeTarget = process.env.TF_MVP_MERGE_REPO && existsSync(process.env.TF_MVP_MERGE_REPO) ? process.env.TF_MVP_MERGE_REPO : repo;
  const identity = spawnSync('git', ['rev-parse', `${commit}^{commit}`], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  const parents = spawnSync('git', ['rev-list', '--parents', '-n', '1', commit], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (identity.error || identity.status !== 0 || identity.stdout.trim() !== commit
      || parents.error || parents.status !== 0 || parents.stdout.trim().split(/\s+/).length < 3
      || ancestor.error || ancestor.status !== 0) {
    throw new Error('merge commit is not a valid merged commit; refusing to close issue');
  }
  // Substance guard (pi-agile-7z9u): a leaf whose worker produced only spec/tracking artifacts
  // would merge trivially and pass the gate on an unmodified tree; refuse to close that as work.
  const NON_WORK_PREFIXES = ['openspec/', '.beads/', 'docs/'];
  const diffStat = spawnSync('git', ['diff', '--name-only', `${commit}^1`, commit], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (diffStat.error || diffStat.status !== 0) throw new Error('merge diff could not be read; refusing to close issue');
  const workFiles = diffStat.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .filter((f) => !NON_WORK_PREFIXES.some((p) => f.startsWith(p)));
  if (workFiles.length === 0 && process.env.TF_MVP_ALLOW_NO_WORK !== '1') {
    throw new Error('merge carries no implementation work; refusing to close issue');
  }
  if (workFiles.length === 0) console.log(`BR OWNER: substance guard skipped by TF_MVP_ALLOW_NO_WORK=1 for ${id}`);
  try {
    // Taskflow bookkeeping (.pi/taskflows/**) is written by live runs; it is never
    // UNRELATED_DIRT for this write (observed failure: b4a-tks.6 leaf close refused on
    // results/ and runs/ dirt from concurrent campaigns).
    runBr(['close', id, '--transition-comment', `taskflow MVP: ${commit}`], { repo, normalize: { ignoredPrefixes: ['.pi/taskflows/'] } });
  } catch (error) {
    // Idempotent retry: br exits non-zero with an 'already closed' message for THIS id. The
    // boundary reports the failed spawn as BrBoundaryError(BR_EXIT) whose message embeds br's
    // raw output; strip its prefix and apply the same id-matching guard the raw spawn used: a
    // stale message about a DIFFERENT issue must not be mistaken for success (adversarial
    // review 2026-12-04). The already-closed path wrote nothing, so there is no write to
    // normalize; leftover .beads dirt belongs to the next boundary call (preflight/br-export).
    if (!(error instanceof BrBoundaryError) || error.code !== 'BR_EXIT') throw error;
    const output = error.message.replace(/^br close exited \d+:\s*/, '');
    const idPattern = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(?:issue\\s+${idPattern}|\\b${idPattern}\\b)[^\\n]*\\b(?:already\\s+closed|closed)\\b`, 'i').test(output)
        && !/^(?:issue\s+)?already\s+closed\b/i.test(output)) throw error;
  }
  const dir = join(process.env.TF_MVP_WORKTREE_CWD || process.cwd(), '.taskflow-mvp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'br-owner.json'), `${JSON.stringify({ closed: true, id, commit }, null, 2)}\n`, 'utf8');
  console.log('BR CLOSE OK');
} catch (e) { console.error(`BR CLOSE FAIL: ${e.message}`); process.exit(1); }
