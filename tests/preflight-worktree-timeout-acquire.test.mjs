// r10-C4 split of tests/preflight-worktree.test.mjs (the file exceeded the 30 s standalone
// budget): the TF_MVP_WORKTREE_TIMEOUT_MS plumbing and the acquireWorkspace path (T1-T8 plus the
// parallel-10way base-SHA race).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initRepo, initRepoWithOrigin, restoreTimeoutEnv } from './fixtures/preflight-worktree-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');
const { acquireWorkspace, prepareWorkspace, worktreeAddTimeoutMs, WORKTREE_ADD_TIMEOUT_DEFAULT_MS, GIT_CALL_TIMEOUT_MS } = await import(pathToFileURL(preflight));

// --- TF_MVP_WORKTREE_TIMEOUT_MS (pi-agile-bzb.1) ---------------------------------------------
// The `git worktree add` call runs under an env-overridable timeout (default 30 s). These tests pin
// the plumbing end to end: env parsing, the third git argument, the timeout error shape, the
// explicit HEAD check on the reuse path, and the unchanged retry/backoff schedule.

test('T1 worktreeAddTimeoutMs: default 120000 ms, env override, invalid values throw naming the variable', () => {
  assert.equal(WORKTREE_ADD_TIMEOUT_DEFAULT_MS, 120000);
  assert.equal(worktreeAddTimeoutMs({}), 120000);
  assert.equal(worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: '' }), 120000, 'an empty value keeps the default');
  assert.equal(GIT_CALL_TIMEOUT_MS, 30000, 'ordinary git calls keep the 30 s deadline');
  assert.equal(worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: '180000' }), 180000);
  for (const bad of ['abc', '0', '-5', '1.5']) {
    assert.throws(() => worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: bad }),
      (error) => error.message.includes('TF_MVP_WORKTREE_TIMEOUT_MS'),
      `invalid value "${bad}" must throw naming the variable`);
  }
});

test('T2 the worktree-add call receives the timeout as its third git argument', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-timeout-arg-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const record = (expectedTimeout) => {
      const addCalls = [];
      const gitSpy = (cwd, args, timeoutMs) => {
        if (args[0] === 'worktree' && args[1] === 'add') {
          addCalls.push(timeoutMs);
          return { status: 0, stdout: '', stderr: '' };
        }
        return git(args, cwd);
      };
      const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t2', head: sha, git: gitSpy, sleep() {}, log() {} });
      assert.equal(outcome.mode, 'created');
      assert.deepEqual(addCalls, [expectedTimeout], `the add call must carry timeout ${expectedTimeout}`);
    };
    delete process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
    record(120000);
    process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '180000';
    record(180000);
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T3 the preflight source documents TF_MVP_WORKTREE_TIMEOUT_MS and its 120 s default', () => {
  const source = fs.readFileSync(preflight, 'utf8');
  assert.match(source, /WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120_000/);
  const commentLine = source.split(/\r?\n/).find((line) => line.includes('TF_MVP_WORKTREE_TIMEOUT_MS') && line.trimStart().startsWith('//'));
  assert.ok(commentLine, 'a comment must document TF_MVP_WORKTREE_TIMEOUT_MS');
  assert.match(commentLine, /120 s/, 'the documenting comment must state the 120 s default');
});

test('T4 a healthy pre-created worktree is reused without any worktree-add call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-reuse-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/t4', worktree]).status, 0);
    const calls = [];
    const gitSpy = (cwd, args) => {
      calls.push(args);
      return git(args, cwd);
    };
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t4', head: sha, git: gitSpy, sleep() {}, log() {} });
    assert.equal(outcome.mode, 'reused');
    assert.equal(calls.filter((args) => args[0] === 'worktree' && args[1] === 'add').length, 0,
      'the reuse path must not run git worktree add');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T5 a reused worktree without a resolvable HEAD fails naming the path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-nohead-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/t5', worktree]).status, 0);
    const gitSpy = (cwd, args) => {
      if (cwd === worktree && args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { status: 128, stdout: '', stderr: 'fatal: bad revision' };
      }
      return git(args, cwd);
    };
    assert.throws(() => acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t5', head: sha, git: gitSpy, sleep() {}, log() {} }),
      (error) => {
        assert.match(error.message, /no resolvable HEAD/);
        assert.ok(error.message.includes(worktree), 'the error must name the worktree path');
        return true;
      });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T7 a timing-out worktree add reports command, timeout value and stderr after all attempts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-timeout-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    let addAttempts = 0;
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        addAttempts += 1;
        // The measured shape on Node v22 Windows: { status: null, signal: 'SIGTERM', error: ETIMEDOUT }.
        return {
          status: null,
          signal: 'SIGTERM',
          error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
          stdout: '',
          stderr: '',
        };
      }
      return git(args, cwd);
    };
    let thrown;
    try {
      process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '1';
      acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t7', head: sha, git: gitSpy, sleep() {}, log() {} });
    } catch (error) { thrown = error; }
    assert.ok(thrown, 'the acquisition must fail');
    assert.equal(addAttempts, 3, 'all three attempts must run');
    assert.match(thrown.message, /git worktree add/);
    assert.match(thrown.message, /timed out after 1 ms/);
    assert.match(thrown.message, /stderr:/);
    assert.match(thrown.message, /after 3 attempts/);
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T8 the retry schedule is unchanged: three attempts with 500/2000/5000 ms backoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-backoff-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    let addAttempts = 0;
    const sleeps = [];
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        addAttempts += 1;
        return { status: 1, stdout: '', stderr: `fake add failure #${addAttempts}` };
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') return { status: 1, stdout: '', stderr: '' };
      return git(args, cwd);
    };
    let thrown;
    try {
      acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t8', head: sha, git: gitSpy, sleep: (ms) => sleeps.push(ms), log() {} });
    } catch (error) { thrown = error; }
    assert.ok(thrown, 'the acquisition must fail');
    assert.equal(addAttempts, 3);
    assert.deepEqual(sleeps, [500, 2000, 5000], 'the backoff schedule must be unchanged');
    for (const n of [1, 2, 3]) assert.match(thrown.message, new RegExp(`fake add failure #${n}`), `attempt ${n} stderr must be listed`);
    assert.match(thrown.message, /exit code: 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// parallel-10way: prepareWorkspace must stamp AND check out the RECORDED base SHA, not a re-resolved
// HEAD. A concurrent merge can move main between prepareWorkspace's `rev-parse HEAD` and the worktree
// creation; using the recorded SHA keeps base-sha.txt equal to the worktree's checkout. This test
// exercises the full prepareWorkspace path (not just acquireWorkspace) and advances main right before
// the worktree-add call, then requires both the stamp and the worktree HEAD to equal the pre-move SHA.
// Mutating either SHA handoff (prepareWorkspace not passing `head`, or addWorktreeWithRetry re-resolving
// HEAD) turns this test red.
test('parallel-10way: prepareWorkspace stamps and checks out the recorded base SHA even when main moves before the add', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-race-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const blockerDir = path.join(repo, '.pi', 'agile-focus-blockers', 'race');
    // Inject a git that advances main (a concurrent merge lands a new commit) right before the
    // worktree-add call, simulating main moving between prepareWorkspace's base-SHA read and creation.
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        assert.equal(git(['commit', '--allow-empty', '-qm', 'concurrent merge moved main']).status, 0);
      }
      return git(args, cwd);
    };
    const prepared = prepareWorkspace({ repo, worktree, branch: 'tf-campaign/race', taskId: 'race', runId: 'run-race', blockerDir, git: gitSpy, log() {} });
    assert.equal(prepared.mode, 'created');
    // Both the stamp and the worktree checkout must equal the RECORDED base SHA (commit A), not the
    // moved HEAD (commit B).
    assert.equal(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim(), sha,
      'base-sha.txt must equal the pre-move SHA');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha,
      'the worktree HEAD must equal the recorded base SHA even when main moved before the add');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});