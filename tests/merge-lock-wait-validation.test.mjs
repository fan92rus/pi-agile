// TF_MVP_TEST_LOCK_WAIT_MS used to be parsed as `Number(env || 600000)` in both merge.mjs and
// gates.mjs: 'abc' became a NaN deadline, '-1' a deadline in the past, and withLock compared
// `Date.now() > NaN` forever — an invalid value hung the phase until its template killed it
// inside the merge window, skipping the operator-stash restore and orphaning the merge lock
// (audit 2026-12-04, leaf pi-agile-7c6.2). The shared parser rejects every invalid form at
// phase start, and withLock itself refuses a non-positive-integer waitMs.
//
// Mutation proof (acceptance 4): reverting the parser to `Number(...)` reds the parser tests
// below; removing the withLock guard reds the fail-fast test; reverting a call site to
// `Number(env || 600000)` reds the gates/merge spawn tests (the error no longer names the
// variable) and the campaign-timeouts shared-parser pins.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withLock, parseLockWaitMs, DEFAULT_LOCK_WAIT_MS } from '../docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mvp = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp');
const gatesScript = path.join(mvp, 'scripts', 'gates.mjs');
const mergeScript = path.join(mvp, 'scripts', 'merge.mjs');
const integrationScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'integration.mjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'merge-lock-wait-test-'));
}

test('the shared parser accepts positive-integer waits and applies the default', () => {
  assert.ok(Number.isSafeInteger(DEFAULT_LOCK_WAIT_MS) && DEFAULT_LOCK_WAIT_MS > 0);
  assert.equal(parseLockWaitMs('600000'), 600000);
  assert.equal(parseLockWaitMs('1'), 1);
  assert.equal(parseLockWaitMs(120000), 120000);
  assert.equal(parseLockWaitMs(undefined), DEFAULT_LOCK_WAIT_MS);
  assert.equal(parseLockWaitMs(''), DEFAULT_LOCK_WAIT_MS);
});

test('the shared parser rejects NaN, zero, negative, fractional and overflow waits, naming the variable and the bad value', () => {
  const bad = ['abc', '0', '-0', '-1', '1.5', '-0.5', 'NaN', 'Infinity', '1e21', '9007199254740993'];
  for (const value of bad) {
    assert.throws(
      () => parseLockWaitMs(value),
      (error) => {
        assert.match(error.message, /TF_MVP_TEST_LOCK_WAIT_MS/, 'the error must name the variable');
        assert.ok(error.message.includes(value), `the error must name the bad value, got: ${error.message}`);
        return true;
      },
      `parseLockWaitMs(${value}) must throw`,
    );
  }
});

test('the parser supports caller-specific defaults while retaining the shared default', () => {
  assert.equal(parseLockWaitMs(undefined), 600000);
  assert.equal(parseLockWaitMs('', 1_800_000), 1_800_000);
  assert.equal(parseLockWaitMs('120000', 1_800_000), 120000);
});

test('integration fails before acquiring the lock for invalid TF_MVP_TEST_LOCK_WAIT_MS', () => {
  const dir = tempDir();
  const lock = path.join(dir, 'suite.lock');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: {} }));
  try {
    for (const bad of ['abc', '-1', '0']) {
      const run = spawnSync(process.execPath, [integrationScript, dir], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, TF_MVP_TEST_LOCK: lock, TF_MVP_TEST_LOCK_WAIT_MS: bad },
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.equal(run.status, 1, `integration must exit 1 for ${bad}: ${out.slice(0, 300)}`);
      assert.match(out, /INTEGRATION FAIL: TF_MVP_TEST_LOCK_WAIT_MS/);
      assert.ok(out.includes(bad), `diagnostic must include raw value ${bad}`);
      assert.equal(fs.existsSync(lock), false, 'withLock must not be entered');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withLock fails fast on a non-finite waitMs instead of waiting forever', async () => {
  const dir = tempDir();
  const lock = path.join(dir, 'suite.lock');
  try {
    // A live owner holds the lock: this is the exact state that turned a NaN wait deadline
    // into an endless `Date.now() > NaN` loop (audit 2026-12-04).
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'owner.json'), `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`);
    for (const bad of [NaN, Infinity, -1, 0, 1.5]) {
      let ran = false;
      const attempt = withLock(lock, async () => { ran = true; }, { waitMs: bad });
      const outcome = await Promise.race([
        attempt.then(() => 'resolved', (error) => `rejected: ${error.message}`),
        sleep(2000).then(() => 'still-waiting'),
      ]);
      if (outcome === 'still-waiting') {
        // Regression path: the unguarded loop is spinning on `Date.now() > NaN`. Drop the held
        // lock so its next acquisition attempt succeeds and the orphaned promise settles instead
        // of pinning the test process open; the assertion below then reports the real failure.
        fs.rmSync(lock, { recursive: true, force: true });
        await attempt.catch(() => {});
      }
      assert.match(outcome, /^rejected: .*waitMs/, `waitMs=${String(bad)} must fail fast, got: ${outcome}`);
      assert.equal(ran, false, 'the critical section must never run on an invalid waitMs');
    }
    const owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8'));
    assert.equal(owner.pid, process.pid, 'the invalid waitMs must not touch the held lock');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gates fails at phase start on an invalid TF_MVP_TEST_LOCK_WAIT_MS', () => {
  const dir = tempDir();
  try {
    for (const bad of ['abc', '-1']) {
      // No repo fixture on purpose: the wait is validated before any git work, so the phase
      // must die here with the variable and the bad value named — not later, inside the window.
      const run = spawnSync(process.execPath, [gatesScript, 'full'], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        env: {
          ...process.env,
          TF_MVP_WORKTREE_CWD: dir,
          TF_MVP_TEST_LOCK: path.join(dir, 'suite.lock'),
          TF_MVP_TEST_LOCK_WAIT_MS: bad,
        },
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.equal(run.status, 1, `gates must exit 1 for ${bad}, got ${run.status}: ${out.slice(0, 300)}`);
      assert.match(out, /GATES FAIL: TF_MVP_TEST_LOCK_WAIT_MS/, `the error must name the variable for ${bad}: ${out.slice(0, 300)}`);
      assert.ok(out.includes(bad), `the error must name the bad value ${bad}: ${out.slice(0, 300)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('merge fails at phase start on an invalid TF_MVP_TEST_LOCK_WAIT_MS', () => {
  const dir = tempDir();
  try {
    for (const bad of ['abc', '0']) {
      // The wait is the first statement of the phase, before the repo/branch requirements:
      // a bad value must not reach git, the stash or the lock. The env is blanked so even a
      // regression cannot touch a real repo.
      const run = spawnSync(process.execPath, [mergeScript], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        env: {
          ...process.env,
          TF_MVP_REPO: '',
          TF_MVP_WORKTREE_CWD: dir,
          TF_MVP_BRANCH: '',
          TF_MVP_TEST_LOCK: path.join(dir, 'suite.lock'),
          TF_MVP_TEST_LOCK_WAIT_MS: bad,
        },
      });
      const out = `${run.stdout}${run.stderr}`;
      assert.equal(run.status, 1, `merge must exit 1 for ${bad}, got ${run.status}: ${out.slice(0, 300)}`);
      assert.match(out, /MERGE FAIL: TF_MVP_TEST_LOCK_WAIT_MS/, `the error must name the variable for ${bad}: ${out.slice(0, 300)}`);
      assert.ok(out.includes(bad), `the error must name the bad value ${bad}: ${out.slice(0, 300)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
