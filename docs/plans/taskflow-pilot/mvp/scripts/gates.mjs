import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { withLock } from './merge-lock.mjs';
const fail = (m) => { console.error(`GATES FAIL: ${m}`); process.exit(1); };
const mode = process.argv[2];
if (!['full', 'quick'].includes(mode)) fail('mode must be full or quick');
const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const git = (args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
const baseFile = path.join(cwd, '.taskflow-mvp', 'base-sha.txt');
if (!fs.existsSync(baseFile)) fail('base SHA file missing');
const base = fs.readFileSync(baseFile, 'utf8').trim();
const diff = git(['diff', '--name-only', base, '--', '.']);
if (diff.error || diff.status !== 0) fail(`git diff failed: ${diff.stderr || diff.error?.message}`);
const files = diff.stdout.split(/\r?\n/).filter(Boolean).map(s => s.replaceAll('\\', '/'));
const hints = (process.env.TF_MVP_FILES_HINT || '').split(',').map(s => s.trim().replaceAll('\\', '/')).filter(Boolean);
for (const file of files) {
  // `.beads/` is rewritten by bd on every invocation, including plain reads (it re-exports
  // issues.jsonl). The plan phase legitimately reads bd, so its side effect is not leaf work:
  // measured 2026-12-01, a leaf died with "forbidden changed file: .beads/issues.jsonl" merely
  // because the planner ran bd. What must not happen is a leaf COMMITTING metadata, and merge.mjs
  // still commits only the filesHint allowlist.
  if (file.startsWith('.beads/')) continue;
  if (file.startsWith('.taskflow-mvp/')) fail(`forbidden changed file: ${file}`);
  if (!hints.some(h => file === h || file.startsWith(`${h.replace(/\/$/, '')}/`))) fail(`file outside filesHint: ${file}`);
}
const commits = git(['rev-list', '--count', `${base}..HEAD`]);
if (commits.error || commits.status !== 0 || Number(commits.stdout.trim()) > 0) fail('commits exist above base SHA');
if (mode === 'full') {
  const raw = process.env.TF_MVP_TEST_COMMAND || 'npm test';
  const parts = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  const argv = parts.map(s => s.replace(/^(['"])(.*)\1$/, '$2'));
  if (!argv.length) fail('testCommand is empty');
  const executable = process.platform === 'win32' && argv[0] === 'npm' ? 'npm.cmd' : argv[0];
  const useShell = process.platform === 'win32' && executable.endsWith('.cmd');
  const runSuite = () => {
    // The suite must see an operator's environment, not a leaf's. A leaf carries TF_MVP_* (its own
    // phase contract) and the taskflow runner's PI_TASKFLOW_*/TASKFLOW_* pins, and tests that spawn
    // their own campaign inherit them: measured 2026-12-01, the RPC campaign tests failed inside a
    // leaf gate with "No API key found for openai-codex" (a model fallback) and with the nested
    // fixture leaf reporting status "missing", while the same tests pass standalone. A gate that
    // tests a polluted environment measures the pipeline, not the code.
    const suiteEnv = { ...process.env };
    // Keep the suite-lock handshake: withLock publishes its owner token so a suite that launches a
    // campaign cannot queue behind its own ancestor. Everything else about the leaf is stripped.
    const keep = /^TF_MVP_TEST_LOCK(_OWNER|_WAIT_MS)?$/;
    for (const key of Object.keys(suiteEnv)) {
      if (keep.test(key)) continue;
      if (/^(TF_MVP_|TASKFLOW_|PI_TASKFLOW_)/.test(key)) delete suiteEnv[key];
    }
    const test = spawnSync(executable, argv.slice(1), { cwd, encoding: 'utf8', shell: useShell, windowsHide: true, env: suiteEnv });
    const log = `${test.stdout || ''}${test.stderr || ''}`;
    fs.mkdirSync(path.join(cwd, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.taskflow-mvp', 'gates.log'), log, 'utf8');
    if (test.error || test.status !== 0) fail(`tests failed: ${(test.error?.message || `exit ${test.status}`).trim()}`);
  };
  // Leaves run in parallel worktrees on one machine: two full suites at once
  // starve the tests that spawn real child processes (RPC, release gate) and
  // turn a green leaf red for no reason. One suite at a time, machine-wide.
  const suiteLock = process.env.TF_MVP_TEST_LOCK || path.join(os.tmpdir(), 'pi-agile-test-suite.lock');
  const waitMs = Number(process.env.TF_MVP_TEST_LOCK_WAIT_MS || 1800000);
  // A suite can contain a test that launches a campaign whose leaf runs gates again: that nested
  // run must recognise the lock its ancestor holds instead of waiting for it (ic2, 2026-12-01).
  const SUITE_LOCK_OWNER_ENV = 'TF_MVP_TEST_LOCK_OWNER';
  if (fs.existsSync(suiteLock)) console.log(`GATES: another full suite holds ${suiteLock}; waiting up to ${Math.round(waitMs / 1000)}s`);
  await withLock(suiteLock, runSuite, { waitMs, ownerEnv: SUITE_LOCK_OWNER_ENV });
}
console.log('GATES OK');
