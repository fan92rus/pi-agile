import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(process.cwd(), 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'epic-prepare.mjs');

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-prepare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  git(repo, ['add', '--', 'a.txt']);
  git(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return repo;
}

function run(scriptArgs, cwd) {
  const r = spawnSync(process.execPath, [script, ...scriptArgs], { cwd, encoding: 'utf8', windowsHide: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

test('fresh epic prepares OK; a second run resumes instead of refusing', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/e1';
  const worktree = path.join(path.dirname(repo), 'epic-e1').replaceAll('\\', '/');
  const first = run([repo, branch, worktree], repo);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /EPIC PREPARE OK/);
  const second = run([repo, branch, worktree], repo);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /EPIC PREPARE RESUME/, 'relampa class-2: restart adopts its own epic artifacts');
});

test('branch without worktree re-attaches at the existing tip; never resets', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/e2';
  const worktree = path.join(path.dirname(repo), 'epic-e2').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  fs.rmSync(path.join(path.dirname(repo), 'epic-e2'), { recursive: true, force: true });
  git(repo, ['worktree', 'prune']);
  const third = run([repo, branch, worktree], repo);
  assert.equal(third.status, 0, third.out);
  assert.match(third.out, /EPIC PREPARE REATTACH/);
});

test('B1: RESUME refuses a worktree with a different branch checked out', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-b1').split(path.sep).join('/');
  git(repo, ['worktree', 'add', '-b', 'other-branch', wtDir]);
  git(repo, ['branch', 'tf-epic/b1']);
  const r = run([repo, 'tf-epic/b1', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-branch-mismatch/);
});

test('R2: REATTACH refuses to delete a surviving unregistered directory', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-r2').split(path.sep).join('/');
  assert.equal(run([repo, 'tf-epic/r2', wtDir], repo).status, 0);
  // Drop the registration by hand: `git worktree prune` is a no-op while the directory exists.
  fs.rmSync(path.join(repo, '.git', 'worktrees'), { recursive: true, force: true });
  fs.writeFileSync(path.join(path.dirname(repo), 'epic-r2', 'precious.txt'), 'keep me\n');
  const r = run([repo, 'tf-epic/r2', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-dir-exists/);
  assert.ok(fs.existsSync(path.join(path.dirname(repo), 'epic-r2', 'precious.txt')), 'the surviving directory is untouched');
});

test('NIT: a registered-but-missing worktree directory fails with a named error, not ENOENT', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-nit').split(path.sep).join('/');
  assert.equal(run([repo, 'tf-epic/nit', wtDir], repo).status, 0);
  // Keep the registration, drop only the directory: registered-but-missing hits RESUME.
  fs.rmSync(path.dirname(repo).split(path.sep).join('/') + '/epic-nit', { recursive: true, force: true });
  const r = run([repo, 'tf-epic/nit', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-unreadable/);
});
