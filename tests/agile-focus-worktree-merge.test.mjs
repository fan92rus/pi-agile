// agile-focus-worktree group 3 (tasks 3.2/3.3): the merge-agent verdict contract, the decision
// artifact validation and the locked application's guards. Real-git fixtures come from
// tests/fixtures/agile-focus-worktree; the legacy merge behavior itself stays pinned by
// tests/merge-imports.test.mjs, tests/merge-operator-wip.test.mjs and
// tests/merge-hook-tolerance.test.mjs (unchanged).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAgileFocusWorktreeDef } from '../docs/plans/taskflow-pilot/agile-focus-worktree.ts';
import { git, makeFocusFixture, runPhase } from './fixtures/agile-focus-worktree/builder.mjs';
import { baseMoved, clean, invalidShape, textConflict } from './fixtures/agile-focus-worktree/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const mergeScript = path.join(scripts, 'merge.mjs');
const EXPECTED_EXPORTS = [
  'assertDependencyTreeIntactAfter', 'commitInternal', 'fingerprintDependencyTree',
  'restoreBeadsArtifacts', 'restoreOperatorWip', 'runWithHookIsolation', 'stashOperatorWip',
];

const sampleInput = {
  issue: 'leaf-1',
  repoCwd: path.join(os.tmpdir(), 'afw-repo'),
  worktreeCwd: path.join(os.tmpdir(), 'afw-repo', '.tf-worktrees', 'leaf-1'),
  blockerDir: path.join(os.tmpdir(), 'afw-repo', '.pi', 'agile-focus-blockers', 'leaf-1'),
  gateCommand: 'npm run test:unit',
  planSeed: 'group 3 only',
  openspecSlug: 'agile-focus-worktree',
  taskText: 'Implement group 3 only',
  flowSource: path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'),
  mergeModel: 'zcode/glm-5.4',
  push: false,
};

test('importing merge.mjs as a module executes nothing and exposes exactly the named helper exports', () => {
  // No TF_MVP_* env at all: if the guard failed, the legacy body would die on its required env
  // with MERGE FAIL and exit 1.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(TF_MVP_|TASKFLOW_|PI_TASKFLOW_)/.test(key)) delete env[key];
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import * as merge from ${JSON.stringify(pathToFileURL(mergeScript).href)}; console.log(Object.keys(merge).sort().join(','));`],
    { encoding: 'utf8', env, windowsHide: true });
  assert.equal(result.status, 0, `importing the module must not run the legacy merge: ${result.stderr}`);
  assert.equal(result.stdout.trim(), EXPECTED_EXPORTS.join(','));
});

test('merge-agent phase carries the locked tool set, mergeModel, the verdict schema and the no-wait rule', () => {
  const def = buildAgileFocusWorktreeDef(sampleInput);
  const mergeAgent = def.phases.find((entry) => entry.id === 'merge-agent');
  assert.equal(mergeAgent.type, 'agent');
  assert.deepEqual(mergeAgent.tools, ['bash', 'read', 'write', 'edit', 'intercom', 'contact_supervisor', 'ctx_read', 'ctx_grep', 'ctx_find', 'ctx_ls', 'ctx_shell', 'ffgrep', 'fffind']);
  assert.equal(mergeAgent.model, sampleInput.mergeModel, 'merge agent uses mergeModel');
  assert.ok(mergeAgent.task.includes('exactly these top-level keys: verdict (non-empty string), decisions (array), commit, conflicts, gates, pushed'),
    'the task text names the JSON verdict schema');
  assert.ok(/must not wait for an answer or delegate the verdict/.test(mergeAgent.task), 'no-wait consultation rule');
  assert.ok(/record your own decision with evidence even if no answer arrives/.test(mergeAgent.task),
    'the recorded verdict survives an unanswered consultation');
  assert.ok(/Never mutate master/.test(mergeAgent.task), 'the agent task text pins the master-mutation ban');
  assert.equal(mergeAgent.cwd, '{args.worktreeCwd}', 'merge-agent runs inside the worktree (arg template, resolved at launch)');
});

test('master stays untouched until focus-merge, then lands a real two-parent merge commit with the handoff', (t) => {
  const fx = clean(t);
  const masterBefore = fx.masterSha();
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json')),
    'the agent recorded its decisions in the worktree');
  assert.equal(fx.masterSha(), masterBefore, 'writing the decision artifact never touches master');
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /FOCUS MERGE OK/);
  const handoffFile = path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt');
  assert.ok(fs.existsSync(handoffFile), 'the commit handoff is written');
  const handoff = fs.readFileSync(handoffFile, 'utf8').trim();
  assert.match(handoff, /^[0-9a-f]{40}$/);
  const parents = git(fx.repo, ['rev-list', '--parents', '-n', '1', handoff]).split(/\s+/).slice(1);
  assert.equal(parents.length, 2, 'the merge commit has two parents');
  assert.ok(parents.includes(masterBefore), 'the old master is a parent');
  assert.ok(parents.includes(fx.leafTip()), 'the leaf tip is the other parent');
  assert.notEqual(fx.masterSha(), masterBefore, 'master moved only through the locked merge');
});

test('a recorded resolution is applied in the worktree only and the verdict survives the merge', (t) => {
  const fx = textConflict(t);
  const decisionsFile = path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json');
  const before = fs.readFileSync(decisionsFile, 'utf8');
  const masterBefore = fx.masterSha();
  // No consultation answer exists anywhere in the fixture: the run must proceed on the recorded
  // verdict without waiting, and the merge phase must never replace it.
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(decisionsFile, 'utf8'), before, 'the merge phase never replaces the recorded verdict');
  const content = fs.readFileSync(path.join(fx.repo, 'notes.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(content, 'base\nmerged intent\n', 'the resolution reached master through the merge');
  assert.notEqual(fx.masterSha(), masterBefore);
});

test('a missing, unparseable or malformed decision artifact fails focus-merge before any mutation', (t) => {
  // Missing artifact.
  const missing = makeFocusFixture(t);
  missing.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  const missingResult = runPhase('focus-merge', missing, [`TF_MVP_MERGE_LOCK=${path.join(missing.dir, 'lock')}`]);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /focus-merge-decisions\.json is missing/);
  assert.equal(missing.masterSha(), missing.baseSha, 'master untouched');
  assert.ok(fs.existsSync(missing.worktree), 'the worktree is retained');
  assert.equal(fs.existsSync(path.join(missing.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no handoff without a valid decision');

  // Unparseable JSON.
  const broken = makeFocusFixture(t);
  broken.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  fs.writeFileSync(path.join(broken.worktree, '.taskflow-mvp', 'focus-merge-decisions.json'), 'not json at all\n');
  const brokenResult = runPhase('focus-merge', broken, [`TF_MVP_MERGE_LOCK=${path.join(broken.dir, 'lock')}`]);
  assert.notEqual(brokenResult.status, 0);
  assert.match(brokenResult.stderr, /not valid JSON/);
  assert.equal(broken.masterSha(), broken.baseSha, 'master untouched');

  // Valid JSON, malformed shape.
  const invalid = invalidShape(t);
  const invalidResult = runPhase('focus-merge', invalid, [`TF_MVP_MERGE_LOCK=${path.join(invalid.dir, 'lock')}`]);
  assert.notEqual(invalidResult.status, 0);
  assert.match(invalidResult.stderr, /decisions must be an array/);
  assert.equal(invalid.masterSha(), invalid.baseSha, 'master untouched');
  assert.ok(fs.existsSync(invalid.worktree), 'the worktree is retained');
});

test('base-moved fails before mutation and retains the worktree with its decision artifact', (t) => {
  const fx = baseMoved(t);
  const movedSha = fx.masterSha();
  const leafBefore = fx.leafTip();
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /base-moved/);
  assert.equal(fx.masterSha(), movedSha, 'the failed run leaves master exactly where it was');
  assert.equal(fx.leafTip(), leafBefore, 'the leaf branch is untouched');
  assert.ok(fs.existsSync(fx.worktree), 'the worktree is retained');
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json')),
    'the decision artifact survives for the operator');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no handoff on failure');
});

test('the new path contains no force push, reset --hard, raw br or legacy policy tokens', () => {
  for (const name of ['focus-merge.mjs', 'post-merge-gate.mjs']) {
    const source = fs.readFileSync(path.join(scripts, name), 'utf8');
    assert.doesNotMatch(source, /\bpush\b/, `${name}: no push of any kind`);
    assert.doesNotMatch(source, /'--hard'/, `${name}: no reset --hard`);
    assert.doesNotMatch(source, /spawn(Sync)?\(\s*['"]br['"]/, `${name}: no raw br spawn`);
    assert.doesNotMatch(source, /TF_MVP_BR_BIN/, `${name}: the br binary stays at the boundary`);
    assert.doesNotMatch(source, /TF_MVP_FILES_HINT/, `${name}: no legacy files-hint policy`);
    assert.doesNotMatch(source, /resolveUnionConflicts/, `${name}: no union-conflict policy`);
  }
  // Master mutation belongs to locked script phases only: focus-merge is a script phase behind
  // the merge lock, and the agent task text pins the ban.
  const def = buildAgileFocusWorktreeDef(sampleInput);
  const focusMerge = def.phases.find((entry) => entry.id === 'focus-merge');
  assert.equal(focusMerge.type, 'script');
  assert.ok(focusMerge.run.some((part) => part.startsWith('TF_MVP_MERGE_LOCK=')), 'focus-merge runs under the merge lock');
});