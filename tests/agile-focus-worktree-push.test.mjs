// agile-focus-worktree group 4 (tasks 4.3/4.4): the named TF_MVP_PUSH gate in br-export.mjs and the
// def's build-time binding of the `push` arg. Push is verified as REAL behavior against a throwaway
// bare remote (owner seed: never a mocked assertion). Fixture pattern:
// tests/br-export-tail-recovery.test.mjs (repo + committed .beads/issues.jsonl + br shim +
// committed .gitignore '.pi/'), extended with a bare remote whose upstream tracking is established
// at setup via `git push -u origin HEAD` — without it the absent/1 cases fail with a no-upstream git
// error (128) instead of exercising the gate (plan-review minor).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildAgileFocusWorktreeDef } from '../docs/plans/taskflow-pilot/agile-focus-worktree.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const phaseRunner = path.join(scripts, 'phase-runner.mjs');

// This worktree carries an ambient TASKFLOW_DETACHED_CONTROL_RUN_ID; every case strips the
// ambient run-id variables and binds explicit TF_MVP_RUN_ID values, so tail artifacts are keyed by
// the real run id, never the ambient one (owner rule).
const BASE_ENV = (() => {
  const env = { ...process.env };
  delete env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  delete env.TF_MVP_RUN_ID;
  delete env.TF_MVP_PUSH;
  return env;
})();

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const runScript = (script, cwd, env) => spawnSync(process.execPath, [path.join(scripts, script)], { cwd, env, encoding: 'utf8', windowsHide: true });

/**
 * Repo + throwaway bare remote. The committed .gitignore keeps .pi/ bookkeeping out of the
 * boundary's clean-tree check; the committed .beads/issues.jsonl gives the boundary its only
 * legitimate dirt; upstream tracking is established with `git push -u origin HEAD` at setup.
 * `unrelatedDirt` makes the br shim write an unrelated file inside the write window.
 */
function pushFixture(t, { unrelatedDirt = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-push-'));
  if (t && typeof t.after === 'function') t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(dir, 'repo');
  const remote = path.join(dir, 'remote.git');
  fs.mkdirSync(repo, { recursive: true });
  for (const args of [['init', '-q'], ['config', 'user.email', 't@example.test'], ['config', 'user.name', 'Test']]) {
    assert.equal(git(repo, ...args).status, 0);
  }
  assert.equal(git(dir, 'init', '--bare', '-q', remote).status, 0);
  fs.mkdirSync(path.join(repo, '.beads'));
  fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'old\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.pi/\n');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'clean\n');
  assert.equal(git(repo, 'add', '.').status, 0);
  assert.equal(git(repo, 'commit', '-qm', 'base').status, 0);
  assert.equal(git(repo, 'remote', 'add', 'origin', remote).status, 0);
  assert.equal(git(repo, 'push', '-u', 'origin', 'HEAD').status, 0, 'setup establishes upstream tracking');
  const branch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();
  const setupSha = git(repo, 'rev-parse', 'HEAD').stdout.trim();
  const shim = path.join(dir, 'br-shim.mjs');
  fs.writeFileSync(shim,
    `import fs from 'node:fs';\n` +
    `fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'exported\\n');\n` +
    (unrelatedDirt ? `fs.writeFileSync(${JSON.stringify(path.join(repo, 'unrelated.txt'))}, 'dirt\\n');\n` : ''));
  return {
    dir, repo, remote, branch, setupSha, shim,
    brBin: `"${process.execPath}" "${shim}"`,
    /** The remote's own ref for the leaf branch — read from the remote, never a mocked assertion. */
    remoteRef: () => git(repo, '--git-dir', remote, 'rev-parse', `refs/heads/${branch}`).stdout.trim(),
    head: () => git(repo, 'rev-parse', 'HEAD').stdout.trim(),
  };
}

const baseEnv = (fx, taskId, runId, push) => ({
  ...BASE_ENV,
  TF_MVP_REPO: fx.repo,
  TF_MVP_BR_BIN: fx.brBin,
  TF_MVP_TASK_ID: taskId,
  TF_MVP_RUN_ID: runId,
  ...(push === undefined ? {} : { TF_MVP_PUSH: push }),
});

test('TF_MVP_PUSH absent keeps the legacy remote probe: the remote advances with upstream set', (t) => {
  const fx = pushFixture(t);
  const exported = runScript('br-export.mjs', fx.repo, baseEnv(fx, 'push-absent', 'run-absent'));
  assert.equal(exported.status, 0, exported.stderr || exported.stdout);
  assert.equal(git(fx.repo, 'rev-parse', '--abbrev-ref', '@{upstream}').stdout.trim(), `origin/${fx.branch}`, 'upstream tracking exists at setup');
  assert.equal(fx.remoteRef(), fx.head(), 'the remote advances to the local SHA (legacy behavior)');
  assert.notEqual(fx.head(), fx.setupSha, 'the beads export commit landed locally');
});

test('TF_MVP_PUSH=0 suppresses the push: the remote ref stays at the setup commit', (t) => {
  const fx = pushFixture(t);
  const exported = runScript('br-export.mjs', fx.repo, baseEnv(fx, 'push-zero', 'run-zero', '0'));
  assert.equal(exported.status, 0, exported.stderr || exported.stdout);
  assert.notEqual(fx.head(), fx.setupSha, 'the beads export commit landed locally');
  assert.equal(fx.remoteRef(), fx.setupSha, 'the remote ref is unchanged');
});

test('TF_MVP_PUSH=1 pushes after the gate: the remote advances to the local SHA', (t) => {
  const fx = pushFixture(t);
  const exported = runScript('br-export.mjs', fx.repo, baseEnv(fx, 'push-one', 'run-one', '1'));
  assert.equal(exported.status, 0, exported.stderr || exported.stdout);
  assert.notEqual(fx.head(), fx.setupSha, 'the beads export commit landed locally');
  assert.equal(fx.remoteRef(), fx.head(), 'the remote advances to the local SHA');
});

test('an invalid TF_MVP_PUSH value fails naming the variable before the write window', (t) => {
  const fx = pushFixture(t);
  const rejected = runScript('br-export.mjs', fx.repo, baseEnv(fx, 'push-bad', 'run-bad', '2'));
  assert.notEqual(rejected.status, 0);
  assert.match(`${rejected.stderr}${rejected.stdout}`, /TF_MVP_PUSH/);
  assert.equal(fx.head(), fx.setupSha, 'HEAD is unchanged: the gate is validated before the write window');
  assert.equal(fs.readFileSync(path.join(fx.repo, '.beads', 'issues.jsonl'), 'utf8'), 'old\n', 'the br shim never ran');
  assert.equal(fx.remoteRef(), fx.setupSha, 'the remote is unchanged');
  assert.equal(fs.existsSync(path.join(fx.repo, '.pi', 'taskflows', 'tail-failures', 'push-bad.run-bad.json')), false, 'no tail artifact on an invalid gate');
});

test('UNRELATED_DIRT records a run-scoped tail failure and exits 0 without pushing', (t) => {
  const fx = pushFixture(t, { unrelatedDirt: true });
  const exported = runScript('br-export.mjs', fx.repo, baseEnv(fx, 'push-dirt', 'run-dirt', '0'));
  assert.equal(exported.status, 0, exported.stderr || exported.stdout);
  const failurePath = path.join(fx.repo, '.pi', 'taskflows', 'tail-failures', 'push-dirt.run-dirt.json');
  assert.ok(fs.existsSync(failurePath), 'the tail failure is run-scoped under the explicit run id');
  const failure = JSON.parse(fs.readFileSync(failurePath, 'utf8'));
  assert.equal(failure.taskId, 'push-dirt');
  assert.equal(failure.runId, 'run-dirt', 'the failure names the explicit run id, never the ambient one');
  assert.equal(failure.phase, 'br-export');
  assert.ok(failure.dirtyPaths.includes('unrelated.txt'), 'the unrelated dirt is named');
  assert.equal(fx.head(), fx.setupSha, 'no commit landed: the boundary refused before committing');
  assert.equal(fx.remoteRef(), fx.setupSha, 'nothing was pushed');
});

// === Task 4.4: the def bakes TF_MVP_PUSH from its `push` arg at build time. ===

const interpolate = (template, args) => template.replace(/\{args\.(\w+)\}/g, (_, key) => String(args[key] ?? ''));

function defInput(fx, push) {
  return {
    issue: 'push-def',
    repoCwd: fx.repo,
    worktreeCwd: path.join(fx.dir, 'leaf'),
    blockerDir: path.join(fx.dir, 'blockers'),
    gateCommand: 'node -e "process.exit(0)"',
    planSeed: '',
    openspecSlug: '',
    taskText: 'def-driven push gate test',
    flowSource: 'agile-focus.json',
    mergeModel: '',
    ...(push === undefined ? {} : { push }),
  };
}

function runDefBrExport(fx, input, runId) {
  const def = buildAgileFocusWorktreeDef(input);
  const phase = def.phases.find((entry) => entry.id === 'br-export');
  assert.ok(phase, 'the def carries a br-export phase');
  const args = {
    issue: input.issue, repoCwd: input.repoCwd, worktreeCwd: input.worktreeCwd,
    blockerDir: input.blockerDir, gateCommand: input.gateCommand, planSeed: input.planSeed,
    openspecSlug: input.openspecSlug, taskText: input.taskText, flowSource: input.flowSource,
  };
  const pairs = phase.run.slice(2).map((entry) => interpolate(entry, args));
  return {
    phase,
    result: spawnSync(process.execPath, [phaseRunner, 'br-export', ...pairs], {
      cwd: fx.repo, encoding: 'utf8', windowsHide: true,
      env: { ...BASE_ENV, TF_MVP_BR_BIN: fx.brBin, TF_MVP_RUN_ID: runId },
    }),
  };
}

test('a migrated def without push bakes TF_MVP_PUSH=0 and leaves the remote unchanged', (t) => {
  const fx = pushFixture(t);
  const { phase, result } = runDefBrExport(fx, defInput(fx), 'run-def-migrated');
  assert.ok(phase.run.includes('TF_MVP_PUSH=0'), 'the migrated def bakes TF_MVP_PUSH=0 at build time');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.notEqual(fx.head(), fx.setupSha, 'the beads export commit landed locally');
  assert.equal(fx.remoteRef(), fx.setupSha, 'a migrated campaign without push leaves the remote unchanged');
});

test('push: true bakes TF_MVP_PUSH=1 and advances the remote', (t) => {
  const fx = pushFixture(t);
  const { phase, result } = runDefBrExport(fx, defInput(fx, true), 'run-def-pushed');
  assert.ok(phase.run.includes('TF_MVP_PUSH=1'), 'push: true bakes TF_MVP_PUSH=1 at build time');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fx.remoteRef(), fx.head(), 'the remote advances to the local SHA');
});

test('CAMPAIGN.md states the migrated-campaign local default', () => {
  const docs = fs.readFileSync(path.join(repoRoot, 'docs', 'CAMPAIGN.md'), 'utf8');
  assert.match(docs, /TF_MVP_PUSH=0/, 'the docs state the baked default');
  assert.match(docs, /opt-in/i, 'the docs state publication is opt-in');
});