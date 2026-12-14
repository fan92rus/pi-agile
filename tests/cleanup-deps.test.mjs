// A campaign worktree gets the base repo's node_modules as a directory link (preflight). Removing
// such a worktree with `git worktree remove --force` is a recursive delete, and on Windows it walks
// through the link into the TARGET: measured 2026-12-01, deleting two campaign worktrees emptied
// the base repo's node_modules (0 entries) and every later import failed. cleanup.mjs must unlink
// the link first and refuse to report success if the base dependencies disappeared.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cleanup = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'cleanup.mjs');

test('retained-worktree cleanup (KEEP_WORKTREE=1) rescues pending leaf work onto the branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-rescue-'));
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'base']).status, 0);
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-focus/rescue-leaf', worktree, 'HEAD']).status, 0);

    // d1pa: a blocked-before-merge leaf leaves edits behind; retention must rescue them.
    fs.writeFileSync(path.join(worktree, 'a.txt'), 'modified\n');
    fs.appendFileSync(path.join(worktree, 'README.md'), '# edited\n');
    const meta = path.join(worktree, '.taskflow-mvp');
    fs.mkdirSync(meta, { recursive: true });
    fs.writeFileSync(path.join(meta, 'scratch.tmp'), 'bookkeeping stays out of the rescue commit\n');

    const result = spawnSync(process.execPath, [cleanup], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: 'tf-focus/rescue-leaf', TF_MVP_TASK_ID: 'rescue-1', TF_MVP_KEEP_WORKTREE: '1' },
    });
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, `cleanup failed: ${text}`);
    assert.match(text, /CLEANUP: rescued 2 pending path\(s\) onto tf-focus\/rescue-leaf/, 'the rescue commit must name what it preserved');
    const log = git(['log', '--format=%s', '-1'], worktree).stdout.trim();
    assert.match(log, /^chore\(rescue\): preserve uncommitted leaf work \(rescue-1 legacy\)$/);
    const dirty = git(['status', '--porcelain'], worktree).stdout;
    assert.deepEqual(dirty.trim().split(/\r?\n/).filter(Boolean), ['?? .taskflow-mvp/'], 'only the bookkeeping directory may remain uncommitted');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cleanup copies gates.log byte-for-byte, including named failure details, before releasing the worktree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-deps-'));
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');

    // Dependencies live in the base repo; the worktree only links to them.
    const depDir = path.join(repo, 'node_modules', 'dep');
    fs.mkdirSync(depDir, { recursive: true });
    fs.writeFileSync(path.join(depDir, 'index.js'), 'module.exports = 1;\n');
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'base']).status, 0);
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/leaf', worktree, 'HEAD']).status, 0);

    const linked = path.join(worktree, 'node_modules');
    fs.symlinkSync(path.join(repo, 'node_modules'), linked, process.platform === 'win32' ? 'junction' : 'dir');
    const meta = path.join(worktree, '.taskflow-mvp');
    fs.mkdirSync(meta, { recursive: true });
    fs.writeFileSync(path.join(meta, 'result.json'), '{"status":"merged"}\n');
    const gatesLog = Buffer.from('GATES FAIL: tests still fail after repair\nnot ok 7 - named failing test\n');
    fs.writeFileSync(path.join(meta, 'gates.log'), gatesLog);

    const result = spawnSync(process.execPath, [cleanup], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_REPO: repo,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_BRANCH: 'tf-campaign/leaf',
        TF_MVP_TASK_ID: 'leaf-1',
      },
    });
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, `cleanup failed: ${text}`);
    assert.match(text, /unlinked the worktree node_modules link/, 'the link must be removed before the tree');
    assert.equal(fs.existsSync(worktree), false, 'the worktree is gone');
    assert.equal(fs.existsSync(path.join(repo, 'node_modules', 'dep', 'index.js')), true,
      'the base repo must keep its dependencies through a worktree removal');
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    assert.equal(fs.existsSync(path.join(results, 'leaf-1.json')), true,
      'the result artifact is still copied out');
    for (const name of ['leaf-1.gates.log', 'leaf-1.legacy.gates.log']) {
      assert.deepEqual(fs.readFileSync(path.join(results, name)), gatesLog,
        `${name} preserves GATES FAIL and named failing-test details byte-for-byte`);
    }

    const missingWorktree = path.join(dir, 'wt-missing-log');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/leaf-missing', missingWorktree, 'HEAD']).status, 0);
    fs.mkdirSync(path.join(missingWorktree, '.taskflow-mvp'), { recursive: true });
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'leaf-missing.json'), '{"status":"stale"}');
    fs.writeFileSync(path.join(results, 'leaf-missing.run-2.json'), '{"status":"stale"}');
    const missing = spawnSync(process.execPath, [cleanup], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: missingWorktree,
        TF_MVP_BRANCH: 'tf-campaign/leaf-missing', TF_MVP_TASK_ID: 'leaf-missing', TF_MVP_RUN_ID: 'run-2' },
    });
    const missingText = missing.stdout + missing.stderr;
    assert.equal(missing.status, 0, `cleanup without gates.log failed: ${missingText}`);
    assert.match(missingText, /gates log absent; skipping copy/, 'absent gates.log has a named no-op diagnostic');
    assert.match(missingText, /result artifact absent; removed stale repo copy/, 'absent result removes stale shared copy');
    assert.match(missingText, /result artifact absent; removed stale run-scoped copy/, 'absent result removes stale run-scoped copy');
    assert.equal(fs.existsSync(path.join(results, 'leaf-missing.json')), false);
    assert.equal(fs.existsSync(path.join(results, 'leaf-missing.run-2.json')), false);
    assert.equal(fs.existsSync(path.join(results, 'leaf-missing.gates.log')), false);
    assert.equal(fs.existsSync(path.join(results, 'leaf-missing.run-2.gates.log')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
