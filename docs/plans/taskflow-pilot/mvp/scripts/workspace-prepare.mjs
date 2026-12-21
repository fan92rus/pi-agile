// Entry for the agile-focus-worktree `worktree-prepare` phase. phase-runner.mjs maps the phase
// name to this file and applies TF_MVP_* assignments from the def before importing it.
// The workspace boundary lives in preflight.mjs; this adapter supplies the env contract and
// serializes acquisition: four detached focus-only runs share one base repo, and racing
// `git worktree add` processes starve each other (the 2026-12-09 30 s timeouts at 64-76%).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withLock } from './merge-lock.mjs';
import { prepareWorkspace, acquireWorkspacePhase, finishWorkspace, releaseWorkspace, worktreeAddTimeoutMs, spawnGit, resetBlockerMirrors } from './preflight.mjs';

const env = process.env;
const required = ['TF_MVP_REPO', 'TF_MVP_WORKTREE_CWD', 'TF_MVP_BRANCH', 'TF_MVP_TASK_ID'];
const missing = required.filter((name) => !env[name]);
if (missing.length) {
  console.error(`WORKSPACE PREPARE FAIL: missing ${missing.join(', ')}`);
  process.exit(1);
}

// Derived from the base repo, never from the def: both focus-only and eight-phase wrappers
// share this lock without adding a token to the pinned worktree-prepare env contract.
const prepareLock = path.join(env.TF_MVP_REPO, '.git', 'tf-workspace-prepare.lock');
// The base a leaf worktree is cut from: for an epic campaign that is the epic branch (TF_MVP_BASE_REF);
// for a tasks-mode or direct launch it is unset, so prepareWorkspace resolves the base repo's current
// branch (master) and the behavior is unchanged.
let baseHead;
if (env.TF_MVP_BASE_REF) {
  const resolved = spawnGit(env.TF_MVP_REPO, ['rev-parse', '--verify', env.TF_MVP_BASE_REF]);
  if (resolved.status !== 0) {
    console.error(`WORKSPACE PREPARE FAIL: cannot resolve base ref ${env.TF_MVP_BASE_REF}: ${(resolved.stderr || resolved.stdout || '').trim()}`);
    process.exit(1);
  }
  baseHead = resolved.stdout.trim();
}
// Wait budget for the prepare lock: three `git worktree add` attempts (WORKTREE_ADD_ATTEMPTS in
// preflight.mjs), each allowed worktreeAddTimeoutMs() (TF_MVP_WORKTREE_TIMEOUT_MS, default 120 s),
// plus the WORKTREE_ADD_BACKOFF_MS retry backoff sum (0.5 + 2 + 5 = 7500 ms). Computed before
// withLock, so an invalid TF_MVP_WORKTREE_TIMEOUT_MS fails before lock acquisition.
//
// se8c remainder F5 (supersession note): the audited zero-margin cascade around this budget is
// CLOSED by two already-merged fixes, so the budget is deliberately NOT re-raised here. Evidence:
//   - 0kl5 (commit 8085952, "leaf setup junction-skip + explicit prepare timeout") removed the
//     node_modules junction-walk that made prepares blow the worktree-add deadline.
//   - ljvj (commit c1d44fe, "per-epic merge lock for epic-mode gate; 1.8M lock wait budget")
//     raised the merge-lock wait budget that was the other half of the cascade.
// The derivation above is unchanged; the pins in tests/workspace-prepare-lock.test.mjs stay green.
const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500;
let created = false;
try {
  // Only the acquisition is serialized (worktree add / branch / junction): racing `git worktree add`
  // starves on one base repo (2026-12-09). Dependency setup, tree check and metadata writes run
  // OUTSIDE the lock, so one slow install cannot queue every other prepare (awxt.2 lock-timeout
  // cascade while awxt.3 held the lock inside its own npm install).
  // A rerun of the same leaf reuses its blockerDir (outside the worktree): drop stale
  // plan.json/work.json mirrors so the first plan-author pass starts from no feedback.
  resetBlockerMirrors({ blockerDir: env.TF_MVP_BLOCKER_DIR, log: (message) => console.log(message) });
  const acquired = await withLock(prepareLock, () => acquireWorkspacePhase({
    repo: env.TF_MVP_REPO,
    worktree: env.TF_MVP_WORKTREE_CWD,
    branch: env.TF_MVP_BRANCH,
    head: baseHead,
    taskId: env.TF_MVP_TASK_ID,
    runId: env.TF_MVP_RUN_ID || 'unknown-run',
    resumeRunId: env.TF_MVP_RESUME_RUN_ID || '',
    onAcquired: (mode) => { created = mode === 'created'; },
    log: (message) => console.log(message),
  }), { waitMs: prepareWaitMs });
  // Env-gated test observability (unset = byte-identical: no write, no output): stamp the
  // lock-release boundary so the ordering proof in tests/workspace-prepare-lock.test.mjs can
  // compare each prepare's setup start against its own release on one epoch-ms clock — causal
  // ordering instead of wall-clock overlap, which flakes under suite load (2026-12-17 gate run).
  if (env.TF_PREPARE_RELEASE_LOG) {
    fs.appendFileSync(env.TF_PREPARE_RELEASE_LOG, `R ${env.TF_MVP_TASK_ID} ${Date.now()}\n`);
  }
  finishWorkspace({
    repo: env.TF_MVP_REPO,
    worktree: env.TF_MVP_WORKTREE_CWD,
    baseSha: acquired.baseSha,
    taskId: env.TF_MVP_TASK_ID,
    runId: env.TF_MVP_RUN_ID || 'unknown-run',
    blockerDir: env.TF_MVP_BLOCKER_DIR,
    log: (message) => console.log(message),
  });
  console.log(`WORKSPACE PREPARE OK mode=${acquired.mode} baseSha=${acquired.baseSha}`);
} catch (error) {
  if (created) {
    try {
      releaseWorkspace({ repo: env.TF_MVP_REPO, worktree: env.TF_MVP_WORKTREE_CWD, branch: env.TF_MVP_BRANCH });
    } catch (releaseError) {
      console.error(`WORKSPACE PREPARE FAIL: release after the fatal step failed: ${releaseError.message}`);
    }
  }
  console.error(`WORKSPACE PREPARE FAIL: ${error.message}`);
  process.exit(1);
}
