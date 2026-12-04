import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
const bdCmd = ((process.env.TF_MVP_BD_BIN || 'bd').match(/"[^"]*"|'[^']*'|\S+/g) || ['bd']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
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
  const r = spawnSync(bdCmd[0], [...bdCmd.slice(1), 'close', id, '--comment', `taskflow MVP: ${commit}`], { cwd: process.env.TF_MVP_REPO || process.cwd(), encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const output = (r.stderr || r.stdout || `bd exited ${r.status}`).trim();
    // Match the id we asked to close, not just any 'already closed' text: a stale message
    // about a DIFFERENT issue must not be mistaken for success (adversarial review 2026-12-04).
    const idPattern = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(?:issue\\s+${idPattern}|\\b${idPattern}\\b)[^\\n]*\\b(?:already\\s+closed|closed)\\b`, 'i').test(output)
        && !/^(?:issue\s+)?already\s+closed\b/i.test(output)) throw new Error(output);
  }
  const dir = join(process.env.TF_MVP_WORKTREE_CWD || process.cwd(), '.taskflow-mvp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bd-owner.json'), `${JSON.stringify({ closed: true, id, commit }, null, 2)}\n`, 'utf8');
  console.log('BD CLOSE OK');
} catch (e) { console.error(`BD CLOSE FAIL: ${e.message}`); process.exit(1); }
