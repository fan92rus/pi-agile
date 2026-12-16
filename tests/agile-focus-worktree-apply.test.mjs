// agile-focus-worktree group 3 (tasks 3.1/3.4/3.5/3.6 + the owner run-id decision): the
// focus-merge import surface, locked serialization, the SHA-bound post-merge gate and the br
// boundary bindings. Real-git fixtures come from tests/fixtures/agile-focus-worktree; the
// def arg table stays pinned by tests/agile-focus-worktree-contract.test.mjs (run-only).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { git, makeFocusFixture, runPhase, writeDecisions } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';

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

test('phase-runner locks the base-repo phases and leaves br-owner outside the merge lock', () => {
  const source = fs.readFileSync(path.join(scripts, 'phase-runner.mjs'), 'utf8');
  const match = /BASE_REPO_PHASES = new Set\(\[(.*?)\]\)/s.exec(source);
  assert.ok(match, 'BASE_REPO_PHASES is a literal set');
  const phases = match[1].split(',').map((name) => name.trim().replace(/'/g, '')).filter(Boolean);
  assert.deepEqual(phases, ['preflight', 'merge-gate', 'merge', 'focus-merge', 'post-merge-gate', 'br-export', 'cleanup'],
    'the locked set is exactly the seven base-repo phases');
  assert.ok(!phases.includes('br-owner'), 'br-owner is absent: its br writes serialize on the br storage write-lock');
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

test('post-merge-gate verifies HEAD in TF_MVP_MERGE_REPO for an epic campaign, not the base repo', (t) => {
  const fx = clean(t);
  // A separate epic repository with its own commit; the handoff points at that SHA (the epic
  // branch tip after focus-merge), while the base repo HEAD stays elsewhere.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'f.txt'), 'x\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'epic']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']);
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const lock = path.join(fx.dir, 'lock');
  // A standalone probe (no inline quotes -> parseCommand-safe): exits 0 only when f.txt is present in
  // the cwd. The gate command is repo-relative (campaign.ts validates this at launch), so spawning it
  // with cwd = merge target lands it on the merged epic tree; f.txt exists solely there, so a green gate
  // proves it ran on the merged tree, not unmerged base.
  const probe = path.join(fx.dir, 'probe.mjs');
  fs.writeFileSync(probe, "import { existsSync } from 'node:fs'; process.exit(existsSync('f.txt') ? 0 : 1);\n");
  const epicPairs = [`TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_GATE_COMMAND=node ${probe}`, `TF_MVP_MERGE_REPO=${epic}`];
  // The base repo HEAD is NOT the handoff SHA, yet the gate must pass: it checks the epic repo.
  const ok = runPhase('post-merge-gate', fx, epicPairs, fx.repo);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, new RegExp(`POST-MERGE GATE OK ${epicSha}`));
  // Without the epic-repo pointer the same handoff must fail: base HEAD != handoff (tasks/direct unchanged).
  const direct = runPhase('post-merge-gate', fx, epicPairs.filter((p) => !p.startsWith('TF_MVP_MERGE_REPO=')), fx.repo);
  assert.notEqual(direct.status, 0, 'without TF_MVP_MERGE_REPO the gate checks the base repo and must refuse');
  assert.match(direct.stderr, /is not an ancestor of merge-target HEAD/);
});

// audit r10 A-F2/A-F3: a gate run that cannot acquire its merge lock within the wait budget is
// refused loudly — non-zero exit, an error naming the lock directory, and no gate artifact with
// a green status (the "skipped" artifact belongs only to the main-not-moved path). The budget is
// per call (TF_MVP_TEST_LOCK_WAIT_MS), so the refusal is exercised with a small budget instead
// of the campaign's 30-minute value; the holder keeps the lock past that budget (the mxpar9ze
// leaf .5 failure shape).
test('a post-merge gate that cannot acquire its merge lock is refused loudly, never silently green', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const artifact = path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json');
  // A live holder owns the lock well past the gate's wait budget.
  const holder = startLockHolder(lock, 10000);
  await sleep(300);
  try {
    const gate = spawn(process.execPath, [phaseRunner, 'post-merge-gate',
      `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`,
      `TF_MVP_MERGE_LOCK=${lock}`, 'TF_MVP_GATE_COMMAND=node -e "process.exit(0)"', 'TF_MVP_TEST_LOCK_WAIT_MS=1500'],
      { cwd: fx.repo, windowsHide: true });
    const out = collect(gate);
    const code = await exitOf(gate);
    assert.notEqual(code, 0, 'a gate that cannot acquire its merge lock must fail the phase');
    assert.match(out(), /timed out waiting for merge lock/);
    assert.ok(out().includes(lock), 'the refusal names the lock directory');
    assert.equal(fs.existsSync(artifact), false, 'a lock-acquisition failure writes no gate artifact at all');
    // Stronger form of the spec clause: no artifact anywhere carries a green status.
    if (fs.existsSync(artifact)) assert.notEqual(JSON.parse(fs.readFileSync(artifact, 'utf8')).status, 'ok');
  } finally {
    holder.kill();
  }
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

// baseline-diff-merge-gate: the post-merge gate diffs its failing test names against the repo-root
// .taskflow/gate-baseline.json and fails only on names absent from it; a missing baseline keeps the
// strict any-failure behavior pinned above. The probe scripts below emit TAP 'not ok' lines verbatim.
test('post-merge-gate passes failing names listed in the repo baseline and records them as evidence', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const probe = path.join(fx.dir, 'tap-red.mjs');
  fs.writeFileSync(probe, "console.log('not ok 1 - tests/known-a.test.mjs');\nconsole.log('not ok 2 - tests/known-b.test.mjs');\nprocess.exit(1);\n");
  const baseline = path.join(fx.repo, '.taskflow', 'gate-baseline.json');
  fs.mkdirSync(path.dirname(baseline), { recursive: true });
  fs.writeFileSync(baseline, `${JSON.stringify({ failingTests: ['tests/known-a.test.mjs', 'tests/known-b.test.mjs'] }, null, 2)}\n`);
  const out = runPhase('post-merge-gate', fx, [`TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_GATE_COMMAND=node ${probe}`], fx.repo);
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.match(out.stdout, new RegExp(`POST-MERGE GATE OK`));
  const artifact = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json'), 'utf8'));
  assert.equal(artifact.status, 'ok');
  assert.deepEqual([...artifact.knownFailures].sort(), ['tests/known-a.test.mjs', 'tests/known-b.test.mjs'],
    'the baseline-matched failures are recorded in the success artifact');
});

test('post-merge-gate fails only on names absent from the baseline and never vacuously passes a silent crash', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // One failure is baseline-listed, one is new: only the NEW name may be reported.
  const probe = path.join(fx.dir, 'tap-new.mjs');
  fs.writeFileSync(probe, "console.log('not ok 1 - tests/known-a.test.mjs');\nconsole.log('not ok 2 - tests/brand-new.test.mjs');\nprocess.exit(1);\n");
  const baseline = path.join(fx.repo, '.taskflow', 'gate-baseline.json');
  fs.mkdirSync(path.dirname(baseline), { recursive: true });
  fs.writeFileSync(baseline, `${JSON.stringify({ failingTests: ['tests/known-a.test.mjs'] }, null, 2)}\n`);
  const red = runPhase('post-merge-gate', fx, [`TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_GATE_COMMAND=node ${probe}`], fx.repo);
  assert.notEqual(red.status, 0, 'a failure name absent from the baseline fails the phase');
  const text = `${red.stderr}\n${red.stdout}`;
  assert.match(text, /tests\/brand-new\.test\.mjs/, 'the new failure is named');
  assert.doesNotMatch(text, /tests\/known-a\.test\.mjs/, 'the baseline-listed name is not reported as a failure');
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.log')), 'the gate log is retained');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json')), false, 'no success artifact on a new failure');
  // Crash semantics preserved: a nonzero exit with ZERO parseable 'not ok' names must still fail
  // even when a baseline exists (a pre-TAP crash must not pass vacuously).
  const silent = path.join(fx.dir, 'silent.mjs');
  fs.writeFileSync(silent, 'process.exit(3);\n');
  const crash = runPhase('post-merge-gate', fx, [`TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_GATE_COMMAND=node ${silent}`], fx.repo);
  assert.notEqual(crash.status, 0, 'a silent crash fails the phase even with a baseline present');
  assert.match(`${crash.stderr}\n${crash.stdout}`, /gate command failed \(3\)/);
});

// baseline-diff-merge-gate: the documented refresh command regenerates the baseline from one
// gate-command run at repo root and refuses to overwrite it on a silent crash.
test('the documented refresh command regenerates .taskflow/gate-baseline.json and refuses a silent crash', (t) => {
  const fx = clean(t);
  const probe = path.join(fx.dir, 'tap-red.mjs');
  fs.writeFileSync(probe, "console.log('not ok 2 - b.test.mjs');\nconsole.log('not ok 1 - a.test.mjs');\nprocess.exit(1);\n");
  const refresh = (cmd) => spawnSync(process.execPath, [path.join(scripts, 'post-merge-gate.mjs'), '--refresh-baseline'], {
    cwd: fx.repo, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, TF_MVP_REPO: fx.repo, TF_MVP_GATE_COMMAND: cmd },
  });
  const baseline = path.join(fx.repo, '.taskflow', 'gate-baseline.json');
  const done = refresh(`node ${probe}`);
  assert.equal(done.status, 0, done.stderr || done.stdout);
  assert.match(done.stdout, /GATE BASELINE REFRESHED/);
  assert.deepEqual(JSON.parse(fs.readFileSync(baseline, 'utf8')).failingTests, ['a.test.mjs', 'b.test.mjs'],
    'the failing names are recorded sorted');
  // Crash refusal: a silent red run must not overwrite the baseline with an empty set.
  const silent = path.join(fx.dir, 'silent.mjs');
  fs.writeFileSync(silent, 'process.exit(3);\n');
  const refused = refresh(`node ${silent}`);
  assert.notEqual(refused.status, 0, 'a crash with zero parseable names refuses the refresh');
  assert.match(`${refused.stderr}\n${refused.stdout}`, /refresh refused/);
  assert.deepEqual(JSON.parse(fs.readFileSync(baseline, 'utf8')).failingTests, ['a.test.mjs', 'b.test.mjs'],
    'the baseline is left unchanged after a refused refresh');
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

test('br-owner validates the merge commit against the epic worktree in epic mode, not base HEAD', (t) => {
  const fx = clean(t);
  // An epic repo with a real two-parent merge commit at HEAD; base HEAD stays elsewhere.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(epic, ['checkout', '-qb', 'side']);
  fs.writeFileSync(path.join(epic, 'b.txt'), 'b\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'b']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const brEnv = [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`];
  // The merge commit lives only in the epic repo; validating against it (not base) closes cleanly.
  const ok = runPhase('br-owner', fx, brEnv);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, /BR CLOSE OK/);
  // Without the epic pointer the same handoff is validated against base HEAD and must refuse.
  const direct = runPhase('br-owner', fx, brEnv.filter((p) => !p.startsWith('TF_MVP_MERGE_REPO=')));
  assert.notEqual(direct.status, 0, 'without TF_MVP_MERGE_REPO br-owner checks base and must refuse');
  assert.match(direct.stderr, /not a valid merged commit/);
});

test('br-owner refuses to close a merge that carries no implementation work, keeping the handoff', (t) => {
  const fx = clean(t);
  // An epic merge whose side branch adds only spec/tracking artifacts: no code, no tests.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  git(epic, ['checkout', '-qb', 'side']);
  fs.mkdirSync(path.join(epic, 'openspec', 'changes', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(epic, 'openspec', 'changes', 'demo', 'spec.md'), 'spec\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'specs only']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`]);
  assert.notEqual(result.status, 0, 'a spec-only merge must not close the issue');
  assert.match(result.stderr, /no implementation work/);
  assert.equal(fs.existsSync(path.join(metaDir, 'merge-commit.txt')), true, 'the handoff is retained for the operator');
  assert.equal(fs.existsSync(path.join(metaDir, 'br-owner.json')), false, 'no close happened');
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

// === Group 4 (task 4.2): cleanup exports the evidence artifacts before release. A conflicted
// success keeps every named artifact byte-exact after the worktree is released; keep mode keeps the
// pointer AND the evidence under the real derived run id; absent artifacts are skipped, never fatal.
// The ambient detached run id is stripped so every artifact is keyed by an explicit/derived id.

const GROUP4_CLEAN_ENV = (() => {
  const env = { ...process.env };
  delete env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  delete env.TF_MVP_RUN_ID;
  delete env.TF_MVP_PUSH;
  return env;
})();

test('a conflicted success keeps the result and every named evidence artifact after cleanup', (t) => {
  const fx = textConflict(t);
  const runId = 'run-42';
  const meta = path.join(fx.worktree, '.taskflow-mvp');
  // The unresolved-conflict and legacy-merge artifacts only exist on their own paths; seed them
  // so the success export has all three named artifacts to carry out.
  fs.writeFileSync(path.join(meta, 'merge-conflict.json'), `${JSON.stringify({ conflicts: ['notes.txt'] }, null, 2)}\n`);
  fs.writeFileSync(path.join(meta, 'merge-resolution.json'), `${JSON.stringify({ resolution: 'keep both additions in order' }, null, 2)}\n`);
  fs.writeFileSync(path.join(meta, `result.${runId}.json`), `${JSON.stringify({ status: 'merged', merged: true, brClosed: true, commit: fx.leafTip() }, null, 2)}\n`);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // Capture the sources AFTER the merge (the merge never rewrites the decision artifact) and
  // BEFORE the release, so the byte-equality check has its reference.
  const sources = new Map([
    ['focus-merge-decisions.json', fs.readFileSync(path.join(meta, 'focus-merge-decisions.json'))],
    ['merge-conflict.json', fs.readFileSync(path.join(meta, 'merge-conflict.json'))],
    ['merge-resolution.json', fs.readFileSync(path.join(meta, 'merge-resolution.json'))],
  ]);
  const resultSource = fs.readFileSync(path.join(meta, `result.${runId}.json`));
  const cleaned = runPhase('cleanup', fx, [`TF_MVP_BRANCH=${fx.branch}`, `TF_MVP_RUN_ID=${runId}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  assert.equal(fs.existsSync(fx.worktree), false, 'success cleanup releases the worktree');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  for (const [name, bytes] of sources) {
    const destination = path.join(resultsDir, `${fx.taskId}.${runId}.${name}`);
    assert.ok(fs.existsSync(destination), `${name} survives the release`);
    assert.deepEqual(fs.readFileSync(destination), bytes, `${name} is byte-identical to its worktree source`);
  }
  for (const name of [`${fx.taskId}.json`, `${fx.taskId}.${runId}.json`]) {
    assert.deepEqual(fs.readFileSync(path.join(resultsDir, name)), resultSource, `${name} is byte-identical to result.<runId>.json`);
  }
});

test('keep-mode cleanup keeps the pointer and the evidence with the derived run id', (t) => {
  const fx = textConflict(t);
  const meta = path.join(fx.worktree, '.taskflow-mvp');
  fs.writeFileSync(path.join(meta, 'merge-conflict.json'), '{}\n');
  fs.writeFileSync(path.join(meta, 'merge-resolution.json'), '{}\n');
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // No explicit TF_MVP_RUN_ID: the phase-runner derivation binds the detached control run id.
  const cleaned = runPhase('cleanup', fx, ['TF_MVP_KEEP_WORKTREE=1', `TF_MVP_BRANCH=${fx.branch}`], fx.repo,
    { ...GROUP4_CLEAN_ENV, TASKFLOW_DETACHED_CONTROL_RUN_ID: 'probe-run-keep' });
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  assert.equal(fs.existsSync(fx.worktree), true, 'keep mode retains the worktree');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  const pointer = JSON.parse(fs.readFileSync(path.join(resultsDir, `${fx.taskId}.retained-worktree.json`), 'utf8'));
  assert.equal(pointer.runId, 'probe-run-keep', 'the pointer names the real derived run id');
  for (const name of ['focus-merge-decisions.json', 'merge-conflict.json', 'merge-resolution.json']) {
    assert.ok(fs.existsSync(path.join(resultsDir, `${fx.taskId}.probe-run-keep.${name}`)), `${name} is exported before retention`);
  }
});

test('absent evidence artifacts are skipped with a log line and never fatal', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const cleaned = runPhase('cleanup', fx, [`TF_MVP_BRANCH=${fx.branch}`, 'TF_MVP_RUN_ID=run-clean'], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  const text = `${cleaned.stdout}\n${cleaned.stderr}`;
  assert.match(text, /evidence artifact absent; skipping copy/, 'absent artifacts log a named skip');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  assert.ok(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.focus-merge-decisions.json`)), 'the present artifact is still exported');
  assert.equal(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.merge-conflict.json`)), false, 'merge-conflict.json is written only on the unresolved-conflict path');
  assert.equal(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.merge-resolution.json`)), false, 'merge-resolution.json is written only by the legacy merge');
});
test('report verifies the merge commit against the epic worktree in epic mode, not base HEAD', (t) => {
  const fx = clean(t);
  // An epic repo with a real two-parent merge; base HEAD stays elsewhere. br-owner.json is the
  // evidence report reads for the close half of mergeVerified.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  git(epic, ['checkout', '-qb', 'side']);
  fs.writeFileSync(path.join(epic, 'b.txt'), 'b\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'b']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  fs.writeFileSync(path.join(metaDir, 'br-owner.json'), JSON.stringify({ closed: true, commit: epicSha }));
  const ok = runPhase('report', fx, [`TF_MVP_MERGE_REPO=${epic}`]);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  const result = JSON.parse(fs.readFileSync(path.join(metaDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'merged', `epic-mode report must see the merge on the target: ${JSON.stringify(result.needsAttention)}`);
  // Without the epic pointer the same handoff fails validation against base HEAD.
  const direct = runPhase('report', fx, []);
  assert.equal(direct.status, 0, direct.stderr || direct.stdout);
  const failed = JSON.parse(fs.readFileSync(path.join(metaDir, 'result.json'), 'utf8'));
  assert.notEqual(failed.status, 'merged', 'without TF_MVP_MERGE_REPO the base-HEAD check must not pass');
});

test('epic-land refuses a red leaf gate evidence of the same run and lands on green', (t) => {
  const fx = clean(t);
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || path.join(fx.dir, 'tmp'), 'epic-land-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'l@l.com']);
    git(repo, ['config', 'user.name', 'L']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    git(repo, ['checkout', '-qb', 'tf-epic/demo']);
    fs.writeFileSync(path.join(repo, 'e.txt'), 'e\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'epic work']);
    git(repo, ['checkout', '-']);
    const baseSha = git(repo, ['rev-parse', 'HEAD']);
    const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const lock = path.join(dir, 'merge.lock');
    const env = { ...process.env, TF_MVP_MERGE_LOCK: lock, TF_MVP_RUN_ID: 'runX', TF_MVP_TASK_ID: 'camp' };
    const evidence = (status) => fs.writeFileSync(path.join(resultsDir, `leaf.1.runX.post-merge-gate.json`), JSON.stringify({ status }));
    // Red evidence of THIS run refuses the landing by name and leaves master untouched.
    evidence('failed');
    let out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], { encoding: 'utf8', env, windowsHide: true });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr + out.stdout, /refusing to land red leaf evidence.*leaf\.1\.runX/);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), baseSha, 'master did not move');
    // Green evidence lands the epic branch.
    evidence('ok');
    out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    assert.match(out.stdout, /EPIC LAND OK/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// audit r10 A-F3 (work-review blocker fix): epic-land is a campaign-launched phase that acquires
// the master merge lock, so its wait budget is the campaign-bound per-call value. A budget below
// the hold refuses loudly (non-zero, lock named, master unmoved) instead of waiting on the
// 5-minute shared default and landing behind the holder. Minimal repo (no leaf fixture): the
// timeout path never touches the tree beyond the pre-hold master SHA check.
test('epic-land refuses a master-lock hold longer than its wait budget, loudly and unmoved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-land-budget-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'l@l.com']);
    git(repo, ['config', 'user.name', 'L']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    git(repo, ['checkout', '-qb', 'tf-epic/demo']);
    fs.writeFileSync(path.join(repo, 'e.txt'), 'e\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'epic work']);
    git(repo, ['checkout', '-']);
    const baseSha = git(repo, ['rev-parse', 'HEAD']);
    const lock = path.join(dir, 'merge.lock');
    // A live holder owns the lock well past the landing's wait budget.
    const holder = startLockHolder(lock, 6000);
    await sleep(300);
    try {
      const out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], {
        encoding: 'utf8', windowsHide: true,
        env: { ...process.env, TF_MVP_MERGE_LOCK: lock, TF_MVP_TEST_LOCK_WAIT_MS: '1500', TF_MVP_RUN_ID: 'runB', TF_MVP_TASK_ID: 'camp' },
      });
      assert.notEqual(out.status, 0, 'a budget below the hold must fail the landing');
      const text = `${out.stderr}\n${out.stdout}`;
      assert.match(text, /timed out waiting for merge lock/);
      assert.ok(text.includes(lock), 'the refusal names the lock directory');
      assert.equal(git(repo, ['rev-parse', 'HEAD']), baseSha, 'master did not move');
    } finally {
      holder.kill();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

test('R3: TF_MVP_ALLOW_NO_WORK=1 skips the substance guard and closes a spec-only merge', (t) => {
  const fx = clean(t);
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  git(epic, ['checkout', '-qb', 'side']);
  fs.mkdirSync(path.join(epic, 'openspec', 'changes', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(epic, 'openspec', 'changes', 'demo', 'spec.md'), 'spec\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'specs only']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`, 'TF_MVP_ALLOW_NO_WORK=1']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout + result.stderr, /substance guard skipped/);
  // r7 NIT: the counterfactual lives in the SAME test — without the flag the identical merge
  // must still be refused, so an inverted guard condition cannot stay green.
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const withoutFlag = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`]);
  assert.notEqual(withoutFlag.status, 0, 'without the flag the substance guard still refuses');
  assert.match(withoutFlag.stderr, /no implementation work/);
});

test('B2: focus-merge refuses a blocked merge-agent verdict before any mutation', (t) => {
  const fx = clean(t);
  writeDecisions(fx, { verdict: 'blocked', decisions: [{ file: 'app.mjs', evidence: 'conflict unresolved' }], conflicts: ['app.mjs'], gates: 'red', pushed: false });
  const out = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.notEqual(out.status, 0);
  assert.match(`${out.stderr}\n${out.stdout}`, /verdict=blocked.*merge refused|merge refused/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no handoff on a refused merge');
});
