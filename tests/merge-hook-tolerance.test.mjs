// 2026-12-05: internal merge commits must not die on repository-local git hooks
// (pi-agile-xa0.5, discovered from failed leaf pi-agile-xa0.1 in run mx9xvdm9-2b6f45).
// core.hooksPath pointed at .beads/hooks; its beads pre-commit printed an export line and
// exited nonzero, so merge.mjs aborted with 'MERGE FAIL: <raw hook stdout>'. The explicit br
// phases own export and close, so a failing repo hook is now reported by name and exit code
// and the commit lands with --no-verify.
//
// Mutation proof (acceptance 3): restoring the old raw `run(['commit', ...])` /
// `runAllow(['commit', ...])` call sites in merge.mjs reddens the failing-hook tests below —
// the script exits 1 with the raw hook line as the MERGE FAIL message instead of reporting
// the hook and landing the commit.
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

/**
 * One base repo + a leaf worktree holding a one-file change that merges cleanly, plus a
 * repository-local pre-commit hook committed into the repo and wired through core.hooksPath
 * (absolute, so the worktree's commits run it too — the incident's exact setup).
 * `hookExit` is the hook's exit code: 3 = the incident's failing beads hook, 0 = healthy.
 */
function fixture(t, hookExit, hookBody = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-hook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 't@t.test']);
  git(repo, ['config', 'user.name', 'T']);
  const hooksDir = path.join(repo, '.beads', 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });
  const hook = path.join(hooksDir, 'pre-commit');
  fs.writeFileSync(hook, hookBody ?? '#!/bin/sh\necho "br: exported 7 issues"\nexit ' + hookExit + '\n');
  fs.chmodSync(hook, 0o755);
  git(repo, ['config', 'core.hooksPath', hooksDir]);
  fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '--no-verify', '-m', 'base']);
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

test('a failing repo-local hook is reported by name and exit code without aborting the merge', (t) => {
  const fx = fixture(t, 3);
  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on the hook failure:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  // The diagnostic names the hook, its exit code, and keeps the hook's own output line.
  assert.match(result.stderr, /repo-local hook 'pre-commit' exited 3/);
  assert.match(result.stderr, /br: exported 7 issues/);
  // The old failure mode was 'MERGE FAIL: <raw hook stdout>' — it must be gone.
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/);
  // The leaf commit and the merge commit landed despite the failing hook.
  const log = git(fx.repo, ['log', '--oneline']).stdout;
  assert.match(log, /leaf/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
  assert.equal(git(fx.repo, ['status', '--porcelain']).stdout.trim(), '');
});

test('a beads prepare-commit-msg failure survives --no-verify and is retried without all hooks', (t) => {
  const fx = fixture(t, 0);
  // --no-verify bypasses pre-commit and commit-msg but NOT prepare-commit-msg. This hook probes
  // green under `git hook run` (no GIT_INDEX_FILE) and fails on the real commit with the beads
  // export line — the exact 1vm.3 run mxblkw91-89162e sequence.
  const hook = path.join(fx.repo, '.beads', 'hooks', 'prepare-commit-msg');
  fs.writeFileSync(hook, '#!/bin/sh\nif [ -n "$GIT_INDEX_FILE" ]; then\n  echo "Exported 7 issues to D:/repo/.beads/issues.jsonl"\n  exit 3\nfi\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  const emptyHooks = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-hook-empty-'));
  git(fx.repo, ['add', '.beads/hooks/prepare-commit-msg']);
  git(fx.repo, ['-c', `core.hooksPath=${emptyHooks}`, 'commit', '-q', '-m', 'add prepare hook']);

  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on the hook failure:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stderr, /repo-local hook 'prepare-commit-msg' exited (?:1|3)/);
  assert.match(result.stderr, /Exported 7 issues/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
});

test('a beads export line with a memories count is recognised as a hook failure', (t) => {
  // Regression for pi-agile-auu.5, run mxdjkfgq-1d759e: br printed
  // "Exported 304 issues and 1 memories to ...issues.jsonl". The issues-only pattern missed it,
  // so failedRepoHook returned null and merge.mjs died with the raw hook line as MERGE FAIL.
  const fx = fixture(t, 0);
  const hook = path.join(fx.repo, '.beads', 'hooks', 'prepare-commit-msg');
  fs.writeFileSync(hook, '#!/bin/sh\nif [ -n "$GIT_INDEX_FILE" ]; then\n  echo "Exported 304 issues and 1 memories to D:/repo/.beads/issues.jsonl"\n  exit 3\nfi\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  const emptyHooks = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-hook-empty-'));
  git(fx.repo, ['add', '.beads/hooks/prepare-commit-msg']);
  git(fx.repo, ['-c', `core.hooksPath=${emptyHooks}`, 'commit', '-q', '-m', 'add prepare hook']);

  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on the hook failure:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stderr, /repo-local hook 'prepare-commit-msg' exited (?:1|3)/);
  assert.match(result.stderr, /Exported 304 issues and 1 memories/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
});

test('a failing br sync --flush-only hook that drops staged export does not abort the merge', (t) => {
  const fx = fixture(t, 0);
  // prepare-commit-msg probes green without GIT_INDEX_FILE, then rewrites the staged beads
  // export back to HEAD while failing the real commit. The hookless retry sees an empty
  // index — the exact pi-agile-1vm.4.3 sequence in run mxbr70wy-43fe19.
  const hook = path.join(fx.repo, '.beads', 'hooks', 'prepare-commit-msg');
  fs.writeFileSync(hook, '#!/bin/sh\nif [ -n "$GIT_INDEX_FILE" ]; then\n  echo "Exported 7 issues to D:/repo/.beads/issues.jsonl"\n  git checkout HEAD -- .beads/issues.jsonl\n  exit 3\nfi\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  fs.writeFileSync(path.join(fx.repo, '.beads', 'issues.jsonl'), 'old\n');
  const emptyHooks = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-hook-empty-'));
  git(fx.repo, ['add', '.']);
  git(fx.repo, ['-c', `core.hooksPath=${emptyHooks}`, 'commit', '-q', '-m', 'add prepare hook']);
  fs.writeFileSync(path.join(fx.repo, '.beads', 'issues.jsonl'), 'new\n');

  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on an empty retry:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stderr, /br sync --flush-only commit: repo-local hook 'prepare-commit-msg' exited/);
  assert.match(result.stderr, /no staged changes remained after hook isolation; continuing/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
});

test('a healthy hook and the operator WIP stash behave exactly as before', (t) => {
  const fx = fixture(t, 0);
  fs.writeFileSync(path.join(fx.repo, 'operator.txt'), 'my wip\n');
  const result = runMerge(fx);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stdout, /operator WIP restored from stash/);
  assert.doesNotMatch(result.stderr, /repo-local hook/, 'a healthy hook must not produce a diagnostic');
  assert.equal(fs.readFileSync(path.join(fx.repo, 'operator.txt'), 'utf8').replace(/\r\n/g, '\n'), 'my wip\n');
  assert.equal(git(fx.repo, ['stash', 'list']).stdout.trim(), '', 'the stash is fully restored, nothing left behind');
  assert.match(git(fx.repo, ['log', '--oneline']).stdout, /leaf/);
});

test('a staged-tree-only beads hook is retried even when git hook run probes green', (t) => {
  // `git hook run` does not set GIT_INDEX_FILE, so this hook probes 0 while the real merge
  // commit fails with the beads export line — exactly the eax.7 incident.
  const hookBody = '#!/bin/sh\nif [ -n "$GIT_INDEX_FILE" ]; then\n  echo "Exported 7 issues to D:/repo/.beads/issues.jsonl"\n  exit 3\nfi\nexit 0\n';
  const fx = fixture(t, null, hookBody);
  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on the hook failure:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  assert.match(result.stderr, /repo-local hook 'pre-commit' exited 1/);
  assert.match(result.stderr, /Exported 7 issues/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /MERGE FAIL/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
});

test('the union-resolved merge commit lands and reports the failing hook by name and code', (t) => {
  const fx = fixture(t, 3);
  // The base branch moves the same file the leaf changes: a guaranteed merge conflict that
  // the union resolver fixes, forcing merge.mjs's final internal `git commit --no-edit`.
  fs.writeFileSync(path.join(fx.repo, 'main.txt'), 'base\nmain\n');
  git(fx.repo, ['commit', '-q', '--no-verify', '-am', 'base moves on']);
  const result = runMerge(fx);
  assert.equal(result.status, 0, `the merge must not abort on the hook failure:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /MERGE OK/);
  // Pin the last internal commit site specifically: the merge commit itself.
  assert.match(result.stderr, /merge commit: repo-local hook 'pre-commit' exited 3/);
  const resolution = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-resolution.json'), 'utf8'));
  assert.equal(resolution.status, 'union-resolved');
  assert.deepEqual(resolution.files, ['main.txt']);
  const content = fs.readFileSync(path.join(fx.repo, 'main.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(content, /leaf/);
  assert.match(content, /main/);
  assert.match(git(fx.repo, ['log', '--merges', '--oneline']).stdout, /Merge branch/);
});

test('the hook-isolated commit helpers are named exports of merge.mjs', async () => {
  // Group 3 (agile-focus-worktree 3.1): focus-merge lands its commits through commitInternal.
  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  assert.equal(typeof merge.runWithHookIsolation, 'function');
  assert.equal(typeof merge.commitInternal, 'function');
});
