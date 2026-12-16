// Shared fixture helpers for the split preflight-worktree parts (r10-C4 split of
// tests/preflight-worktree.test.mjs — the file exceeded the 30 s standalone budget). The repo
// builders below were file-local in the original; parts 2-4 use them, so they live here once
// instead of being copied per part.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

export function initRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  return { repo, git, sha: git(['rev-parse', 'HEAD']).stdout.trim() };
}

export function initRepoWithOrigin(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  const origin = path.join(dir, 'origin.git');
  assert.equal(git(['init', '-q']).status, 0);
  assert.equal(git(['init', '-q', '--bare', origin]).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  git(['branch', '-M', 'main']);
  assert.equal(git(['remote', 'add', 'origin', origin]).status, 0);
  assert.equal(git(['push', '-q', '-u', 'origin', 'main']).status, 0);
  return { repo, git, shaA: git(['rev-parse', 'HEAD']).stdout.trim() };
}

export const restoreTimeoutEnv = (previous) => {
  if (previous === undefined) delete process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  else process.env.TF_MVP_WORKTREE_TIMEOUT_MS = previous;
};