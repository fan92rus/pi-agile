// agile-focus-worktree group 2: real-git proof for worktree ownership and safety.
// A1: prepareWorkspace (junction, base SHA, idempotent acquisition) via a fresh linked worktree.
// A2: marker-bounded info/exclude entries, clean status, operator/sibling preservation, removal.
// A3: cleanup retention pointer on failure and unlink-before-release on success; both failure hooks.
// A4: the eight nested bindings, cwd split, verbatim gate commands and no in-flow commit/push/br.
// Group 10: run-scoped prepare exclusions — two retained runs clean independently; legacyBlocks
// is an explicit named option with per-block evidence, never the default.
// Group 11: focus success retention — the success keep cleanup retains the worktree with a
// readable uncommitted diff; the pointer names the run id derived from the detached env.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateTaskflow } from 'taskflow-core/schema';
import { verifyTaskflow } from 'taskflow-core/verify';

import { buildAgileFocusWorktreeDef } from '../docs/plans/taskflow-pilot/agile-focus-worktree.ts';
import { buildCampaignDef } from '../extensions/pi-agile/campaign.ts';
import { blockerExclusionPattern, PREPARE_MARKER, prepareWorkspace, removePrepareExclusions } from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (value) => value.replaceAll('\\', '/');
const phaseRunner = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'phase-runner.mjs');
const workspacePrepare = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'workspace-prepare.mjs');
const cleanup = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'cleanup.mjs');
const baseFlow = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'), 'utf8'));

const git = (args, cwd) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  assert.equal(result.status, 0, `git ${args.join(' ')} in ${cwd}: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
};

function makeRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(['init', '-q'], repo);
  git(['config', 'user.email', 'worker@example.com'], repo);
  git(['config', 'user.name', 'Worker'], repo);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'package.json'), '{"name":"dep","main":"index.js"}\n');
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'module.exports = 42;\n');
  // The repo declares its own dependency setup; committed so the worktree runs it too.
  fs.mkdirSync(path.join(repo, '.taskflow'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.taskflow', 'setup.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\nmkdir -p node_modules/dep\n' +
      "printf '%s\\n' '{\"name\":\"dep\",\"main\":\"index.js\"}' > node_modules/dep/package.json\n" +
      "echo 'module.exports = 42;' > node_modules/dep/index.js\n");
  fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '# operator line\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'base'], repo);
  return repo;
}

function excludeFile(repo, worktree) {
  const cwd = fs.existsSync(worktree) ? worktree : repo;
  const resolved = git(['rev-parse', '--git-path', 'info/exclude'], cwd);
  return path.isAbsolute(resolved) ? resolved : path.resolve(cwd, resolved);
}

function markerLines(text) {
  return (text.match(new RegExp(`^# >>> ${PREPARE_MARKER} `, 'gm')) ?? []).length;
}

// A1/A2: fresh prepare runs the repo setup.sh to install a dependency, stamps the exact base HEAD,
// keeps bookkeeping out of git status and is idempotent for one task/run.
test('prepareWorkspace creates one linked worktree, runs the repo setup script and writes one exclusion block', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-prepare-'));
  try {
    const repo = makeRepo(dir);
    const sibling = path.join(dir, 'sibling');
    git(['worktree', 'add', '-q', '-b', 'tf-focus/sibling', sibling, 'HEAD'], repo);
    const worktree = path.join(dir, 'leaf');
    const blockerDir = path.join(repo, '.pi', 'agile-focus-blockers', 'leaf-1');
    const input = { repo, worktree, branch: 'tf-focus/leaf-1', taskId: 'leaf-1', runId: 'run-1', blockerDir };

    const first = prepareWorkspace(input);
    assert.equal(first.mode, 'created');
    const baseSha = git(['rev-parse', 'HEAD'], repo);
    assert.equal(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim(), baseSha);
    assert.equal(first.baseSha, baseSha);

    const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(require("dep")))'], {
      cwd: worktree, encoding: 'utf8',
    });
    assert.equal(probe.status, 0, probe.stderr);
    assert.equal(probe.stdout, '42', 'a fresh worktree resolves a dependency installed by the repo setup script');

    // Blocker mirrors and Taskflow metadata exist inside the worktree but are not part of its diff.
    fs.mkdirSync(path.join(worktree, '.pi', 'agile-focus-blockers', 'leaf-1'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.pi', 'agile-focus-blockers', 'leaf-1', 'plan.json'), '{"verdict":"pass"}\n');
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'work.json'), '{"verdict":"pass"}\n');
    fs.mkdirSync(blockerDir, { recursive: true });
    fs.writeFileSync(path.join(blockerDir, 'plan.json'), '{"verdict":"pass"}\n');
    assert.equal(git(['status', '--porcelain'], worktree), '', 'bookkeeping never appears in worktree status');
    assert.equal(git(['status', '--porcelain'], sibling), '', 'a sibling worktree stays clean');

    const file = excludeFile(repo, worktree);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^# operator line$/m, 'operator lines are preserved');
    assert.match(text, new RegExp(`^# >>> ${PREPARE_MARKER} taskId=leaf-1 runId=run-1$`, 'm'));
    assert.match(text, /^\/\.taskflow-mvp\/$/m);
    assert.equal(blockerExclusionPattern({ repo, worktree, blockerDir }), '/.pi/agile-focus-blockers/leaf-1/');
    assert.match(text, /^\/\.pi\/agile-focus-blockers\/leaf-1\/$/m, 'worktree-relative blocker mirror path is pinned');
    assert.equal(markerLines(text), 1);

    const second = prepareWorkspace(input);
    assert.equal(second.mode, 'reused');
    assert.equal(second.baseSha, baseSha);
    assert.equal(fs.readdirSync(worktree).filter((entry) => entry === 'node_modules').length, 1);
    assert.equal(markerLines(fs.readFileSync(file, 'utf8')), 1, 'a repeated prepare does not duplicate its block');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A2/A3 success: the real phase-runner entry copies artifacts, removes only prepare markers, and
// checks the base dependency tree survived the release (no junction exists to unlink).
test('success cleanup releases the worktree and removes prepare exclusions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-success-'));
  try {
    const repo = makeRepo(dir);
    const sibling = path.join(dir, 'sibling');
    git(['worktree', 'add', '-q', '-b', 'tf-focus/sibling', sibling, 'HEAD'], repo);
    // The sibling has its own prepare block in the same common info/exclude; cleanup of this leaf
    // must not touch it.
    prepareWorkspace({ repo, worktree: sibling, branch: 'tf-focus/sibling', taskId: 'leaf-sibling', runId: 'run-sibling' });
    const worktree = path.join(dir, 'leaf');
    prepareWorkspace({ repo, worktree, branch: 'tf-focus/leaf-2', taskId: 'leaf-2', runId: 'run-2', blockerDir: path.join(repo, '.pi', 'agile-focus-blockers', 'leaf-2') });
    const metadata = path.join(worktree, '.taskflow-mvp');
    const resultText = '{"status":"merged","merged":true,"brClosed":true,"commit":"abc"}\n';
    fs.writeFileSync(path.join(metadata, 'result.json'), resultText);
    fs.writeFileSync(path.join(metadata, 'result.run-2.json'), resultText);
    fs.writeFileSync(path.join(metadata, 'gates.log'), 'gates ok\n');
    const file = excludeFile(repo, worktree);

    const result = spawnSync(process.execPath, [phaseRunner, 'cleanup',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-focus/leaf-2',
      'TF_MVP_TASK_ID=leaf-2', 'TF_MVP_RUN_ID=run-2'], { cwd: repo, encoding: 'utf8' });
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, text);
    assert.match(text, /base dependency tree intact after release/, 'cleanup confirms the base tree survived');
    assert.ok(!text.includes('unlinked the worktree node_modules link'), 'no junction to unlink under the setup.sh model');
    assert.equal(fs.existsSync(worktree), false, 'success cleanup releases the worktree');
    assert.equal(fs.existsSync(path.join(repo, 'node_modules', 'dep', 'index.js')), true);
    assert.equal(fs.existsSync(path.join(repo, '.pi', 'taskflows', 'results', 'leaf-2.run-2.json')), true);
    const excluded = fs.readFileSync(file, 'utf8');
    assert.match(excluded, /^# operator line$/m);
    assert.equal(markerLines(excluded), 1, 'only the sibling preparation block survives');
    assert.ok(!excluded.includes('taskId=leaf-2'), 'this leaf marker is removed');
    assert.ok(!excluded.includes('/.pi/agile-focus-blockers/leaf-2/'), 'this leaf blocker pattern is removed');
    assert.match(excluded, new RegExp(`^# >>> ${PREPARE_MARKER} taskId=leaf-sibling runId=run-sibling$`, 'm'));
    assert.equal(git(['status', '--porcelain'], sibling), '', 'sibling status is unchanged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A2/A3 keep mode: the phase entry writes blockers, failure cleanup keeps them plus a parseable
// pointer, and removes its marker block before that pointer is written.
test('blocked focus keeps worktree, blockers and a durable pointer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-retained-'));
  try {
    const repo = makeRepo(dir);
    const sibling = path.join(dir, 'sibling');
    git(['worktree', 'add', '-q', '-b', 'tf-focus/sibling', sibling, 'HEAD'], repo);
    const worktree = path.join(dir, 'leaf');
    const blockerDir = path.join(worktree, '.pi', 'agile-focus-blockers', 'leaf-3');
    const prepare = spawnSync(process.execPath, [phaseRunner, 'workspace-prepare',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-focus/leaf-3',
      'TF_MVP_TASK_ID=leaf-3', 'TF_MVP_RUN_ID=run-3', `TF_MVP_BLOCKER_DIR=${blockerDir}`],
    { cwd: repo, encoding: 'utf8' });
    assert.equal(prepare.status, 0, prepare.stdout + prepare.stderr);
    assert.match(prepare.stdout, /WORKSPACE PREPARE OK mode=created baseSha=/);
    fs.mkdirSync(blockerDir, { recursive: true });
    fs.writeFileSync(path.join(blockerDir, 'work.json'), '{"verdict":"block","blockers":[{"item":"red gate"}]}\n');
    assert.equal(git(['status', '--porcelain'], worktree), '', 'blocker mirror is excluded while active');
    const file = excludeFile(repo, worktree);
    assert.match(fs.readFileSync(file, 'utf8'), /^\/\.pi\/agile-focus-blockers\/leaf-3\/$/m);

    const cleanupResult = spawnSync(process.execPath, [phaseRunner, 'cleanup',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-focus/leaf-3',
      'TF_MVP_TASK_ID=leaf-3', 'TF_MVP_RUN_ID=run-3', 'TF_MVP_KEEP_WORKTREE=1'],
    { cwd: repo, encoding: 'utf8' });
    const text = cleanupResult.stdout + cleanupResult.stderr;
    assert.equal(cleanupResult.status, 0, text);
    assert.ok(!text.includes('unlinked the worktree node_modules link'), 'keep mode never releases');
    assert.equal(fs.existsSync(worktree), true, 'the retained worktree still exists');
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-focus/leaf-3'], repo), git(['rev-parse', 'HEAD'], worktree), 'branch is retained');
    assert.equal(fs.existsSync(path.join(blockerDir, 'work.json')), true, 'blocker artifacts survive');
    const pointerPath = path.join(repo, '.pi', 'taskflows', 'results', 'leaf-3.retained-worktree.json');
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
    assert.deepEqual(pointer, {
      worktree, branch: 'tf-focus/leaf-3', taskId: 'leaf-3', runId: 'run-3', reason: 'focus-failed',
    });
    const excluded = fs.readFileSync(file, 'utf8');
    assert.match(excluded, /^# operator line$/m);
    assert.equal(markerLines(excluded), 0, 'keep cleanup removes its marker block before the pointer');
    assert.ok(!excluded.includes('/.taskflow-mvp/'));
    assert.equal(git(['status', '--porcelain'], sibling), '', 'sibling status is unchanged after keep cleanup');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Group 10 A1/A3/A4: two retained runs of one task keep independent blocks; keep-mode cleanup of
// one run via the real phase-runner entry leaves the other run's block, the operator lines and a
// clean status, with the retained-worktree pointer naming the cleaned run.
test('two retained runs of one task clean independently', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-two-runs-'));
  try {
    const repo = makeRepo(dir);
    const worktree = path.join(dir, 'leaf');
    const blockerDir = path.join(worktree, '.pi', 'agile-focus-blockers', 'leaf-5');
    const prepare = (runId) => prepareWorkspace({ repo, worktree, branch: 'tf-focus/leaf-5', taskId: 'leaf-5', runId, blockerDir });
    assert.equal(prepare('run-5a').mode, 'created');
    assert.equal(prepare('run-5b').mode, 'reused');
    const file = excludeFile(repo, worktree);
    assert.equal(markerLines(fs.readFileSync(file, 'utf8')), 2, 'each retained run holds its own block');

    const cleanupResult = spawnSync(process.execPath, [phaseRunner, 'cleanup',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-focus/leaf-5',
      'TF_MVP_TASK_ID=leaf-5', 'TF_MVP_RUN_ID=run-5a', 'TF_MVP_KEEP_WORKTREE=1'],
    { cwd: repo, encoding: 'utf8' });
    const text = cleanupResult.stdout + cleanupResult.stderr;
    assert.equal(cleanupResult.status, 0, text);
    assert.ok(!text.includes('unlinked the worktree node_modules link'), 'keep mode never releases');

    const excluded = fs.readFileSync(file, 'utf8');
    assert.match(excluded, /^# operator line$/m, 'operator lines survive');
    assert.match(excluded, new RegExp(`^# >>> ${PREPARE_MARKER} taskId=leaf-5 runId=run-5b$`, 'm'), 'the other run block survives');
    assert.ok(!excluded.includes('runId=run-5a'), 'the cleaned run block is removed');
    assert.equal(git(['status', '--porcelain'], worktree), '', 'the retained worktree stays clean');
    assert.equal(fs.existsSync(worktree), true, 'the retained worktree still exists');
    const pointer = JSON.parse(fs.readFileSync(path.join(repo, '.pi', 'taskflows', 'results', 'leaf-5.retained-worktree.json'), 'utf8'));
    assert.equal(pointer.taskId, 'leaf-5');
    assert.equal(pointer.runId, 'run-5a', 'the pointer names the cleaned run');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Group 10 A1 spec scenario "Legacy removal is an explicit named option": the default removes only
// the exact pair; the named option removes older same-task blocks too and logs each as evidence.
test('legacyBlocks removes older same-task blocks with evidence; the default is exact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-legacy-'));
  try {
    const repo = makeRepo(dir);
    const worktree = path.join(dir, 'leaf');
    for (const runId of ['run-6a', 'run-6b', 'run-6c']) {
      prepareWorkspace({ repo, worktree, branch: 'tf-focus/leaf-6', taskId: 'leaf-6', runId });
    }
    const file = excludeFile(repo, worktree);
    assert.equal(markerLines(fs.readFileSync(file, 'utf8')), 3, 'three retained runs hold three blocks');

    const defaultLogs = [];
    const exact = removePrepareExclusions({ repo, worktree, taskId: 'leaf-6', runId: 'run-6b', log: (message) => defaultLogs.push(message) });
    assert.equal(exact.removed, 1, 'the default removes only the exact block');
    const afterDefault = fs.readFileSync(file, 'utf8');
    assert.ok(!afterDefault.includes('runId=run-6b'), 'the exact block is gone');
    assert.ok(afterDefault.includes('runId=run-6a') && afterDefault.includes('runId=run-6c'), 'older same-task blocks survive the default');

    const legacyLogs = [];
    const legacy = removePrepareExclusions({ repo, worktree, taskId: 'leaf-6', runId: 'run-6a', legacyBlocks: true, log: (message) => legacyLogs.push(message) });
    assert.equal(legacy.removed, 2, 'the named option removes the older same-task blocks too');
    assert.ok(legacyLogs.some((line) => line.includes('taskId=leaf-6') && line.includes('runId=run-6a')), 'the exact block is logged as evidence');
    assert.ok(legacyLogs.some((line) => line.includes('taskId=leaf-6') && line.includes('runId=run-6c')), 'an older block is logged as evidence');
    const afterLegacy = fs.readFileSync(file, 'utf8');
    assert.equal(markerLines(afterLegacy), 0, 'every block of the task is gone under the named option');
    assert.match(afterLegacy, /^# operator line$/m, 'operator lines survive');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Group 11 A2/A3: a successful code-changing focus-only run keeps its worktree - the def's
// success cleanup binds TF_MVP_KEEP_WORKTREE=1 with the pending-integration reason, and the run
// id is the one phase-runner derives from TASKFLOW_DETACHED_CONTROL_RUN_ID in the spawn env.
test('success keep cleanup retains the worktree with its pending diff rescued onto the branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-success-keep-'));
  try {
    const repo = makeRepo(dir);
    const worktree = path.join(dir, 'leaf');
    const blockerDir = path.join(worktree, '.pi', 'agile-focus-blockers', 'leaf-7');
    const prepared = prepareWorkspace({ repo, worktree, branch: 'tf-focus/leaf-7', taskId: 'leaf-7', runId: 'run-7', blockerDir });
    assert.equal(prepared.mode, 'created');
    // The nested text-only focus stage leaves an uncommitted tracked-file change (no commit).
    fs.appendFileSync(path.join(worktree, 'README.md'), 'leaf work\n');
    const baseHead = git(['rev-parse', 'HEAD'], repo);

    // The def's success-cleanup env shape plus the detached control run id in the spawn env; the
    // phase-runner derivation binds it as TF_MVP_RUN_ID (no explicit run-id pair is passed).
    const cleanupResult = spawnSync(process.execPath, [phaseRunner, 'cleanup',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-focus/leaf-7',
      'TF_MVP_TASK_ID=leaf-7', 'TF_MVP_KEEP_WORKTREE=1', 'TF_MVP_KEEP_REASON=focus-success-pending-integration'],
      { cwd: repo, encoding: 'utf8', env: { ...process.env, TASKFLOW_DETACHED_CONTROL_RUN_ID: 'run-7' } });
    const text = cleanupResult.stdout + cleanupResult.stderr;
    assert.equal(cleanupResult.status, 0, text);
    assert.ok(text.includes('CLEANUP: worktree retained'), `keep mode logged the retention: ${text}`);
    assert.ok(!text.includes('unlinked the worktree node_modules link'), 'keep mode never releases');
    assert.ok(!text.includes('base dependency tree intact'), 'the release branch never ran');

    // A2: the worktree and its branch exist; cleanup's d1pa rescue committed the pending
    // change onto the branch, so it stays readable as a commit instead of dirty state.
    assert.equal(fs.existsSync(worktree), true, 'the retained worktree still exists');
    assert.ok(text.includes('CLEANUP: rescued 1 pending path(s) onto tf-focus/leaf-7'), `the rescue commit names what it preserved: ${text}`);
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-focus/leaf-7'], repo), git(['rev-parse', 'HEAD'], worktree), 'the branch is retained');
    const subject = git(['log', '--format=%s', '-1'], worktree);
    assert.match(subject, /^chore\(rescue\): preserve uncommitted leaf work \(leaf-7 run-7\)$/m, `the rescue commit is on the leaf branch: ${subject}`);
    const shown = git(['show', '--format=', 'HEAD'], worktree);
    assert.ok(shown.includes('leaf work'), 'the preserved content is readable via git show');
    assert.equal(git(['rev-parse', 'HEAD'], repo), baseHead, 'master is untouched');

    // A3: the pointer names the worktree, branch, task id, the derived real run id and the reason.
    const pointer = JSON.parse(fs.readFileSync(path.join(repo, '.pi', 'taskflows', 'results', 'leaf-7.retained-worktree.json'), 'utf8'));
    assert.deepEqual(pointer, {
      worktree, branch: 'tf-focus/leaf-7', taskId: 'leaf-7', runId: 'run-7', reason: 'focus-success-pending-integration',
    });

    // Only this run's exclusion block is removed; the operator line survives.
    const excluded = fs.readFileSync(excludeFile(repo, worktree), 'utf8');
    assert.match(excluded, /^# operator line$/m, 'operator lines survive');
    assert.equal(markerLines(excluded), 0, 'keep cleanup removes its marker block before the pointer');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A3/A4: both failure paths carry the retention env with the validated cap, and the def wires
// the eight base-flow args, the cwd split and both gate commands without adding product commands.
test('failure hooks retain the worktree and the flow wiring stays text-only', async () => {
  const sample = {
    issue: 'leaf-4', repoCwd: path.join(os.tmpdir(), 'afw-repo'),
    worktreeCwd: path.join(os.tmpdir(), 'afw-repo', '.tf-worktrees', 'leaf-4'),
    blockerDir: path.join(os.tmpdir(), 'afw-repo', '.pi', 'agile-focus-blockers', 'leaf-4'),
    gateCommand: 'npm run test:unit', planSeed: 'group 2 only', openspecSlug: 'agile-focus-worktree',
    taskText: 'Implement group 2 only', flowSource: path.join(os.tmpdir(), 'afw-repo', 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'),
    scriptCwd: repoRoot,
    mergeModel: 'zcode/glm-5.4', push: false,
  };
  const def = buildAgileFocusWorktreeDef(sample);
  const phase = (id) => def.phases.find((entry) => entry.id === id);
  const expectedWith = {
    taskText: '{args.taskText}', issueCwd: '{args.worktreeCwd}', blockerDir: '{args.blockerDir}',
    gateCommand: '{args.gateCommand}', planSeed: '{args.planSeed}', openspecSlug: '{args.openspecSlug}',
    flowSource: '{args.flowSource}', scriptCwd: '{args.scriptCwd}',
  };
  assert.deepEqual(phase('focus').with, expectedWith, 'exactly eight nested bindings');
  assert.deepEqual(Object.keys(phase('focus').with).sort(), Object.keys(baseFlow.args).sort());
  assert.equal(phase('focus').cwd, '{args.worktreeCwd}');
  assert.ok(!phase('post-merge-gate'), 'owner 2026-12-16: the post-merge-gate phase is disabled in the def');
  assert.ok(!phase('worktree-gate'), 'owner 2026-12-16: the worktree-gate phase is removed from the def');
  assert.equal(phase('br-owner').cwd, '{args.repoCwd}');
  assert.ok(phase('br-owner').run.includes(`TF_MVP_REPO={args.repoCwd}`), 'the repo-cwd phases keep the repo pointer');
  const hook = def.hooks.onFail[0];
  assert.equal(hook.type, 'command');
  assert.equal(hook.timeoutMs, 60000);
  assert.ok(hook.timeoutMs <= 60000);
  assert.ok(hook.run.includes('TF_MVP_KEEP_WORKTREE=1'), 'direct failure path retains the worktree');
  assert.ok(hook.run.includes(`TF_MVP_WORKTREE_CWD={args.worktreeCwd}`));
  // resolveArgs on the host fills schema defaults; mirror that here so the merge-agent's
  // {args.epicBranch} placeholder validates in tasks mode (round-4 F5, same pattern as contract.test).
  const validation = validateTaskflow(def, { strict: true, args: { ...sample, epicBranch: "" } });
  assert.deepEqual(validation.errors.filter((error) => !error.includes('[effects]')), [], 'no new strict-interpolation errors');
  const verified = verifyTaskflow(def, { resolveFlow: (name) => name === 'agile-focus' ? baseFlow : undefined });
  assert.deepEqual({ ok: verified.ok, issues: verified.issues }, { ok: true, issues: [] });

  const rows = [{ id: 'leaf-4', title: 'leaf-4', status: 'open', description: 'Files: a.ts\nAcceptance: wire the hook' }];
  const run = async (args) => {
    if (args[0] === 'show') return JSON.stringify(rows.filter((row) => args.slice(1, -1).includes(row.id)));
    assert.deepEqual(args, ['list', '--all', '--json']);
    return JSON.stringify([]);
  };
  const campaign = await buildCampaignDef({ repo: sample.repoCwd, testCommand: 'npm test', tasks: ['leaf-4'],
    worktreeRoot: path.join(sample.repoCwd, 'wts') }, { run });
  const leafHook = campaign.def.phases.find((entry) => entry.type === 'flow').def.hooks.onFail[0];
  assert.ok(leafHook.run.includes('TF_MVP_KEEP_WORKTREE=1'), 'campaign failure path retains the worktree');
  assert.equal(leafHook.timeoutMs, 60000);
  assert.ok(leafHook.timeoutMs <= 60000);

  const serialized = JSON.stringify(def);
  assert.ok(!/\bgit\s+(commit|push)\b|\bbr\s+(close|update|create)\b/i.test(serialized), 'no commit, push or br call inside the flow');
  for (const relative of [
    'docs/plans/taskflow-pilot/agile-focus-worktree.ts',
    'extensions/pi-agile/campaign.ts',
    'docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs',
  ]) {
    assert.ok(!fs.readFileSync(path.join(repoRoot, relative), 'utf8').includes('D:/tmp'), `${relative}: no new hardcoded temp path`);
  }
});
