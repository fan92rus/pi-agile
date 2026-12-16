// Epic-campaign prepare phase: create the epic branch (from master) and its dedicated worktree.
// An already-existing epic ref/worktree not owned by a live campaign for that epic is refused
// WITHOUT mutation (owner decision 2026-12-12, D1): the destructive reuse paths in acquireWorkspace
// (force-delete an unchecked-out branch) and reuseExistingWorktree (reset to a new base) would discard
// the accumulated epic tip, so this phase refuses instead of mutating. A tasks-mode launch never
// reaches this phase (campaign.ts only emits it for an epic launch).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { withLock } from './merge-lock.mjs';
import { GIT_CALL_TIMEOUT_MS, SETUP_TIMEOUT_MS, defaultRunTool, healResidualState, retryWorktreeAdd, spawnGit, worktreeAddTimeoutMs } from './preflight.mjs';

// se8c remainder N4: every child spawn carries an explicit bounded timeout. Ordinary git calls use
// the per-call git budget (GIT_CALL_TIMEOUT_MS); the `git worktree add` calls pass the longer
// worktree-add budget (worktreeAddTimeoutMs()) so a legitimate long add is not killed. A spawn that
// exceeds its budget fails loudly naming the timeout and the call instead of hanging the phase.
function spawnError(args, timeoutMs, error) {
  if (/ETIMEDOUT/i.test(`${error?.code ?? ''} ${error?.message ?? ''}`)) {
    return new Error(`git ${args.join(' ')} exceeded its ${timeoutMs} ms spawn timeout (${error.message})`);
  }
  return error;
}
function run(args, cwd, timeoutMs = GIT_CALL_TIMEOUT_MS) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: timeoutMs });
  if (r.error) throw spawnError(args, timeoutMs, r.error);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git exited ${r.status}`).trim());
  return r.stdout.trim();
}
function runAllow(args, cwd, timeoutMs = GIT_CALL_TIMEOUT_MS) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: timeoutMs });
  if (r.error) throw spawnError(args, timeoutMs, r.error);
  return r;
}

try {
  const [repo, epicBranch, epicWorktree] = process.argv.slice(2);
  const taskId = process.env.TF_MVP_TASK_ID || 'epic';
  if (!repo || !epicBranch || !epicWorktree) throw new Error('usage: epic-prepare.mjs <repo> <epicBranch> <epicWorktree>');
  // Residual self-heal BEFORE the branch/ownership decision tree (openspec prepare-self-heal):
  // a locked registration at the epic path currently routes into RESUME and dies
  // epic-worktree-unreadable (or into a REATTACH refusal), and stale tmp_pack_* garbage slows
  // every add. The heal here NEVER deletes the epic branch ref - REATTACH re-adds on the
  // surviving tip (the R2 guarantee); the leaf-boundary branch drop does not belong here.
  const healEpicResiduals = () => healResidualState({ repo, worktree: epicWorktree, git: spawnGit, log: (message) => console.log(message) });
  healEpicResiduals();
  // The FRESH/REATTACH add paths adopt the boundary's bounded schedule (3 attempts, 500/2000/
  // 5000 ms backoff - pinned by T7/T8) with the residual heal between attempts, and WITHOUT
  // the branch drop: the epic branch is the work. Failures carry the boundary's full
  // diagnostics (command, timeout value, stderr) under the existing EPIC PREPARE FAIL line.
  const addEpicWorktreeBounded = () => retryWorktreeAdd({
    repo,
    args: ['worktree', 'add', epicWorktree, epicBranch],
    git: spawnGit,
    timeoutMs: worktreeAddTimeoutMs(),
    heal: healEpicResiduals,
  });
  const branchExists = runAllow(['rev-parse', '--verify', `refs/heads/${epicBranch}`], repo).status === 0;
  const worktreeList = runAllow(['worktree', 'list', '--porcelain'], repo).stdout;
  // Git prints registered paths with its own case (D:/temp vs input D:/Temp on Windows), so the
  // ownership probe must compare case-insensitively or a resume falls into REATTACH.
  const norm = (p) => String(p).split('\\').join('/').toLowerCase();
  const worktreeOwned = worktreeList.split(/\r?\n/).some((line) => {
    if (!line.startsWith('worktree ')) return false;
    const registered = norm(line.slice('worktree '.length));
    const wanted = norm(epicWorktree);
    return registered === wanted || registered.startsWith(`${wanted}/`) || wanted.startsWith(`${registered}/`);
  });
  if (branchExists && worktreeOwned) {
    // Resume semantics (relampa class-2): a crashed run leaves its own epic ref + worktree behind;
    // a restart adopts them instead of demanding manual cleanup. Merged leaves survive.
    // B1: the registered worktree must actually have the epic branch checked out — adopting a
    // directory on another branch would silently redirect every leaf merge (focus-merge merges
    // into whatever is checked out in TF_MVP_MERGE_REPO).
    let current;
    try { current = run(['rev-parse', '--abbrev-ref', 'HEAD'], epicWorktree); }
    catch (e) {
      // r7 NIT: a missing/unreadable worktree directory must name itself, not leak raw ENOENT.
      throw new Error(`epic-worktree-unreadable: ${epicWorktree} is registered but not usable (${e.message}); refusing to adopt`);
    }
    if (current !== epicBranch) {
      throw new Error(`epic-worktree-branch-mismatch: ${epicWorktree} has '${current}' checked out, not '${epicBranch}'; refusing to adopt`);
    }
    const head = run(['rev-parse', `refs/heads/${epicBranch}`], repo);
    // Resume-deps (epic-prepare-resume-deps): the adopted worktree may have lost node_modules
    // (removed, never created, or cut before the junction-skip fix), and post-merge gates then die
    // with ERR_MODULE_NOT_FOUND. Verify presence (directory, junction or symlink all count); when
    // absent, repair via the repo's own .taskflow/setup.sh, which handles the junction-skip itself.
    // A repo without the script is tolerated: the dependency gap belongs to the gate phase, not here.
    if (!existsSync(path.join(epicWorktree, 'node_modules'))) {
      const setupScript = path.join(epicWorktree, '.taskflow', 'setup.sh');
      if (existsSync(setupScript)) {
        const result = defaultRunTool('bash', [setupScript], epicWorktree, SETUP_TIMEOUT_MS);
        if (result.error) throw new Error(`epic-resume-setup: could not run .taskflow/setup.sh in ${epicWorktree}: ${result.error.message}`);
        if (result.status !== 0) {
          const detail = [result.stdout, result.stderr].map((part) => String(part ?? '').trim()).filter(Boolean).join('\n');
          throw new Error(`epic-resume-setup: .taskflow/setup.sh failed in ${epicWorktree} (exit ${result.status})${detail ? `:\n${detail}` : ' with no output; the script exited non-zero silently'}`);
        }
      }
    }
    console.log(`EPIC PREPARE RESUME branch=${epicBranch} worktree=${epicWorktree} head=${head}`);
  } else if (!branchExists && !worktreeOwned) {
    // Fresh epic: create the ref and worktree under the prepare lock.
    const prepareLock = path.join(repo, '.git', 'tf-workspace-prepare.lock');
    await withLock(prepareLock, () => {
      const masterSha = run(['rev-parse', 'HEAD'], repo);
      run(['branch', epicBranch, masterSha], repo);
      addEpicWorktreeBounded();
      console.log(`EPIC PREPARE OK branch=${epicBranch} worktree=${epicWorktree} base=${masterSha}`);
    });
  } else if (branchExists && !worktreeOwned) {
    // Branch survives but its worktree registration is gone. R2: never delete a surviving
    // directory — it may hold uncommitted work; refuse and let the operator decide.
    if (existsSync(epicWorktree)) {
      throw new Error(`epic-worktree-dir-exists: ${epicWorktree} exists without its worktree registration; refusing to delete it (operator decides)`);
    }
    const prepareLock = path.join(repo, '.git', 'tf-workspace-prepare.lock');
    await withLock(prepareLock, () => {
      runAllow(['worktree', 'prune'], repo);
      addEpicWorktreeBounded();
      console.log(`EPIC PREPARE REATTACH branch=${epicBranch} worktree=${epicWorktree}`);
    });
  } else {
    // Worktree registered without its branch: refuse — deleting the operator's directory is not ours.
    throw new Error(`epic-ref-exists: ${epicWorktree} exists but ${epicBranch} does not; refusing without mutation`);
  }
} catch (e) { console.error(`EPIC PREPARE FAIL: ${e.message}`); process.exit(1); }