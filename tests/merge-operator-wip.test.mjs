// 2026-12-03: operator WIP must not kill a leaf merge. Live failure (run mx69lx4x): a few
// uncommitted operator edits failed the whole campaign with 'MERGE GATE FAIL: base repo is not
// clean' after an hour of leaf work. merge.mjs now stashes the WIP around the merge window and
// restores it after; the gate only rejects unexpected .beads dirt.
//
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r;
}

/** One base repo + a leaf worktree holding a one-file change that merges cleanly. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-wip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
  fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
  fs.writeFileSync(path.join(worktree, 'main.txt'), 'base\nleaf\n');
  return { repo, worktree };
}

function runMerge({ repo, worktree }, envExtra = {}) {
  return spawnSync(process.execPath, [path.join(scripts, 'merge.mjs')], {
    cwd: worktree, encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: worktree,
      TF_MVP_BRANCH: 'leaf',
      TF_MVP_FILES_HINT: 'main.txt',
      TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
      ...envExtra,
    },
  });
}

test('merge proceeds with uncommitted operator WIP and restores it afterwards', (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.repo, 'operator.txt'), 'my wip\n');
  const result = runMerge(fx);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stdout, /operator WIP restored from stash/);
  // WIP is back, uncommitted; the merge commit is in history.
  assert.equal(fs.readFileSync(path.join(fx.repo, 'operator.txt'), 'utf8').replace(/\r\n/g, '\n'), 'my wip\n');
  const log = git(fx.repo, ['log', '--oneline']).stdout;
  assert.match(log, /leaf/);
  assert.equal(git(fx.repo, ['status', '--porcelain']).stdout.trim(), '?? operator.txt');
  assert.equal(git(fx.repo, ['stash', 'list']).stdout.trim(), '', 'the stash is fully restored, nothing left behind');
});

test('the operator-WIP stash helpers are named exports of merge.mjs', async () => {
  // Group 3 (agile-focus-worktree 3.1): focus-merge reuses the same stash window helpers.
  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  assert.equal(typeof merge.stashOperatorWip, 'function');
  assert.equal(typeof merge.restoreOperatorWip, 'function');
});

// r8-F13: the legacy rebase path must leave no in-progress rebase state behind - parity with the
// focus-merge abort (focus-merge.mjs runs `rebase --abort` before its REBASE_CONFLICT throw).
test('a conflicting legacy rebase aborts before the failure propagates', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-rebase-abort-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'A']);
  const aSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, aSha]);
  // Master moves past A touching the same line; the recorded base is B, so replaying L onto B
  // conflicts and the legacy rebase path must abort instead of stranding rebase state.
  fs.writeFileSync(path.join(repo, 'main.txt'), 'master\n');
  git(repo, ['commit', '-aqm', 'B']);
  const bSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  // Uncommitted on purpose: the legacy path stages and commits the worktree diff itself,
  // then replays that commit onto the recorded base B - where it conflicts with master.
  fs.writeFileSync(path.join(worktree, 'main.txt'), 'leaf\n');
  fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${bSha}\n`);
  const result = spawnSync(process.execPath, [path.join(scripts, 'merge.mjs')], {
    cwd: worktree, encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: worktree,
      TF_MVP_BRANCH: 'leaf',
      TF_MVP_FILES_HINT: 'main.txt',
      TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
    },
  });
  assert.notEqual(result.status, 0, 'the conflicting rebase must fail the merge');
  assert.match(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/, 'the failure propagates through the merge error path');
  const gitDir = git(worktree, ['rev-parse', '--git-dir']).stdout.trim();
  assert.equal(fs.existsSync(path.join(gitDir, 'rebase-merge')), false, 'no in-progress rebase state survives the failure');
});

test('a failed merge still restores the operator WIP from the stash', (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.repo, 'operator.txt'), 'my wip\n');
  const result = runMerge(fx, { TF_MVP_TEST_COMMAND: 'node -e "process.exit(3)"' });
  assert.notEqual(result.status, 0, 'the merge test failure must still fail the script');
  assert.equal(fs.readFileSync(path.join(fx.repo, 'operator.txt'), 'utf8').replace(/\r\n/g, '\n'), 'my wip\n', 'WIP survived the failed merge');
  assert.equal(git(fx.repo, ['stash', 'list']).stdout.trim(), '');
});

test('a conflicted stash pop retains the WIP in the stash and writes the artifact', (t) => {
  const fx = fixture(t);
  // The operator edits the same file the merge changes: a guaranteed pop conflict.
  fs.writeFileSync(path.join(fx.repo, 'main.txt'), 'base\noperator\n');
  const result = runMerge(fx);
  // The merge itself succeeded; the failed pop is reported but does not fail the leaf.
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stdout, /RETAINED IN STASH/);
  const artifact = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'operator-stash.json'), 'utf8'));
  assert.equal(artifact.status, 'stash-retained');
  assert.ok(artifact.wip.some((line) => line.includes('main.txt')), JSON.stringify(artifact));
  assert.match(artifact.recover, /stash pop/);
  const stashList = git(fx.repo, ['stash', 'list']).stdout;
  assert.match(stashList, /taskflow operator WIP/);
  // The merge is intact on main; the conflicted WIP stays stash-only.
  assert.match(git(fx.repo, ['log', '--oneline']).stdout, /leaf/);
  assert.equal(git(fx.repo, ['status', '--porcelain']).stdout.trim(), '', 'worktree is clean after the conflicted pop');
});
