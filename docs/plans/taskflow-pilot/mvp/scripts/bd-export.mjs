import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

function run(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `${command} exited ${r.status}`).trim());
  return r.stdout.trim();
}
const bdCmd = ((process.env.TF_MVP_BD_BIN || 'bd').match(/"[^"]*"|'[^']*'|\S+/g) || ['bd']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
const allowedBeadsPath = (p) => p === '.beads/issues.jsonl';
// -z keeps every record's two status columns intact. The previous line-based
// parser took run()'s trimmed output and slice(3), eating the leading dot of
// ' M .beads/issues.jsonl' and failing the leaf's own merge gate (eax.5).
function statusPaths(repo) {
  const r = spawnSync('git', ['status', '--porcelain=v1', '-z'], { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git status exited ${r.status}`).trim());
  return r.stdout.split('\0').filter(Boolean).map((record) => record.slice(3));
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
  const before = statusPaths(repo);
  const unexpectedBefore = before.filter(path => !allowedBeadsPath(path));
  if (unexpectedBefore.length) throw new Error(`base repo dirty before bd export: ${unexpectedBefore.join(', ')}`);
  run(bdCmd[0], [...bdCmd.slice(1), 'export'], repo);
  const paths = statusPaths(repo);
  const unexpected = paths.filter(path => !allowedBeadsPath(path));
  if (unexpected.length) throw new Error(`bd export changed unexpected files: ${unexpected.join(', ')}`);
  if (paths.length) {
    run('git', ['add', '--', '.beads/issues.jsonl'], repo);
    run('git', ['commit', '-m', 'chore: export beads issues'], repo);
  }
  const afterCommit = statusPaths(repo);
  const unexpectedAfterCommit = afterCommit.filter(path => !allowedBeadsPath(path));
  if (unexpectedAfterCommit.length) {
    const message = `base repo dirty after bd export commit: ${unexpectedAfterCommit.join(', ')}`;
    fs.mkdirSync(path.dirname(failurePath), { recursive: true });
    fs.writeFileSync(failurePath, `${JSON.stringify({ taskId, runId, phase: 'bd-export', error: message, commit: run('git', ['rev-parse', 'HEAD'], repo), dirtyPaths: unexpectedAfterCommit, recordedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    console.error(`BD EXPORT TAIL FAILURE RECORDED: ${failurePath}`);
    process.exit(0); // Let report and cleanup run; report keeps the failed verdict.
  }
  const sha = run('git', ['rev-parse', 'HEAD'], repo);
  console.log(`BD EXPORT OK ${sha}`);
} catch (e) { console.error(`BD EXPORT FAIL: ${e.message}`); process.exit(1); }
