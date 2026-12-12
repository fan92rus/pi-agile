// Entry for the agile-focus-worktree `worktree-prepare` phase. phase-runner.mjs maps the phase
// name to this file and applies TF_MVP_* assignments from the def before importing it.
// The workspace boundary lives in preflight.mjs; this adapter supplies the env contract and
// serializes acquisition: four detached focus-only runs share one base repo, and racing
// `git worktree add` processes starve each other (the 2026-12-09 30 s timeouts at 64-76%).
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withLock } from './merge-lock.mjs';
import { prepareWorkspace, releaseWorkspace, worktreeAddTimeoutMs } from './preflight.mjs';

const env = process.env;
const required = ['TF_MVP_REPO', 'TF_MVP_WORKTREE_CWD', 'TF_MVP_BRANCH', 'TF_MVP_TASK_ID'];
const missing = required.filter((name) => !env[name]);
if (missing.length) {
  console.error(`WORKSPACE PREPARE FAIL: missing ${missing.join(', ')}`);
  process.exit(1);
}

// Derived from the base repo, never from the def: both focus-only and nine-phase wrappers
// share this lock without adding a token to the pinned worktree-prepare env contract.
const prepareLock = path.join(env.TF_MVP_REPO, '.git', 'tf-workspace-prepare.lock');
// The base a leaf worktree is cut from: for an epic campaign that is the epic branch (TF_MVP_BASE_REF);
// for a tasks-mode or direct launch it is unset, so prepareWorkspace resolves the base repo's current
// branch (master) and the behavior is unchanged.
let baseHead;
if (env.TF_MVP_BASE_REF) {
  const resolved = spawnSync('git', ['rev-parse', '--verify', env.TF_MVP_BASE_REF], { cwd: env.TF_MVP_REPO, encoding: 'utf8', shell: false, windowsHide: true });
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
const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500;
await withLock(prepareLock, async () => {
  let created = false;
  try {
    const prepared = prepareWorkspace({
      repo: env.TF_MVP_REPO,
      worktree: env.TF_MVP_WORKTREE_CWD,
      branch: env.TF_MVP_BRANCH,
      head: baseHead,
      taskId: env.TF_MVP_TASK_ID,
      runId: env.TF_MVP_RUN_ID || 'unknown-run',
      resumeRunId: env.TF_MVP_RESUME_RUN_ID || '',
      blockerDir: env.TF_MVP_BLOCKER_DIR,
      onAcquired: (mode) => { created = mode === 'created'; },
      log: (message) => console.log(message),
    });
    console.log(`WORKSPACE PREPARE OK mode=${prepared.mode} baseSha=${prepared.baseSha}`);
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
}, { waitMs: prepareWaitMs });
