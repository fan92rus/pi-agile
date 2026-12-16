// r10-C4 split of tests/preflight-worktree.test.mjs (the file exceeded the 30 s standalone
// budget): the self-healing acquisition paths (orphan directory, residual locked state, stale-base
// reset with its counterfactual) and the campaign-start repo-setup-check gate.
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

// Option A (owner decision 2026-12-13): a plain directory at the worktree path is orphan
// bookkeeping from a killed run (no registered git state points at it) — acquireWorkspace must
// remove it, prune and acquire fresh instead of failing closed with 'remove it and retry'.
test('T9: an unregistered directory at the worktree path is removed and re-acquired fresh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-t9-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'orphan-worktree');
    // A half-finished cleanup left a plain directory that git does not know about.
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, 'leftover.txt'), 'stale\n');
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t9', head: sha, log: (m) => logs.push(m) });
    assert.equal(outcome.mode, 'created');
    assert.ok(logs.some((line) => /not a registered git worktree|orphan/i.test(line)), `repair must be logged loudly: ${logs.join(' | ')}`);
    assert.equal(fs.existsSync(path.join(worktree, 'leftover.txt')), false, 'the orphan directory must be removed');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha, 'fresh acquisition checks out the recorded head');
    // A second acquire with the same arguments now finds a registered worktree and reuses it.
    const again = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t9', head: sha, log() {} });
    assert.equal(again.mode, 'reused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Relampa mxo4zaym class: a killed `git worktree add` left the directory, its admin metadata and
// the branch behind; git no longer treats it as a working tree. The next fresh acquisition must
// self-heal (remove residual state, drop the stale branch) instead of dying on 'branch already exists'.
test('residual locked-worktree state with an existing branch self-heals into a fresh acquire', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-residual-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt-residual');
    const branch = 'tf-campaign/residual';
    // Build the residual state directly: directory + admin metadata with a stale lock, plus the
    // branch — mirroring a killed `git worktree add` (relampa mxo4zaym).
    assert.equal(git(['branch', branch, sha]).status, 0);
    const adminDir = path.join(repo, '.git', 'worktrees', 'wt-residual');
    fs.mkdirSync(path.join(worktree), { recursive: true });
    fs.mkdirSync(adminDir, { recursive: true });
    fs.writeFileSync(path.join(adminDir, 'gitdir'), `${path.join(worktree, '.git')}\n`);
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${adminDir}\n`);
    fs.writeFileSync(path.join(adminDir, 'locked'), 'initializing\n');
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch, head: sha, log: (m) => logs.push(m) });
    assert.ok(['created', 'reused'].includes(outcome.mode), `must self-heal to a usable workspace, got ${outcome.mode}`);
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha, 'workspace lands on the recorded head');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Campaign-start gate: the repo must declare .taskflow/setup.sh; a missing file fails the campaign
// with a pointer to the skill, an existing one passes.
test('repo-setup-check: fails with a skill pointer when .taskflow/setup.sh is missing, passes when present', () => {
  const script = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'repo-setup-check.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-check-'));
  try {
    const missing = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(missing.status, 1, 'a repo without .taskflow/setup.sh must fail the campaign-start gate');
    assert.match(missing.stderr, /missing \.taskflow\/setup\.sh/);
    assert.match(missing.stderr, /skills\/agile-solve/, 'the failure must point at the skill section');

    fs.mkdirSync(path.join(dir, '.taskflow'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.taskflow', 'setup.sh'), '#!/usr/bin/env bash\ntrue\n');
    const present = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(present.status, 0, 'a repo declaring .taskflow/setup.sh passes the gate');
    assert.match(present.stdout, /repo-setup-check ok/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- self-healing-leaf-workspaces Fix 1 (owner decision 2026-12-14) ------------------------------
// A reused leaf worktree pinned to a stale base (zero commits beyond origin/main) reds the
// in-worktree gate: observed 2026-12-14 the worktree base sat two commits behind main and the
// leaf died on a reviewer block caused only by the outdated base. The reuse path must reset such
// a clean zero-ahead reuse onto the fresh origin/main tip; a branch carrying real work stays
// untouched. Fixtures above (salvage test, T4-T9) declare no remote, so they keep exercising the
// unchanged salvage-and-repoint path.

test('self-heal: a clean reuse with zero commits ahead of origin/main resets onto the fresh main tip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-selfheal-'));
  try {
    const { repo, git, shaA } = initRepoWithOrigin(dir);
    // Main moves forward after the worktree was cut: origin/main advances to shaB while the leaf
    // branch stays at shaA with zero commits of its own — the exact stale-base incident shape.
    fs.writeFileSync(path.join(repo, 'base.txt'), 'advanced\n');
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'advance main']).status, 0);
    const shaB = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.notEqual(shaA, shaB);
    assert.equal(git(['push', '-q', 'origin', 'main']).status, 0);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/selfheal', worktree, shaA]).status, 0);
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/selfheal', head: shaA, log: (m) => logs.push(m) });
    assert.equal(outcome.mode, 'reused');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), shaB,
      'the clean zero-ahead reuse must land on the fresh origin/main tip, not the stale recorded base');
    assert.ok(logs.some((line) => /origin\/main/i.test(line)), `the reset must be logged: ${logs.join(' | ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('self-heal counterfactual: a reused branch carrying one real commit stays untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-selfheal-commit-'));
  try {
    const { repo, git } = initRepoWithOrigin(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/selfheal-work', worktree]).status, 0);
    fs.writeFileSync(path.join(worktree, 'work.txt'), 'real work\n');
    assert.equal(git(['add', '.'], worktree).status, 0);
    assert.equal(git(['commit', '-qm', 'real work'], worktree).status, 0);
    const shaC = git(['rev-parse', 'HEAD'], worktree).stdout.trim();
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/selfheal-work', head: shaC, log() {} });
    assert.equal(outcome.mode, 'reused');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), shaC,
      'a branch with real work is never reset: its prior-run commit must survive the reuse');
    assert.equal(fs.readFileSync(path.join(worktree, 'work.txt'), 'utf8').trim(), 'real work',
      'the committed work file stays in the reused worktree');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});