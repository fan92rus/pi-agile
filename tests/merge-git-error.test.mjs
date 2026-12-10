// k2eg.13: the merge error path must name the child exit code and distinguish a stale
// .git/index.lock from a real git failure. The phnm incident-2 (run mxh8xk6a) died with
// "base repo is dirty and the WIP cannot be stashed: " and an empty detail because git stash
// exited 1 against a stale zero-byte index.lock left by a killed process. gitFailureDetail now
// prints the exit code and names the lock; this lock fixture pins that contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(import.meta.url), '..');

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r;
}

test('a stale index.lock is named with its exit code when the operator WIP cannot be stashed', async (t) => {
  const { stashOperatorWip } = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'base']);
  // Dirty the tree so stashOperatorWip reaches the stash path instead of returning early.
  fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
  // A stale zero-byte index.lock (the phnm incident-2 shape) blocks index writes.
  fs.writeFileSync(path.join(repo, '.git', 'index.lock'), '');
  assert.throws(() => stashOperatorWip(repo, 'tf-x'), (error) => {
    assert.match(error.message, /index\.lock/, `message must name the lock: ${error.message}`);
    assert.match(error.message, /git exited \d+/, `message must carry the exit code: ${error.message}`);
    return true;
  });
});

test('a clean repo with no lock stashes without naming a lock', async (t) => {
  const { stashOperatorWip } = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-nolock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'base']);
  // A clean repo returns early (no operator dirt), so no lock is ever consulted.
  const result = stashOperatorWip(repo, 'tf-x');
  assert.equal(result.stashed, false, 'a clean repo has nothing to stash');
});