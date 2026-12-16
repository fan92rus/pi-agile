// 2026-12-16 (leaf pi-agile-ontq, campaign mxpsdso3): the merge pipeline stages a leaf's changes
// by name, and the list comes from `git diff --name-only <baseSha>`, which also lists files the
// leaf DELETED. A deletion the leaf already committed exists in neither the worktree nor the
// index, so `git add -- <path>` dies with "fatal: pathspec '<path>' did not match any files" and
// the whole leaf fails at FOCUS MERGE after the worker committed. The manual rescue was a
// `git merge --no-ff` of the leaf branch under the merge lock (merge 2f40e8a) — which is exactly
// what these fixtures prove the pipeline can do on its own.
//
// Mutation proof: dropping the deletion-aware filter at either staging site reds tests 1 and 2
// (pathspec error, nonzero exit); filtering inside restoreBeadsArtifacts instead of at the add
// site reds test 4 (the scope gate would stop seeing the deletion).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, makeFocusFixture, runPhase, scripts, writeDecisions } from './fixtures/agile-focus-worktree/builder.mjs';

const mergeScript = path.join(scripts, 'merge.mjs');

/**
 * A fixture leaf whose committed state deletes a tracked file. `extraFiles` are committed at the
 * base BEFORE the worktree exists, so the recorded base SHA stays valid; the deletion is then
 * committed inside the worktree (the shape that broke the live campaign).
 */
function deletionFixture(t, { commitDeletion = true } = {}) {
  const fx = makeFocusFixture(t, { extraFiles: { 'gone.txt': 'doomed\n' } });
  // A surviving edit stays UNCOMMITTED. The legacy body commits whatever the worktree still
  // holds; a leaf whose work is entirely committed leaves an empty index there (a pre-existing
  // gap, reproduced on unmodified HEAD, unrelated to deletions), so the residue is what gives the
  // legacy commit something to stage. focus-merge guards that case with a --cached check.
  fs.writeFileSync(path.join(fx.worktree, 'app.mjs'), 'export const value = 2;\n');
  if (commitDeletion) {
    git(fx.worktree, ['rm', '-q', '--', 'gone.txt']);
    git(fx.worktree, ['commit', '-qm', 'leaf deletes gone.txt']);
  } else {
    // Uncommitted deletion: tracked in the index, absent from the worktree.
    fs.rmSync(path.join(fx.worktree, 'gone.txt'));
  }
  writeDecisions(fx, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  return fx;
}

/** Run the legacy merge body directly against a fixture worktree (the non-focus-merge path). */
function runLegacyMerge(fx, envExtra = {}) {
  return spawnSync(process.execPath, [mergeScript], {
    cwd: fx.worktree, encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_REPO: fx.repo,
      TF_MVP_WORKTREE_CWD: fx.worktree,
      TF_MVP_BRANCH: fx.branch,
      TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
      // Fixture-local suite lock: the machine-wide default is shared with every other leaf.
      TF_MVP_TEST_LOCK: path.join(fx.dir, 'suite.lock'),
      ...envExtra,
    },
  });
}

test('focus-merge lands a leaf that deletes a tracked file, under the merge lock', (t) => {
  const fx = deletionFixture(t);
  const masterBefore = fx.masterSha();
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, output);
  assert.match(result.stdout, /FOCUS MERGE OK/);
  assert.doesNotMatch(output, /pathspec/i, 'the pathspec failure is the bug this fixture pins');
  // The deletion landed through the branch merge, not through staging.
  assert.equal(fs.existsSync(path.join(fx.repo, 'gone.txt')), false, 'the deleted file is absent from the base tree');
  assert.equal(fs.readFileSync(path.join(fx.repo, 'app.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export const value = 2;\n',
    'the surviving leaf edit landed too');
  const handoff = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  const parents = git(fx.repo, ['rev-list', '--parents', '-n', '1', handoff]).split(/\s+/).slice(1);
  assert.equal(parents.length, 2, 'the landing commit is a two-parent merge');
  assert.ok(parents.includes(masterBefore) && parents.includes(fx.leafTip()), 'the parents are the old base and the leaf tip');
});

test('the legacy merge run lands a leaf deletion without a pathspec error', (t) => {
  const fx = deletionFixture(t);
  const result = runLegacyMerge(fx);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, output);
  assert.match(result.stdout, /MERGE OK/);
  assert.doesNotMatch(output, /pathspec/i);
  assert.equal(fs.existsSync(path.join(fx.repo, 'gone.txt')), false, 'the deletion is absent from the base tree');
  assert.equal(fs.readFileSync(path.join(fx.repo, 'app.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export const value = 2;\n');
});

test('an uncommitted deletion is staged and carried into the merge', (t) => {
  const fx = deletionFixture(t, { commitDeletion: false });
  const result = runLegacyMerge(fx);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, output);
  assert.match(result.stdout, /MERGE OK/);
  assert.doesNotMatch(output, /pathspec/i);
  assert.equal(fs.existsSync(path.join(fx.repo, 'gone.txt')), false, 'the staged deletion reached the base tree');
});

test('a non-ASCII path is decoded, not dropped: git quotes it and the quoted name matches nothing', async (t) => {
  // git reports such paths C-quoted ("\303\274..."), and `git add -- '"\303\274..."'` dies with the
  // same pathspec error. Without the decode the filter would drop the file from the staging list
  // in silence — a lost file instead of a loud failure, the very class this change removes.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-deletion-unicode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'ascii.txt'), 'a\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
  const unicodeName = 'ünïcode.txt';
  fs.writeFileSync(path.join(worktree, unicodeName), 'u\n');

  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  // Exactly what the pipeline hands the staging step: the quoted form from ls-files/diff.
  const listed = git(worktree, ['ls-files', '--others', '--exclude-standard', '--', '.'])
    .split(/\r?\n/).filter(Boolean);
  assert.ok(listed.some((name) => name.startsWith('"')), `git quotes the name, got: ${JSON.stringify(listed)}`);
  const stageable = merge.stageablePaths({ worktree, paths: [...listed, 'gone.txt'] });
  assert.deepEqual(stageable, [unicodeName], 'the real filename survives the filter, the deletion does not');
  // The decoded name is also what git add accepts, so the file actually lands. (-z: git reports
  // the staged name back C-quoted, which would defeat a plain substring check.)
  git(worktree, ['add', '--', ...stageable]);
  const staged = git(worktree, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  assert.deepEqual(staged, [unicodeName], 'the file is staged under its real name');
});

test('the deletion-aware filter sits at the staging site, not in the change-list classification', async (t) => {
  // Invariant: the scope gate keeps seeing deletions (an out-of-scope deletion must stay visible),
  // so the filtering belongs to the add site alone.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-deletion-classify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'keep.txt'), 'keep\n');
  fs.writeFileSync(path.join(repo, 'gone.txt'), 'doomed\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  const worktree = path.join(dir, 'wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
  git(worktree, ['rm', '-q', '--', 'gone.txt']);
  git(worktree, ['commit', '-qm', 'delete']);

  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  const tracked = merge.restoreBeadsArtifacts({ worktree, baseSha });
  assert.ok(tracked.includes('gone.txt'), `the classification input still contains the deletion: ${tracked.join(', ')}`);
  const stageable = merge.stageablePaths({ worktree, paths: tracked });
  assert.deepEqual(stageable, [], 'a committed deletion is not stageable by name');
  fs.writeFileSync(path.join(worktree, 'fresh.txt'), 'new\n');
  const mixed = merge.stageablePaths({ worktree, paths: [...tracked, 'fresh.txt', 'keep.txt'] });
  assert.deepEqual(mixed.sort(), ['fresh.txt', 'keep.txt'], 'worktree-existing paths stay stageable');
});
// --- blocker fixes carried from the work-review verdict (gate-verdict.json verdict=block) ---

test('BLOCKER 1: focus-merge lands a staged git rm while the base has moved (WIP staging site)', (t) => {
  // The H1 pre-rebase path stages the worker's pending changes before rebasing. A `git rm` the
  // worker staged but did not commit is in NEITHER the worktree nor the index, so staging it by
  // name dies with the same pathspec error this whole change exists to remove.
  const fx = makeFocusFixture(t, { extraFiles: { 'gone.txt': 'doomed\n' } });
  git(fx.worktree, ['rm', '-q', '--', 'gone.txt']);
  writeDecisions(fx, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  // A sibling commit moves the base, which is what routes focus-merge through the WIP/rebase path.
  fx.commitInRepo('other.txt', 'main moved\n', 'base moves on');
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, output);
  assert.match(result.stdout, /FOCUS MERGE OK/);
  assert.doesNotMatch(output, /pathspec/i, 'the WIP staging site must be deletion-aware too');
  assert.equal(fs.existsSync(path.join(fx.repo, 'gone.txt')), false, 'the staged deletion reached the base tree');
});

test('BLOCKER 2: a dangling symlink stays stageable because git add accepts it', async (t) => {
  // existsSync FOLLOWS symlinks, so a link with no target reads as "not there" and would be
  // dropped from the staging list in silence - losing a change git would have committed happily.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-deletion-symlink-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  fs.writeFileSync(path.join(repo, 'keep.txt'), 'keep\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]);
  fs.symlinkSync('no-such-target.txt', path.join(worktree, 'dangle.link'));
  assert.equal(fs.existsSync(path.join(worktree, 'dangle.link')), false, 'existsSync follows the link');

  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  const stageable = merge.stageablePaths({ worktree, paths: ['dangle.link', 'keep.txt', 'gone.txt'] });
  assert.deepEqual(stageable.sort(), ['dangle.link', 'keep.txt'],
    'the link survives the filter; only the committed deletion is dropped');
  // And the pre-change behavior we must not lose: git add really does stage it.
  git(worktree, ['add', '--', ...stageable]);
  const staged = git(worktree, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  assert.ok(staged.includes('dangle.link'), `git staged: ${JSON.stringify(staged)}`);
});
