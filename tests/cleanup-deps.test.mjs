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

test('cleanup unlinks the shared node_modules before removing the worktree', () => {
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
    assert.equal(fs.existsSync(path.join(repo, '.pi', 'taskflows', 'results', 'leaf-1.json')), true,
      'the result artifact is still copied out');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
