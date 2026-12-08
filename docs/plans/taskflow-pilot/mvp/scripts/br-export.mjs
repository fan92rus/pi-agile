// br-export owns the END of a campaign: flush the dolt DB into .beads/issues.jsonl and commit it.
// Every br invocation and every .beads commit goes through lib/br-boundary.mjs (pi-agile-y0x.2):
// the boundary waits for git status to stabilize, commits ONLY .beads/** when that is the sole
// dirt, re-checks and retries up to 3 rounds for the dolt-server late write (pi-agile-czm).
// Unrelated dirt inside the write window is a tail failure: record it and exit 0 so report keeps
// the failed verdict and cleanup still runs. Dirt from BEFORE the export fails the phase outright.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { BrBoundaryError, normalizeAfterBrWrite, runBr, splitBeadsDirt, statusPaths } from './lib/br-boundary.mjs';

function run(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `${command} exited ${r.status}`).trim());
  return r.stdout.trim();
}
try {
  const repo = process.env.TF_MVP_REPO;
  if (!repo) throw new Error('TF_MVP_REPO is required');
  const taskId = process.env.TF_MVP_TASK_ID;
  if (!taskId) throw new Error('TF_MVP_TASK_ID is required');
  const runId = process.env.TF_MVP_RUN_ID || 'legacy';
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error('unsafe TF_MVP_RUN_ID');
  const failurePath = path.join(repo, '.pi', 'taskflows', 'tail-failures', `${taskId}.${runId}.json`);
  // Only this launch's stale artifact is cleared; another run's failure must survive.
  fs.rmSync(failurePath, { force: true });
  const recordTailFailure = (message, dirtyPaths) => {
    fs.mkdirSync(path.dirname(failurePath), { recursive: true });
    fs.writeFileSync(failurePath, `${JSON.stringify({ taskId, runId, phase: 'br-export', error: message, commit: run('git', ['rev-parse', 'HEAD'], repo), dirtyPaths, recordedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    console.error(`BR EXPORT TAIL FAILURE RECORDED: ${failurePath}`);
  };
  const before = statusPaths(repo);
  const unexpectedBefore = splitBeadsDirt(before).other;
  if (unexpectedBefore.length) throw new Error(`base repo dirty before br sync --flush-only: ${unexpectedBefore.join(', ')}`);
  // The boundary owns the whole write window: validation, the spawn, the quiescence wait, the
  // .beads-only commit and the retry rounds. Unrelated dirt surfacing inside that window arrives
  // as UNRELATED_DIRT and gets the same tail-failure treatment the old post-commit check gave.
  try {
    runBr(['sync', '--flush-only'], { repo, normalize: false });
    normalizeAfterBrWrite(repo, { message: 'chore: sync beads issues' });
    if (run('git', ['remote'], repo).trim()) run('git', ['push'], repo);
  } catch (error) {
    if (error instanceof BrBoundaryError && error.code === 'UNRELATED_DIRT') {
      recordTailFailure(error.message, error.paths);
      process.exit(0); // Let report and cleanup run; report keeps the failed verdict.
    }
    throw error;
  }
  const afterCommit = statusPaths(repo);
  const unexpectedAfterCommit = splitBeadsDirt(afterCommit).other;
  if (unexpectedAfterCommit.length) {
    recordTailFailure(`base repo dirty after br sync --flush-only commit: ${unexpectedAfterCommit.join(', ')}`, unexpectedAfterCommit);
    process.exit(0); // Let report and cleanup run; report keeps the failed verdict.
  }
  const sha = run('git', ['rev-parse', 'HEAD'], repo);
  console.log(`BR EXPORT OK ${sha}`);
} catch (e) { console.error(`BR EXPORT FAIL: ${e.message}`); process.exit(1); }