// Epic-campaign prepare phase: create the epic branch (from master) and its dedicated worktree.
// An already-existing epic ref/worktree not owned by a live campaign for that epic is refused
// WITHOUT mutation (owner decision 2026-12-12, D1): the destructive reuse paths in acquireWorkspace
// (force-delete an unchecked-out branch) and reuseExistingWorktree (reset to a new base) would discard
// the accumulated epic tip, so this phase refuses instead of mutating. A tasks-mode launch never
// reaches this phase (campaign.ts only emits it for an epic launch).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { withLock } from './merge-lock.mjs';

function run(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git exited ${r.status}`).trim());
  return r.stdout.trim();
}
function runAllow(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (r.error) throw r.error;
  return r;
}

try {
  const [repo, epicBranch, epicWorktree] = process.argv.slice(2);
  const taskId = process.env.TF_MVP_TASK_ID || 'epic';
  if (!repo || !epicBranch || !epicWorktree) throw new Error('usage: epic-prepare.mjs <repo> <epicBranch> <epicWorktree>');
  const branchExists = runAllow(['rev-parse', '--verify', `refs/heads/${epicBranch}`], repo).status === 0;
  const worktreeList = runAllow(['worktree', 'list', '--porcelain'], repo).stdout;
  const worktreeOwned = worktreeList.split(/\r?\n/).some((line) => line.startsWith(`worktree ${epicWorktree}`));
  if (branchExists || worktreeOwned) {
    // Refuse without mutation: the epic ref/worktree is not owned by a live campaign for this epic.
    throw new Error(`epic-ref-exists: ${epicBranch} / ${epicWorktree} already exists and is not owned by a live campaign; refusing without mutation (no force-delete, no reset)`);
  }
  // Worktree acquisition serializes per base repo (the same lock workspace-prepare uses), so two
  // epics preparing concurrently do not race `git worktree add`.
  const prepareLock = path.join(repo, '.git', 'tf-workspace-prepare.lock');
  await withLock(prepareLock, () => {
    const masterSha = run(['rev-parse', 'HEAD'], repo);
    run(['branch', epicBranch, masterSha], repo);
    run(['worktree', 'add', epicWorktree, epicBranch], repo);
    console.log(`EPIC PREPARE OK branch=${epicBranch} worktree=${epicWorktree} base=${masterSha}`);
  });
} catch (e) { console.error(`EPIC PREPARE FAIL: ${e.message}`); process.exit(1); }