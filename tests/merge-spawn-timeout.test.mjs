// Scope extension se8c-F7 (2026-12-16): the legacy suite spawn in merge.mjs had no timeout, so a
// hung suite could only be stopped by the merge phase template (1800000 ms). A template kill skips
// the script's finally block, which is where restoreOperatorWip runs — the operator's WIP was lost
// silently, and the merge lock was orphaned (audit 2026-12-03). Bounding the spawn makes the
// script reach its own failure path: loud error, nonzero exit, WIP restored.
//
// Mutation proof: removing `timeout:` from the legacy spawn reds test 1 (the run hangs past the
// override instead of failing); swallowing the timeout error instead of throwing reds tests 1-2.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSuiteTimeoutMs, DEFAULT_SUITE_TIMEOUT_MS } from '../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const mergeScript = path.join(scripts, 'merge.mjs');

// The override the fixtures bind. Small enough to keep the suite fast, large enough that git work
// finishing before it cannot be mistaken for the timeout.
const TIMEOUT_OVERRIDE_MS = 3000;

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout.trim();
}

/** One base repo holding operator WIP + a leaf worktree with an uncommitted change to merge. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-spawn-timeout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
  fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
  fs.writeFileSync(path.join(worktree, 'main.txt'), 'base\nleaf\n');
  // Operator WIP in the base repo: the stash window this timeout has to protect.
  fs.writeFileSync(path.join(repo, 'operator.txt'), 'my wip\n');
  return { dir, repo, worktree };
}

function runMerge(fx, envExtra = {}) {
  return spawnSync(process.execPath, [mergeScript], {
    cwd: fx.worktree, encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_REPO: fx.repo,
      TF_MVP_WORKTREE_CWD: fx.worktree,
      TF_MVP_BRANCH: 'leaf',
      TF_MVP_TEST_COMMAND: 'node -e "setTimeout(() => {}, 120000)"',
      TF_MVP_TEST_TIMEOUT_MS: String(TIMEOUT_OVERRIDE_MS),
      // Fixture-local suite lock: the machine-wide default is shared with every other leaf.
      TF_MVP_TEST_LOCK: path.join(fx.dir, 'suite.lock'),
      ...envExtra,
    },
  });
}

test('a hung suite hits the spawn timeout, fails loudly and still restores the operator WIP', (t) => {
  const fx = fixture(t);
  const started = Date.now();
  const result = runMerge(fx);
  const elapsed = Date.now() - started;
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, `the hang must fail the merge, got status ${result.status}\n${output}`);
  assert.match(output, /MERGE FAIL/);
  // The error names what hung and for how long — an opaque ETIMEDOUT would send the operator
  // hunting for which command it was.
  assert.match(output, /testCommand timed out after 3000ms/, output);
  assert.match(output, /setTimeout/, 'the error names the suite command');
  // The kill landed on the override, not on the suite's own 120s: the template never had to act.
  assert.ok(elapsed < 60000, `the run must end on the spawn timeout, took ${elapsed}ms`);
  // The restore ran: WIP is back in the tree and the stash is empty.
  assert.equal(fs.readFileSync(path.join(fx.repo, 'operator.txt'), 'utf8').replace(/\r\n/g, '\n'), 'my wip\n',
    'the operator WIP survived the timeout');
  assert.equal(git(fx.repo, ['stash', 'list']), '', 'the stash is fully restored, nothing left behind');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false,
    'no commit handoff for a merge that never landed');
});

test('an ordinary suite failure is unchanged by the timeout: same message shape, WIP restored', (t) => {
  const fx = fixture(t);
  const result = runMerge(fx, { TF_MVP_TEST_COMMAND: 'node -e "process.exit(3)"' });
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /MERGE FAIL/);
  assert.match(output, /testCommand failed \(3\)/, `the non-timeout failure keeps its message: ${output}`);
  assert.doesNotMatch(output, /timed out/, 'a fast failure is not reported as a timeout');
  assert.equal(fs.readFileSync(path.join(fx.repo, 'operator.txt'), 'utf8').replace(/\r\n/g, '\n'), 'my wip\n');
  assert.equal(git(fx.repo, ['stash', 'list']), '');
});

test('the suite timeout override is validated at phase start, naming the variable', () => {
  // Same contract as parseLockWaitMs: a bad override fails here rather than becoming an unbounded
  // spawn (the exact shape this timeout exists to remove) or an immediate kill.
  assert.equal(parseSuiteTimeoutMs(undefined), DEFAULT_SUITE_TIMEOUT_MS);
  assert.equal(parseSuiteTimeoutMs(''), DEFAULT_SUITE_TIMEOUT_MS);
  assert.equal(parseSuiteTimeoutMs('1500'), 1500);
  for (const value of ['abc', '0', '-1', '1.5', 'NaN', 'Infinity']) {
    assert.throws(() => parseSuiteTimeoutMs(value), (error) => {
      assert.match(error.message, /TF_MVP_TEST_TIMEOUT_MS/, 'the error names the variable');
      assert.ok(error.message.includes(value), `the error names the bad value, got: ${error.message}`);
      return true;
    }, `parseSuiteTimeoutMs(${value}) must throw`);
  }
  // A bad override must fail the phase before any mutation, not at the first suite run.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-spawn-timeout-env-'));
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo);
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 't@t.test']);
    git(repo, ['config', 'user.name', 'T']);
    fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    const baseSha = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
    fs.writeFileSync(path.join(worktree, 'main.txt'), 'base\nleaf\n');
    const result = spawnSync(process.execPath, [mergeScript], {
      cwd: worktree, encoding: 'utf8', windowsHide: true,
      env: {
        ...process.env,
        TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: 'leaf',
        TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
        TF_MVP_TEST_TIMEOUT_MS: 'abc',
        TF_MVP_TEST_LOCK: path.join(dir, 'suite.lock'),
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /TF_MVP_TEST_TIMEOUT_MS must be a positive integer/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});