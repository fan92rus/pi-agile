import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const fail = (message) => { console.error(`CLEANUP FAIL: ${message}`); process.exit(1); };
const run = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });

try {
  const repo = process.env.TF_MVP_REPO;
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  const branch = process.env.TF_MVP_BRANCH;
  const taskId = process.env.TF_MVP_TASK_ID || 'leaf';
  const runId = process.env.TF_MVP_RUN_ID || 'legacy';
  if (!repo || !worktree || !branch) throw new Error('TF_MVP_REPO, TF_MVP_WORKTREE_CWD and TF_MVP_BRANCH are required');
  if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(taskId)) throw new Error(`unsafe task id: ${taskId}`);
  if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`unsafe run id: ${runId}`);

  const sharedResult = path.join(worktree, '.taskflow-mvp', 'result.json');
  const runResult = path.join(worktree, '.taskflow-mvp', `result.${runId}.json`);
  const result = runId === 'legacy' ? sharedResult : runResult;
  const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
  const copied = path.join(resultsDir, `${taskId}.json`);
  const copiedForRun = path.join(resultsDir, `${taskId}.${runId}.json`);
  if (fs.existsSync(result)) {
    fs.mkdirSync(path.dirname(copied), { recursive: true });
    fs.copyFileSync(result, copied);
    fs.copyFileSync(result, copiedForRun);
    if (!fs.readFileSync(copied).equals(fs.readFileSync(result))) throw new Error('result artifact copy verification failed');
    if (!fs.readFileSync(copiedForRun).equals(fs.readFileSync(result))) throw new Error('run-scoped result artifact copy verification failed');
  } else {
    // A retry after a failed attempt must not inherit the PREVIOUS attempt's merged result:
    // the campaign report reads ${taskId}.json and would exit 0 reporting "merged" for a leaf
    // that never produced a result this run (adversarial review 2026-12-04, real-git
    // fixture). Absent this-run result.json -> the repo-side copy must be absent too.
    if (fs.existsSync(copied)) {
      fs.rmSync(copied);
      console.log(`CLEANUP: result artifact absent; removed stale repo copy (${copied})`);
    } else {
      console.log(`CLEANUP: result artifact absent; skipping copy (${result})`);
    }
    if (fs.existsSync(copiedForRun)) {
      fs.rmSync(copiedForRun);
      console.log(`CLEANUP: result artifact absent; removed stale run-scoped copy (${copiedForRun})`);
    }
  }

  if (fs.existsSync(worktree)) {
    // preflight links the base repo's node_modules into the worktree (a worktree has none of its
    // own). A recursive delete on a directory link can follow it into the TARGET, and
    // `git worktree remove --force` is such a delete: measured 2026-12-01, removing two campaign
    // worktrees emptied the base repo's node_modules. Unlink the link first — that is just the
    // link, never the target — and verify the base tree still has its dependencies.
    const linkedDeps = path.join(worktree, 'node_modules');
    try {
      if (fs.lstatSync(linkedDeps).isSymbolicLink()) {
        fs.unlinkSync(linkedDeps);
        console.log('CLEANUP: unlinked the worktree node_modules link before removal');
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`could not unlink the worktree node_modules link: ${error.message}`);
    }
    const baseDeps = path.join(repo, 'node_modules');
    const baseDepsBefore = fs.existsSync(baseDeps) ? fs.readdirSync(baseDeps).length : 0;
    const removed = run(repo, ['worktree', 'remove', '--force', worktree]);
    if (removed.error || removed.status !== 0) {
      throw new Error((removed.stderr || removed.error?.message || `git worktree remove exited ${removed.status}`).trim());
    }
    const baseDepsAfter = fs.existsSync(baseDeps) ? fs.readdirSync(baseDeps).length : 0;
    if (baseDepsBefore > 0 && baseDepsAfter === 0) {
      throw new Error('worktree removal emptied the base repo node_modules: dependencies were linked, not copied');
    }
  }
  const pruned = run(repo, ['worktree', 'prune']);
  if (pruned.error || pruned.status !== 0) {
    throw new Error((pruned.stderr || pruned.error?.message || `git worktree prune exited ${pruned.status}`).trim());
  }
  const dropped = run(repo, ['branch', '-D', branch]);
  if (dropped.error || dropped.status !== 0) {
    const message = (dropped.stderr || dropped.error?.message || '').trim();
    if (!/not found|no such branch/i.test(message)) throw new Error(message || `git branch -D exited ${dropped.status}`);
  }
  console.log('CLEANUP OK');
} catch (e) {
  fail(e.message);
}
