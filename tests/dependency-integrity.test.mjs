// A leaf worktree owns no dependencies: preflight links the BASE repository's node_modules into it
// and the gates suite then runs inside the worktree. After the pi-agile-y0x campaign `npm ls`
// reported five unmet dependencies (pi-taskflow, taskflow-core, taskflow-mcp-core, fast-check,
// @stryker-mutator/core) and the first independent test run failed 480 of 524 with
// ERR_MODULE_NOT_FOUND - hundreds of anonymous import failures and no name, no remedy.
//
// These tests pin the two halves of that failure mode:
//   - preflight resolves every declared dependency FROM THE WORKTREE before gates and fails with
//     the missing package by name plus `npm install` as the remedy - never a raw stack (acceptance 1, 3);
//   - the workspace phases (cleanup, merge) never cost the base repository its dependency tree
//     (acceptance 2), which the integrity guard states as a rule and these tests kill by mutation.
// The root cause of the y0x gap is unconfirmed, so the pinned behaviour is detection only: no test
// may require an install, a prune or a rewrite of anything.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assertDependencyTreeIntact,
  checkDependencyTree,
  dependencyTreeEntries,
  requiredDependencies,
  resolveDependencyEntry,
} from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const preflight = path.join(scripts, 'preflight.mjs');
const cleanup = path.join(scripts, 'cleanup.mjs');
const merge = path.join(scripts, 'merge.mjs');

// Distinctive names: node's resolver walks up out of the temp directory, and a generic name like
// "dep" could be satisfied by an unrelated node_modules somewhere above it.
const makeDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const linkDeps = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

/** A package the CJS resolver can enter: a manifest with a main plus the file it names. */
function makePackage(root, name, marker) {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = ${marker};\n`);
}

/** A committed base repository with a gitignored node_modules and one file to change. */
function makeRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr || result.stdout}`);
    return result;
  };
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(repo, 'main.txt'), 'base\n');
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
  return { repo, git };
}

/** The env every preflight/cleanup/merge fixture needs; `br` is replaced by a shim that exits 0. */
function phaseEnv(dir, { repo, worktree, script, extra = {} }) {
  const shim = path.join(dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'console.log("{}");\n');
  const acceptance = path.join(dir, 'acceptance.md');
  const criteria = path.join(dir, 'criteria.md');
  fs.writeFileSync(acceptance, '# acceptance\n');
  fs.writeFileSync(criteria, '# criteria\n');
  return {
    ...process.env,
    TF_MVP_REPO: repo,
    TF_MVP_WORKTREE_CWD: worktree,
    TF_MVP_BRANCH: 'tf-campaign/test-leaf',
    TF_MVP_TASK_ID: 'test-1',
    TF_MVP_ACCEPTANCE_FILE: acceptance,
    TF_MVP_CRITERIA_FILE: criteria,
    // `br` is split on whitespace, so process.execPath ("C:\Program Files\...") would be torn in
    // half; bare `node` is on PATH and the shim lives in a space-free temp dir.
    TF_MVP_BR_BIN: `node ${shim}`,
    ...extra,
  };
}

const runScript = (script, cwd, env) => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', windowsHide: true, env });

// --- the rule: which packages the tree must contain, and how they are resolved -----------------

test('requiredDependencies is what package.json declares, minus anything optional', () => {
  assert.deepEqual(requiredDependencies({
    dependencies: { 'pi-taskflow': 'file:vendor/pi-taskflow-1.0.0.tgz', 'fast-check': '^4.11.0' },
    devDependencies: { 'fast-check': '^4.11.0', '@stryker-mutator/core': '^10.1.1' },
    optionalDependencies: { 'fsevents': '^2.3.2' },
    peerDependencies: { react: '*' },
  }), ['@stryker-mutator/core', 'fast-check', 'pi-taskflow']);
  // A fixture repository (and a manifest with nothing installed yet) declares no dependencies:
  // there is nothing to resolve, so the check must stay silent rather than fail every fixture.
  assert.deepEqual(requiredDependencies({}), []);
  assert.deepEqual(requiredDependencies({ scripts: {} }), []);
  assert.deepEqual(requiredDependencies(undefined), []);
});

test('a complete tree resolves every declared entry point from the worktree', () => {
  const dir = makeDir('dep-int-tree-');
  try {
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(path.join(worktree, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ dependencies: { 'dep-alpha': '1.0.0', 'dep-beta': '1.0.0' } }));
    makePackage(worktree, 'dep-alpha', 1);
    makePackage(worktree, 'dep-beta', 2);
    const lines = [];
    const result = checkDependencyTree({ repo: dir, worktree, log: (message) => lines.push(message) });
    assert.equal(result.status, 'ok', JSON.stringify(result.missing));
    assert.deepEqual(result.required, ['dep-alpha', 'dep-beta']);
    assert.deepEqual(result.missing, []);
    assert.equal(lines.length, 1, 'a healthy tree announces itself once');
    assert.match(lines[0], /all 2 declared dependencies resolve from the worktree/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one removed dependency is reported by name with npm install as the remedy', () => {
  const dir = makeDir('dep-int-missing-');
  try {
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(path.join(worktree, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(worktree, 'package.json'), JSON.stringify({ dependencies: { 'dep-alpha': '1.0.0', 'dep-beta': '1.0.0' } }));
    makePackage(worktree, 'dep-alpha', 1); // dep-beta is the one that went missing
    const result = checkDependencyTree({ repo: path.join(dir, 'repo'), worktree });
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.missing.map((entry) => entry.name), ['dep-beta']);
    // Acceptance 3: the named diagnostic, and no raw node error dump.
    assert.match(result.message, /dep-beta/, 'the missing package is named');
    assert.match(result.message, /npm install/, 'the remedy is named');
    assert.match(result.message, /1 of 2 declared packages/);
    assert.doesNotMatch(result.message, /^\s+at /m, 'a diagnostic is not a stack trace');
    assert.doesNotMatch(result.message, /node:internal/);
    // The surviving package is still reported as resolved, so the count above cannot be a guess.
    assert.equal(resolveDependencyEntry('dep-alpha', { worktree }).missing, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a manifest with no dependencies and a repository with no manifest both skip the check', () => {
  const dir = makeDir('dep-int-skip-');
  try {
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, 'package.json'), '{"name":"fixture","scripts":{}}\n');
    const empty = checkDependencyTree({ repo: dir, worktree });
    assert.equal(empty.status, 'skipped');
    assert.match(empty.message, /declares no dependencies/);
    // No package.json anywhere (the shape most existing fixtures use): skipped, never failed.
    const bare = checkDependencyTree({ repo: path.join(dir, 'nope'), worktree });
    assert.equal(bare.status, 'skipped');
    assert.match(bare.message, /the dependency check is skipped/);
    // A corrupt manifest is a real failure, not a silent skip: it names the file it could not read.
    fs.writeFileSync(path.join(worktree, 'package.json'), '{"name": broken}\n');
    assert.throws(() => checkDependencyTree({ repo: dir, worktree }), /could not read the dependency manifest/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an ESM-only package counts as installed even though the CJS resolver cannot enter it', () => {
  const dir = makeDir('dep-int-esm-');
  try {
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(path.join(worktree, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(worktree, 'package.json'), '{"dependencies":{"pi-taskflow-like":"1.0.0"}}\n');
    // The y0x shape of a vendored package: "exports" with an import condition and no require one,
    // so require.resolve throws ERR_PACKAGE_PATH_NOT_EXPORTED on an installed package. Reading the
    // check as "the resolver succeeded" would fail every leaf on a healthy tree.
    const pkg = path.join(worktree, 'node_modules', 'pi-taskflow-like');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"pi-taskflow-like","version":"1.0.0","type":"module","exports":{"import":"./index.js"}}\n');
    fs.writeFileSync(path.join(pkg, 'index.js'), 'export const ok = true;\n');
    const result = checkDependencyTree({ repo: dir, worktree });
    assert.equal(result.status, 'ok', JSON.stringify(result.missing));
    assert.equal(resolveDependencyEntry('pi-taskflow-like', { worktree }).resolved, path.join(pkg, 'package.json'));
    // A declared package that is genuinely absent is still reported, resolver error and all.
    fs.rmSync(pkg, { recursive: true, force: true });
    const missing = checkDependencyTree({ repo: dir, worktree });
    assert.equal(missing.status, 'failed');
    assert.deepEqual(missing.missing.map((entry) => entry.name), ['pi-taskflow-like']);
    assert.match(missing.message, /npm install/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// --- the rule: a workspace phase never costs the base tree -----------------------------------

test('every workspace phase wires the integrity guard around its work', () => {
  // The guard's behaviour is pinned above; this pins that the three phases actually CALL it. Without
  // the call the end-to-end cleanup/merge tests still pass (nothing in a healthy fixture breaks),
  // so removing a call would otherwise be a surviving mutant.
  for (const [script, phase] of [['preflight.mjs', 'worktree removal'], ['cleanup.mjs', 'cleanup'], ['merge.mjs', 'merge']]) {
    const source = fs.readFileSync(path.join(scripts, script), 'utf8');
    assert.match(source, /dependencyTreeEntries\(repo\)/, `${script} must fingerprint the base tree before it runs`);
    assert.ok(source.includes(`phase: '${phase}'`), `${script} must report damage as '${phase}'`);
  }
});

test('the integrity guard names the phase and the entries a phase deleted', () => {
  const dir = makeDir('dep-int-guard-');
  try {
    for (const name of ['dep-alpha', 'dep-beta', 'dep-gamma']) makePackage(dir, name, 1);
    const before = dependencyTreeEntries(dir);
    assert.deepEqual(before, ['dep-alpha', 'dep-beta', 'dep-gamma']);
    assert.doesNotThrow(() => assertDependencyTreeIntact({ dir, before, phase: 'cleanup' }));
    // A concurrent install ADDS a package: not damage.
    makePackage(dir, 'dep-delta', 4);
    assert.doesNotThrow(() => assertDependencyTreeIntact({ dir, before, phase: 'merge' }));
    // A partial wipe used to pass a "did the tree go to zero?" check; every lost entry is named.
    fs.rmSync(path.join(dir, 'node_modules', 'dep-beta'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'node_modules', 'dep-gamma'), { recursive: true, force: true });
    assert.throws(
      () => assertDependencyTreeIntact({ dir, before, phase: 'cleanup' }),
      /cleanup deleted 2 of 3 entries from .*node_modules: dep-beta, dep-gamma/,
    );
    // No tree at all (a fixture repository) is not damage either.
    const empty = makeDir('dep-int-empty-');
    try {
      assert.equal(dependencyTreeEntries(empty), null);
      assert.doesNotThrow(() => assertDependencyTreeIntact({ dir: empty, before: null, phase: 'merge' }));
    } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// --- end to end: preflight refuses a leaf whose tree is incomplete -----------------------------

test('preflight fails before gates when the linked tree lost a declared dependency', () => {
  const dir = makeDir('dep-int-preflight-');
  try {
    const { repo, git } = makeRepo(dir);
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({
      name: 'fixture',
      dependencies: { 'dep-alpha': '1.0.0', 'dep-beta': '1.0.0' },
      devDependencies: { 'dep-dev': '1.0.0' },
    }));
    git(['add', 'package.json']);
    git(['commit', '-qm', 'deps']);
    // The base repository owns the tree; the worktree will link it.
    for (const name of ['dep-alpha', 'dep-beta', 'dep-dev']) makePackage(repo, name, 1);
    const worktree = path.join(dir, 'wt');
    const env = phaseEnv(dir, { repo, worktree, script: preflight });

    const healthy = runScript(preflight, repo, env);
    assert.equal(healthy.status, 0, `preflight failed on a complete tree: ${healthy.stderr || healthy.stdout}`);
    assert.match(healthy.stdout, /PREFLIGHT: all 3 declared dependencies resolve from the worktree/);
    assert.ok(fs.existsSync(path.join(worktree, 'node_modules', 'dep-dev', 'index.js')),
      'the entry points must resolve through the link, not merely exist as a path');

    // The y0x shape: one declared package is simply gone from the base tree.
    fs.rmSync(path.join(repo, 'node_modules', 'dep-dev'), { recursive: true, force: true });
    const broken = runScript(preflight, repo, env);
    const output = `${broken.stderr}\n${broken.stdout}`;
    assert.notEqual(broken.status, 0, 'an incomplete tree must stop the campaign before gates');
    assert.match(broken.stderr, /dep-dev/, 'the diagnostic names the missing package');
    assert.match(broken.stderr, /npm install/, 'the diagnostic names the remedy');
    assert.match(broken.stderr, /1 of 3 declared packages/);
    // Acceptance 3: a named diagnostic, not an uncaught exception.
    assert.doesNotMatch(output, /^\s+at /m, 'no stack frames');
    assert.doesNotMatch(output, /node:internal|ERR_MODULE_NOT_FOUND: Cannot find/);
    // Nothing was installed or pruned to "fix" it: the two surviving packages are untouched.
    assert.deepEqual(dependencyTreeEntries(repo), ['dep-alpha', 'dep-beta']);
    assert.equal(fs.readFileSync(path.join(repo, 'node_modules', 'dep-alpha', 'index.js'), 'utf8'), 'module.exports = 1;\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// --- end to end: the workspace phases leave the base tree alone --------------------------------

test('a leaf cleanup leaves every base dependency intact', () => {
  const dir = makeDir('dep-int-cleanup-');
  try {
    const { repo, git } = makeRepo(dir);
    makePackage(repo, 'dep-alpha', 1);
    makePackage(repo, 'dep-beta', 2);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/test-leaf', worktree, 'HEAD']).status, 0);
    // Production shape: the worktree links the base tree instead of owning one.
    linkDeps(path.join(repo, 'node_modules'), path.join(worktree, 'node_modules'));
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'result.json'), '{"status":"merged"}\n');

    const result = runScript(cleanup, repo, phaseEnv(dir, { repo, worktree, script: cleanup }));
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, `cleanup failed: ${output}`);
    assert.match(output, /unlinked the worktree node_modules link/, 'the link goes before the tree');
    assert.match(output, /CLEANUP OK/);
    assert.equal(fs.existsSync(worktree), false, 'the worktree is gone');
    // Acceptance 2: the whole tree survived, not just one file.
    assert.deepEqual(dependencyTreeEntries(repo), ['dep-alpha', 'dep-beta']);
    assert.equal(fs.readFileSync(path.join(repo, 'node_modules', 'dep-beta', 'index.js'), 'utf8'), 'module.exports = 2;\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a merge leaves the base dependency tree exactly as it found it', () => {
  const dir = makeDir('dep-int-merge-');
  try {
    const { repo, git } = makeRepo(dir);
    makePackage(repo, 'dep-alpha', 7);
    const worktree = path.join(dir, 'wt');
    const baseSha = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['worktree', 'add', '-q', '-b', 'tf-campaign/test-leaf', worktree, baseSha]);
    linkDeps(path.join(repo, 'node_modules'), path.join(worktree, 'node_modules'));
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
    fs.writeFileSync(path.join(worktree, 'main.txt'), 'base\nleaf\n');

    const result = runScript(merge, worktree, phaseEnv(dir, {
      repo, worktree, script: merge,
      extra: {
        TF_MVP_FILES_HINT: 'main.txt',
        TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
        // A private lock: this test must not queue behind an unrelated suite's merge window.
        TF_MVP_TEST_LOCK: path.join(dir, 'test-suite.lock'),
      },
    }));
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, `merge failed: ${output}`);
    assert.match(output, /MERGE OK/);
    assert.deepEqual(dependencyTreeEntries(repo), ['dep-alpha'], 'the merge deleted nothing from the base tree');
    assert.equal(fs.readFileSync(path.join(repo, 'node_modules', 'dep-alpha', 'index.js'), 'utf8'), 'module.exports = 7;\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
