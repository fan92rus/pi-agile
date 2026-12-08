import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { withLock, parseLockWaitMs } from './merge-lock.mjs';
import { classifyChanges, describeChangeSetProblem } from './lib/change-set.mjs';
import { parseCommand } from './lib/test-command.mjs';
import { suiteEnv } from './lib/suite-env.mjs';
const fail = (m) => { console.error(`GATES FAIL: ${m}`); process.exit(1); };
const mode = process.argv[2];
if (!['full', 'retry', 'quick'].includes(mode)) fail('mode must be full, retry, or quick');
const runId = String(process.env.TF_MVP_RUN_ID || '');
const logStamp = /^[A-Za-z0-9._-]+$/.test(runId) ? `GATES RUN ${runId}\n` : '';
// Validate the shared suite-lock wait at phase start (audit 2026-12-04, leaf pi-agile-7c6.2):
// 'abc' used to become a NaN deadline and withLock waited on `Date.now() > NaN` forever, so
// the phase template killed gates inside the window. One parser, shared with merge.mjs.
// quick never waits, so it is exempt.
let waitMs;
if (mode !== 'quick') {
  try { waitMs = parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS); }
  catch (e) { fail(e.message); }
}
const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const git = (args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
const baseFile = path.join(cwd, '.taskflow-mvp', 'base-sha.txt');
if (!fs.existsSync(baseFile)) fail('base SHA file missing');
const base = fs.readFileSync(baseFile, 'utf8').trim();
const diff = git(['diff', '--name-only', base, '--', '.']);
if (diff.error || diff.status !== 0) fail(`git diff failed: ${diff.stderr || diff.error?.message}`);
const files = diff.stdout.split(/\r?\n/).filter(Boolean).map(s => s.replaceAll('\\', '/'));
const hints = (process.env.TF_MVP_FILES_HINT || '').split(',').map(s => s.trim().replaceAll('\\', '/')).filter(Boolean);
if (!hints.length) fail('TF_MVP_FILES_HINT is empty');
// One rule, shared with merge.mjs: `.beads/` is br's own side effect (it re-exports issues.jsonl on
// every invocation, including the planner's reads), `.taskflow-mvp/` is the leaf's bookkeeping and
// never part of a change set, everything else must be inside the Files hint.
const changeSet = classifyChanges({ changed: files, hints });
const changeProblem = describeChangeSetProblem(changeSet);
if (changeProblem) fail(changeProblem);
const commits = git(['rev-list', '--count', `${base}..HEAD`]);
if (commits.error || commits.status !== 0 || Number(commits.stdout.trim()) > 0) fail('commits exist above base SHA');
if (mode !== 'quick') {
  const raw = process.env.TF_MVP_TEST_COMMAND || 'npm test';
  let parsed;
  try { parsed = parseCommand(raw); } catch (e) { fail(e.message); }
  const { executable, args, useShell } = parsed;
  // The unit suite deliberately excludes the integration tests (they spawn real pi processes). When a
  // leaf EDITS one of those files, though, its own tests must run somewhere: nobody else will prove
  // them before the merge. So the gate adds exactly the test files this leaf changed.
  const changedTests = changeSet.scoped.filter((file) => /^tests\/.*\.test\.mjs$/.test(file));
  const runChangedTests = (env) => {
    if (!changedTests.length) return { passed: true };
    const runner = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...changedTests], {
      cwd, encoding: 'utf8', windowsHide: true, env,
    });
    const log = `${runner.stdout || ''}${runner.stderr || ''}`;
    fs.appendFileSync(path.join(cwd, '.taskflow-mvp', 'gates.log'), `\n=== changed tests: ${changedTests.join(' ')}\n${log}`, 'utf8');
    if (runner.error || runner.status !== 0) {
      const failing = log.split(/\r?\n/).filter((line) => /^not ok /.test(line)).slice(0, 10);
      const detail = failing.length ? `\nfailing tests:\n${failing.join('\n')}` : '';
      return { passed: false, message: `changed test files failed: ${changedTests.join(', ')}${detail}` };
    }
    return { passed: true };
  };
  const runSuite = () => {
    // The suite sees an operator's environment; only the lock handshake survives (lib/suite-env.mjs).
    const env = suiteEnv(process.env);
    const test = spawnSync(executable, args, { cwd, encoding: 'utf8', shell: useShell, windowsHide: true, env });
    const log = `${test.stdout || ''}${test.stderr || ''}`;
    fs.mkdirSync(path.join(cwd, '.taskflow-mvp'), { recursive: true });
    const prior = mode === 'retry' && fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    const failurePrefix = prior.startsWith('GATES FAIL:') ? prior.split(/\r?\n/, 1)[0] + '\n' : '';
    fs.writeFileSync(logFile, `${failurePrefix}${logStamp}${log}`, 'utf8');
    if (test.error || test.status !== 0) {
      const failing = log.split(/\r?\n/).filter((line) => /^not ok /.test(line)).slice(0, 10);
      const detail = failing.length ? `\nfailing tests:\n${failing.join('\n')}` : '';
      return { passed: false, message: `tests failed: ${(test.error?.message || `exit ${test.status}`).trim()}${detail}` };
    }
    return runChangedTests(env);
  };
  // Leaves run in parallel worktrees on one machine: two full suites at once
  // starve the tests that spawn real child processes (RPC, release gate) and
  // turn a green leaf red for no reason. One suite at a time, machine-wide.
  // Budget rule (review 2026-12-03): the default wait + one full suite run (~360s)
  // must stay inside the gates phase template budget (1500000, pinned by
  // tests/campaign-timeouts.test.mjs) — a template-kill mid-suite loses gates.log
  // state mid-run. The wait also applies to merge.mjs which runs up to TWO suites.
  const suiteLock = process.env.TF_MVP_TEST_LOCK || path.join(os.tmpdir(), 'pi-agile-test-suite.lock');
  // A suite can contain a test that launches a campaign whose leaf runs gates again: that nested
  // run must recognise the lock its ancestor holds instead of waiting for it (ic2, 2026-12-01).
  const SUITE_LOCK_OWNER_ENV = 'TF_MVP_TEST_LOCK_OWNER';
  const logFile = path.join(cwd, '.taskflow-mvp', 'gates.log');
  if (mode === 'retry' && !fs.existsSync(logFile)) fail('initial gates.log is missing');
  const priorFailure = mode === 'retry'
    && fs.readFileSync(logFile, 'utf8').startsWith('GATES FAIL:');
  if (mode === 'retry' && !priorFailure) {
    const existingLog = fs.readFileSync(logFile, 'utf8');
    fs.appendFileSync(logFile, `${existingLog.endsWith('\n') || !existingLog ? '' : '\n'}${logStamp}GATES OK\n`, 'utf8');
    console.log('GATES OK');
  } else {
    const result = await withLock(suiteLock, runSuite, { waitMs, ownerEnv: SUITE_LOCK_OWNER_ENV });
    if (!result.passed) {
      const priorLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      fs.writeFileSync(logFile, `GATES FAIL: ${result.message}\n${logStamp}${priorLog}`, 'utf8');
      if (mode === 'full') console.log(JSON.stringify({ needsRepair: true, reason: result.message }));
      else fail('tests still fail after repair');
    } else {
      fs.appendFileSync(logFile, `${logStamp}GATES OK\n`, 'utf8');
      console.log(mode === 'full' ? JSON.stringify({ needsRepair: false }) : 'GATES OK');
    }
  }
} else {
  console.log('GATES OK');
}
