import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mergeScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'merge.mjs');

function createMergeFixture(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-imports-'));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'worktree');
  fs.mkdirSync(repo);
  const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 'test@example.test'],
    ['config', 'user.name', 'Test'],
  ]) assert.equal(git(repo, args).status, 0, `git ${args.join(' ')}`);
  fs.writeFileSync(path.join(repo, 'base.mjs'), 'export const base = true;\n');
  assert.equal(git(repo, ['add', 'base.mjs']).status, 0);
  assert.equal(git(repo, ['commit', '-q', '-m', 'base']).status, 0);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  const baseBranch = git(repo, ['branch', '--show-current']).stdout.trim();
  assert.ok(baseSha);
  assert.ok(baseBranch);
  assert.equal(git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, baseSha]).status, 0);
  fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
  fs.writeFileSync(path.join(worktree, 'changed.mjs'), source);
  const env = {
    ...process.env,
    TF_MVP_REPO: repo,
    TF_MVP_WORKTREE_CWD: worktree,
    TF_MVP_BRANCH: 'leaf',
    TF_MVP_FILES_HINT: 'changed.mjs',
    TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
  };
  return {
    dir, repo, worktree, baseBranch, git,
    run: () => spawnSync(process.execPath, [mergeScript], { cwd: worktree, env, encoding: 'utf8', windowsHide: true }),
  };
}

test('merge rejects a dangling relative import before git add and reports its path', () => {
  const fixture = createMergeFixture("import './missing.mjs';\n");
  try {
    const result = fixture.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /merge would create dangling import: \.\/missing\.mjs from changed\.mjs -> missing\.mjs/);
    assert.equal(fixture.git(fixture.worktree, ['diff', '--cached', '--quiet']).status, 0, 'merge staged files before rejecting the dangling import');
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge accepts dependency imports resolving INSIDE the worktree through node_modules', () => {
  // A test file under tests/ importing '../node_modules/...' stays inside the worktree:
  // the junction is never git-tracked, and the leaf's gates already proved resolvability.
  // Regression case: leaf pi-agile-24h.1 run mx7pqqgi died at merge with MERGE GATE OK
  // already printed on its ruling-mandated production import.
  const fixture = createMergeFixture("import '../node_modules/pi-taskflow/dist/detached-view.js';\n");
  fs.mkdirSync(path.join(fixture.worktree, 'tests'), { recursive: true });
  const dependencyTree = path.join(fixture.dir, 'dependencies');
  fs.mkdirSync(path.join(dependencyTree, 'pi-taskflow', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dependencyTree, 'pi-taskflow', 'dist', 'detached-view.js'), 'export {};\n');
  fs.symlinkSync(dependencyTree, path.join(fixture.worktree, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(fixture.worktree, 'tests', 'changed.mjs'), "import '../node_modules/pi-taskflow/dist/detached-view.js';\n");
  fs.rmSync(path.join(fixture.worktree, 'changed.mjs'));
  try {
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /MERGE OK/);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('tracked node_modules target remains valid only through tracked-target validation', () => {
  const fixture = createMergeFixture("import './node_modules/vendor/target.js';\n");
  const target = path.join(fixture.worktree, 'node_modules', 'vendor', 'target.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'export {};\n');
  assert.equal(fixture.git(fixture.worktree, ['add', 'node_modules/vendor/target.js']).status, 0);
  assert.equal(fixture.git(fixture.worktree, ['commit', '-q', '-m', 'track dependency fixture']).status, 0);
  const baseSha = fixture.git(fixture.worktree, ['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(path.join(fixture.worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
  try {
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /MERGE OK/);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge rejects an existing untracked node_modules target via tracked-target validation', () => {
  const fixture = createMergeFixture("import './node_modules/vendor/untracked.js';\n");
  const target = path.join(fixture.worktree, 'node_modules', 'vendor', 'untracked.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'export {};\n');
  try {
    const result = fixture.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /merge would create dangling import/);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge rejects a missing Git-tracked node_modules target', () => {
  const fixture = createMergeFixture("import './node_modules/vendor/renamed.js';\n");
  const target = path.join(fixture.worktree, 'node_modules', 'vendor', 'renamed.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'export {};\n');
  assert.equal(fixture.git(fixture.worktree, ['add', 'node_modules/vendor/renamed.js']).status, 0);
  fs.rmSync(target);
  try {
    const result = fixture.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /merge would create dangling import/);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge rejects a node_modules import that escapes the worktree even when the path is missing', () => {
  // Adversarial review 2026-12-04: a root-level '../node_modules/x' resolves OUTSIDE the
  // worktree. The node_modules exemption must apply only to in-worktree dependency paths.
  const fixture = createMergeFixture("import '../node_modules/not-present.mjs';\n");
  try {
    const result = fixture.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /merge would create dangling import/);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge rejects imports inside template expressions', () => {
  const fixture = createMergeFixture("const value = `${import('./missing-template.mjs')}`;\n");
  try {
    const result = fixture.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /merge would create dangling import: \.\/missing-template\.mjs from changed\.mjs -> missing-template\.mjs/);
    assert.equal(fixture.git(fixture.worktree, ['diff', '--cached', '--quiet']).status, 0);
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge ignores import-like text in strings, comments, and regex literals', () => {
  const fixture = createMergeFixture([
    String.raw`/import '\.\/missing.mjs'/;`,
    String.raw`if (condition) /import '\.\/missing.mjs'/;`,
    String.raw`const value = left + /import '\.\/missing.mjs'/;`,
    String.raw`const quotient = left / /import '\.\/missing.mjs'/;`,
    `const string = "import './missing.mjs'";`,
    `const required = "require('./also-missing.mjs')";`,
    `// import './comment-missing.mjs'`,
    `/* require('./block-comment-missing.mjs') */`,
    'export const ok = true;',
    '',
  ].join('\n'));
  try {
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fixture.git(fixture.repo, ['branch', '--show-current']).stdout.trim(), fixture.baseBranch);
    assert.equal(fixture.git(fixture.repo, ['merge-base', '--is-ancestor', 'leaf', 'HEAD']).status, 0, 'leaf branch is not merged into the base branch');
    assert.equal(fixture.git(fixture.repo, ['show', 'HEAD:changed.mjs']).status, 0, 'changed file is absent from the base branch tree');
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('merge.mjs exposes the additive named exports without running the legacy merge', async () => {
  // Group 3 (agile-focus-worktree 3.1): the helper groups are named exports; importing the
  // module as a library never runs the legacy merge body (direct-run guard in merge.mjs).
  const merge = await import(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url).href);
  for (const name of ['assertDependencyTreeIntactAfter', 'commitInternal', 'fingerprintDependencyTree', 'parseSuiteTimeoutMs', 'restoreBeadsArtifacts', 'restoreOperatorWip', 'runWithHookIsolation', 'stageablePaths', 'stashOperatorWip']) {
    assert.equal(typeof merge[name], 'function', `${name} is a named export`);
  }
  // The suite-spawn budget default is a value pin, not a helper: campaign-timeouts reads it to
  // check the merge-window inequality, so it belongs to the public surface too.
  assert.ok(Number.isSafeInteger(merge.DEFAULT_SUITE_TIMEOUT_MS) && merge.DEFAULT_SUITE_TIMEOUT_MS > 0,
    'DEFAULT_SUITE_TIMEOUT_MS is a positive integer export');
  assert.equal(merge.default, undefined, 'no default export');
});
