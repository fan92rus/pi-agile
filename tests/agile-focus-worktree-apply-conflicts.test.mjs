// agile-focus-worktree group 3: the merge-conflict and rebase tests of the split
// tests/agile-focus-worktree-apply.test.mjs (r10-C4) — semantic-conflict resolution, sibling-moved
// target rebases, pre-rebase WIP (diff-audit-r8 R8-06) and the conflicting-rebase artifact.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { git, makeFocusFixture, runPhase, writeDecisions, scripts, phaseRunner } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';
import { FOCUS_MERGE_IMPORTS, GROUP4_CLEAN_ENV, collect, exitOf, sleep, startLockHolder } from './fixtures/agile-focus-worktree/apply-helpers.mjs';

test('the semantic-conflict resolution lands consistent files on master', (t) => {
  const fx = semanticConflict(t);
  const lock = path.join(fx.dir, 'lock');
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { doubled } from ${JSON.stringify(pathToFileURL(path.join(fx.repo, 'callers.mjs')).href)}; console.log(doubled);`],
    { cwd: fx.repo, encoding: 'utf8', windowsHide: true });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout.trim(), '4', 'the merged tree is semantically consistent (2 * 2)');
});

test('H1: focus-merge rebases onto a sibling-moved target instead of dying base-moved', (t) => {
  const fx = clean(t);
  // A sibling leaf lands under the lock and moves the target branch forward.
  git(fx.repo, ['commit', '--allow-empty', '-m', 'sibling merge']);
  const out = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')),
    'the leaf merges onto the fresh tip after a clean rebase');
});

// diff-audit-r8 R8-06: the pre-rebase WIP block shipped unpinned — a dirty worktree on a
// moved target must land through the WIP commit instead of dying REBASE_CONFLICT.
test('R8-06: pending worktree changes are committed as pre-rebase WIP before rebasing onto a moved target', (t) => {
  const fx = clean(t);
  fs.writeFileSync(path.join(fx.worktree, 'pending.txt'), 'finished but uncommitted\n');
  git(fx.repo, ['commit', '--allow-empty', '-m', 'sibling merge']);
  const out = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const log = git(fx.worktree, ['log', '--format=%s', '-3']);
  assert.match(log, /pre-rebase WIP/, 'the pending change is committed before the rebase replays it');
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')),
    'the leaf still merges onto the fresh tip');
});

test('H1: a conflicting rebase leaves the target untouched and writes rebase-conflict.json', (t) => {
  const fx = clean(t); // leaf changes app.mjs to value=2
  fs.writeFileSync(path.join(fx.repo, 'app.mjs'), 'export const value = 3;\n');
  git(fx.repo, ['add', '--', 'app.mjs']);
  git(fx.repo, ['commit', '-m', 'sibling edits the same file']);
  const out = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.notEqual(out.status, 0);
  assert.match(`${out.stderr}\n${out.stdout}`, /REBASE_CONFLICT/);
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'rebase-conflict.json')),
    'the named artifact points the worker resolution loop at the conflict');
});