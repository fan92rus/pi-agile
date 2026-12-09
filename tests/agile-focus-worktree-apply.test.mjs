// agile-focus-worktree group 3 (tasks 3.1/3.4/3.5/3.6 + the owner run-id decision): the
// focus-merge import surface, locked serialization, the SHA-bound post-merge gate and the br
// boundary bindings. Real-git fixtures come from tests/fixtures/agile-focus-worktree; the
// def arg table stays pinned by tests/agile-focus-worktree-contract.test.mjs (run-only).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { git, makeFocusFixture, runPhase, writeDecisions } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict } from './fixtures/agile-focus-worktree/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const phaseRunner = path.join(scripts, 'phase-runner.mjs');
const mergeLockModule = path.join(scripts, 'merge-lock.mjs');
// focus-merge needs every helper export except runWithHookIsolation: commitInternal wraps it,
// so importing the unused name would be dead code. The surface below is pinned exactly.
const FOCUS_MERGE_IMPORTS = [
  'assertDependencyTreeIntactAfter', 'commitInternal', 'fingerprintDependencyTree',
  'restoreBeadsArtifacts', 'restoreOperatorWip', 'stashOperatorWip',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A live process that owns the merge lock for holdMs; concurrent phases must block on it. */
function startLockHolder(lockPath, holdMs) {
  return spawn(process.execPath, ['--input-type=module', '-e',
    `import { withLock } from ${JSON.stringify(pathToFileURL(mergeLockModule).href)}; await withLock(${JSON.stringify(lockPath)}, () => new Promise((resolve) => setTimeout(resolve, ${holdMs})));`],
    { windowsHide: true });
}

function collect(child) {
  let output = '';
  child.stdout?.on('data', (chunk) => { output += chunk; });
  child.stderr?.on('data', (chunk) => { output += chunk; });
  return () => output;
}

function exitOf(child) {
  return new Promise((resolve) => child.on('exit', (code) => resolve(code)));
}

test('focus-merge imports exactly the merge.mjs named exports and nothing else', () => {
  const source = fs.readFileSync(path.join(scripts, 'focus-merge.mjs'), 'utf8');
  const mergeImport = /import\s*\{([^}]*)\}\s*from\s*'\.\/merge\.mjs'/s.exec(source);
  assert.ok(mergeImport, 'focus-merge imports the merge.mjs helper exports');
  const names = mergeImport[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
  assert.deepEqual(names, [...FOCUS_MERGE_IMPORTS].sort(), 'the import surface is exactly the needed named exports');
  const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
  for (const specifier of specifiers) {
    assert.ok(specifier.startsWith('node:') || specifier === './merge.mjs', `unexpected import: ${specifier}`);
  }
  assert.doesNotMatch(source, /TF_MVP_FILES_HINT/, 'no legacy files-hint policy');
  assert.doesNotMatch(source, /resolveUnionConflicts/, 'no union-conflict policy');
});

test('phase-runner locks focus-merge and post-merge-gate with the existing locked phases', () => {
  const source = fs.readFileSync(path.join(scripts, 'phase-runner.mjs'), 'utf8');
  const match = /BASE_REPO_PHASES = new Set\(\[(.*?)\]\)/s.exec(source);
  assert.ok(match, 'BASE_REPO_PHASES is a literal set');
  const phases = match[1].split(',').map((name) => name.trim().replace(/'/g, '')).filter(Boolean);
  for (const phase of ['preflight', 'merge-gate', 'merge', 'focus-merge', 'post-merge-gate', 'br-owner', 'br-export', 'cleanup']) {
    assert.ok(phases.includes(phase), `BASE_REPO_PHASES contains ${phase}`);
  }
});

test('phase-runner derives TF_MVP_RUN_ID from the detached control run id; explicit wins; fallback intact', (t) => {
  const pointerOf = (fx, pairs, env) => {
    const result = runPhase('cleanup', fx, [...pairs, 'TF_MVP_KEEP_WORKTREE=1', `TF_MVP_BRANCH=${fx.branch}`], fx.repo, env);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const pointer = JSON.parse(fs.readFileSync(path.join(fx.repo, '.pi', 'taskflows', 'results', `${fx.taskId}.retained-worktree.json`), 'utf8'));
    return pointer.runId;
  };
  const baseEnv = { ...process.env };
  delete baseEnv.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  delete baseEnv.TF_MVP_RUN_ID;

  // Detached session, no explicit value: the derivation binds the control run id.
  const detached = makeFocusFixture(t);
  assert.equal(pointerOf(detached, [], { ...baseEnv, TASKFLOW_DETACHED_CONTROL_RUN_ID: 'probe-run-1' }), 'probe-run-1');

  // An explicit TF_MVP_RUN_ID always wins (a def binding or caller pair beats the derivation).
  const explicit = makeFocusFixture(t);
  assert.equal(pointerOf(explicit, ['TF_MVP_RUN_ID=explicit-run'], { ...baseEnv, TASKFLOW_DETACHED_CONTROL_RUN_ID: 'probe-run-1' }), 'explicit-run');

  // Neither present: the scripts' legacy fallback stays intact.
  const plain = makeFocusFixture(t);
  assert.equal(pointerOf(plain, [], baseEnv), 'legacy');
});

test('two concurrent focus-merge runs never overlap under one merge lock', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const holder = startLockHolder(lock, 4000);
  await sleep(300); // the holder owns the lock now
  const child = spawn(process.execPath, [phaseRunner, 'focus-merge',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`, `TF_MVP_MERGE_LOCK=${lock}`],
    { cwd: fx.repo, windowsHide: true });
  const output = collect(child);
  const exited = exitOf(child);
  await sleep(1200);
  assert.equal(child.exitCode, null, 'the second run must block on the lock while the holder owns it');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no mutation while the lock is held elsewhere');
  const code = await exited;
  assert.equal(code, 0, output());
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), 'the blocked run completes after the lock is released');
});

test('post-merge-gate refuses the worktree cwd and verifies the handoff SHA at repoCwd', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const sha = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  const gatePairs = [`TF_MVP_MERGE_LOCK=${lock}`, 'TF_MVP_GATE_COMMAND=node -e "process.exit(0)"'];
  // The worktree is still on the leaf branch: the gate must refuse to run there.
  const inWorktree = runPhase('post-merge-gate', fx, gatePairs, fx.worktree);
  assert.notEqual(inWorktree.status, 0, 'the gate must refuse to run in the worktree');
  assert.match(inWorktree.stderr, /must run on the base repo, not the worktree/);
  // At repoCwd the gate verifies HEAD == handoff SHA and runs the command verbatim.
  const green = runPhase('post-merge-gate', fx, gatePairs, fx.repo);
  assert.equal(green.status, 0, green.stderr || green.stdout);
  assert.match(green.stdout, new RegExp(`POST-MERGE GATE OK ${sha}`));
  const artifact = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json'), 'utf8'));
  assert.equal(artifact.status, 'ok');
  assert.equal(artifact.sha, sha, 'the verified SHA is pinned in the leaf-result artifact');
});

test('a red gate fails the phase before any br close and keeps the log', (t) => {
  const fx = redGate(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const red = runPhase('post-merge-gate', fx, [`TF_MVP_MERGE_LOCK=${lock}`, 'TF_MVP_GATE_COMMAND=node -e "process.exit(3)"'], fx.repo);
  assert.notEqual(red.status, 0);
  assert.match(red.stderr, /gate command failed \(3\)/);
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.log')), 'the gate log is retained');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json')), false, 'no success artifact on a red gate');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json')), false, 'br close was never reached');
});

test('another leaf cannot merge while the post-merge gate holds the lock', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // A second leaf worktree on the same repo, prepared at the CURRENT master.
  const second = path.join(fx.dir, 'leaf-2');
  git(fx.repo, ['worktree', 'add', '-q', '-b', 'tf-focus/leaf-2', second, 'HEAD']);
  fs.mkdirSync(path.join(second, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(second, '.taskflow-mvp', 'base-sha.txt'), `${fx.masterSha()}\n`);
  fs.writeFileSync(path.join(second, 'app.mjs'), 'export const value = 3;\n');
  git(second, ['add', '--', 'app.mjs']);
  git(second, ['commit', '-qm', 'second leaf']);
  writeDecisions({ worktree: second }, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  // The gate runs with a slow command so the lock is still held when the contender starts.
  const gate = spawn(process.execPath, [phaseRunner, 'post-merge-gate',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`, `TF_MVP_MERGE_LOCK=${lock}`,
    'TF_MVP_GATE_COMMAND=node -e "setTimeout(() => {}, 2500)"'], { cwd: fx.repo, windowsHide: true });
  const gateOut = collect(gate);
  const gateExited = exitOf(gate);
  await sleep(600);
  assert.equal(gate.exitCode, null, 'the gate must still be running under the lock');
  const contender = spawn(process.execPath, [phaseRunner, 'focus-merge',
    'TF_MVP_TASK_ID=leaf-2', `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${second}`, `TF_MVP_MERGE_LOCK=${lock}`],
    { cwd: fx.repo, windowsHide: true });
  const contenderOut = collect(contender);
  const contenderExited = exitOf(contender);
  await sleep(900);
  assert.equal(contender.exitCode, null, 'the second leaf must block on the same lock during the gate');
  assert.equal(fs.existsSync(path.join(second, '.taskflow-mvp', 'merge-commit.txt')), false, 'no master mutation during the gate');
  assert.equal(gate.exitCode, null, 'the gate still holds the lock');
  assert.equal(await gateExited, 0, gateOut());
  assert.equal(await contenderExited, 0, contenderOut());
  assert.ok(fs.existsSync(path.join(second, '.taskflow-mvp', 'merge-commit.txt')), 'the blocked leaf merges after the gate releases');
});

test('br-owner refuses close without a handoff and prefers the env commit over the file', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const brEnv = [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`];
  // (a) No handoff at all: refuse before any br call.
  const noHandoff = runPhase('br-owner', fx, brEnv);
  assert.notEqual(noHandoff.status, 0);
  assert.match(noHandoff.stderr, /refusing to close/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json')), false);
  // Merge for real, then the handoff exists.
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const sha = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  // (b) Env commit preferred over the file with the same hash: closes cleanly.
  const sameHash = runPhase('br-owner', fx, [...brEnv, `TF_MVP_COMMIT=${sha}`]);
  assert.equal(sameHash.status, 0, sameHash.stderr || sameHash.stdout);
  assert.match(sameHash.stdout, /BR CLOSE OK/);
  const owner = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json'), 'utf8'));
  assert.deepEqual(owner, { closed: true, id: fx.taskId, commit: sha });
  // (c) The env commit wins over a DIFFERENT (invalid) file handoff: proves the priority itself.
  fs.writeFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), `${'0'.repeat(40)}\n`);
  const envWins = runPhase('br-owner', fx, [...brEnv, `TF_MVP_COMMIT=${sha}`]);
  assert.equal(envWins.status, 0, envWins.stderr || envWins.stdout);
});

test('a rebase or fast-forward handoff is refused before close and the handoff is retained', (t) => {
  const fx = makeFocusFixture(t);
  // A single-parent commit standing in for a rebase/fast-forward merge.
  fx.commitInRepo('fast.txt', 'ff\n', 'fast-forward shaped commit');
  const singleParent = fx.masterSha();
  fs.mkdirSync(path.join(fx.worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), `${singleParent}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not a valid merged commit; refusing to close issue/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), true, 'the handoff is retained for the operator');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json')), false, 'no close happened');
});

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

test('runBr stays inside the br scripts and the new path spawns no br', () => {
  for (const name of ['focus-merge.mjs', 'post-merge-gate.mjs']) {
    const source = fs.readFileSync(path.join(scripts, name), 'utf8');
    assert.doesNotMatch(source, /spawn(Sync)?\(\s*['"]br['"]/, `${name}: no raw br spawn`);
    assert.doesNotMatch(source, /runBr/, `${name}: no boundary call`);
    assert.doesNotMatch(source, /TF_MVP_BR_BIN/, `${name}: the br binary stays at the boundary`);
  }
  for (const name of ['br-owner.mjs', 'br-export.mjs']) {
    const source = fs.readFileSync(path.join(scripts, name), 'utf8');
    assert.match(source, /lib\/br-boundary\.mjs/, `${name}: br writes go through the boundary`);
  }
});