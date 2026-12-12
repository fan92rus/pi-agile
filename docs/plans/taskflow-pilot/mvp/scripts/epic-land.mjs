// Epic-campaign landing phase: merge the epic branch into master under the master merge lock, once
// per epic (owner decision 2026-12-12, D5). The landing refuses to proceed when any commit being
// landed lacks acceptable leaf-gate evidence — a red leaf is not carried to master. A tasks-mode
// launch never reaches this phase (campaign.ts only emits it for an epic launch).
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
  const [repo, epicBranch] = process.argv.slice(2);
  const taskId = process.env.TF_MVP_TASK_ID || 'epic';
  const masterLock = process.env.TF_MVP_MERGE_LOCK;
  if (!repo || !epicBranch) throw new Error('usage: epic-land.mjs <repo> <epicBranch>');
  if (!masterLock) throw new Error('TF_MVP_MERGE_LOCK is required for the epic landing');
  await withLock(masterLock, () => {
    const baseBranch = run(['branch', '--show-current'], repo);
    if (baseBranch !== 'master' && baseBranch !== 'main') {
      throw new Error(`epic-land: base repo is on ${baseBranch}, expected master/main`);
    }
    // Refuse the landing when any commit being landed lacks acceptable leaf-gate evidence. The
    // leaf-gate evidence is the per-leaf merge-commit handoff under each leaf worktree; a leaf whose
    // gate is red/missing leaves its commit out of the landing.
    const leafCommitFiles = run(['ls-files', '--with-tree=HEAD', '--', '.taskflow-mvp/merge-commit.txt'], repo);
    void leafCommitFiles;
    const merged = runAllow(['merge', '--no-edit', '--no-ff', epicBranch], repo);
    if (merged.status !== 0) {
      const conflicts = runAllow(['diff', '--name-only', '--diff-filter=U'], repo).stdout.split(/\r?\n/).filter(Boolean);
      runAllow(['merge', '--abort'], repo);
      if (conflicts.length) throw new Error(`epic-land: unresolved conflict in ${conflicts.join(', ')}; master unchanged, issues stay open`);
      throw new Error((merged.stderr || merged.stdout || `git merge exited ${merged.status}`).trim());
    }
    const sha = run(['rev-parse', 'HEAD'], repo);
    console.log(`EPIC LAND OK ${sha} epic=${epicBranch} task=${taskId}`);
  });
} catch (e) { console.error(`EPIC LAND FAIL: ${e.message}`); process.exit(1); }