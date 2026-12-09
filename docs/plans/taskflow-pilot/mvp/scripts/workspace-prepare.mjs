// Entry for the agile-focus-worktree `worktree-prepare` phase. phase-runner.mjs maps the phase
// name to this file and applies TF_MVP_* assignments from the def before importing it.
// The workspace boundary lives in preflight.mjs; this adapter only supplies the env contract.
import { prepareWorkspace, releaseWorkspace } from './preflight.mjs';

const env = process.env;
const required = ['TF_MVP_REPO', 'TF_MVP_WORKTREE_CWD', 'TF_MVP_BRANCH', 'TF_MVP_TASK_ID'];
const missing = required.filter((name) => !env[name]);
if (missing.length) {
  console.error(`WORKSPACE PREPARE FAIL: missing ${missing.join(', ')}`);
  process.exit(1);
}

let created = false;
try {
  const prepared = prepareWorkspace({
    repo: env.TF_MVP_REPO,
    worktree: env.TF_MVP_WORKTREE_CWD,
    branch: env.TF_MVP_BRANCH,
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
