// agile-focus-worktree group 3 (tasks 3.1/3.4/3.5/3.6 + the owner run-id decision): the
// focus-merge import surface, the SHA-bound post-merge gate and the br boundary bindings.
// r10-C4 split of tests/agile-focus-worktree-apply.test.mjs: the source pins, the run-id
// derivation, the post-merge-gate behaviors and the refresh command — the fast, non-locking
// half of the original file. Real-git fixtures come from tests/fixtures/agile-focus-worktree.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { git, makeFocusFixture, runPhase, writeDecisions, scripts, phaseRunner } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';
import { FOCUS_MERGE_IMPORTS, GROUP4_CLEAN_ENV, collect, exitOf, sleep, startLockHolder } from './fixtures/agile-focus-worktree/apply-helpers.mjs';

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