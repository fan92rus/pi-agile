// worktree-gate-before-merge (spec: isolated-focus-runs, "Pre-merge worktree gate runs the full
// gate command"): the deterministic pre-merge gate of the isolated worktree run. It executes the
// launch-bound full gate command INSIDE the leaf worktree — after focus, before the merge decision
// — under an explicit timeout, with the full output in a worktree log and status/exit/counts in a
// run artifact the reporting phase can read. The post-merge gate stays the authoritative
// post-merge check (tests/agile-focus-worktree-contract.test.mjs pins its SHA-bound contract).
//
// Increment 1 pins the script contract; increment 2 pins the def wiring that makes a red gate
// terminal before focus-merge.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAgileFocusWorktreeDef } from '../docs/plans/taskflow-pilot/agile-focus-worktree.ts';

const repoRoot = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const slash = (value) => value.replaceAll('\\', '/');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const phaseRunner = path.join(scripts, 'phase-runner.mjs');
const gateScript = path.join(scripts, 'worktree-gate.mjs');

/** A bare leaf worktree with the run-artifact directory workspace-prepare would have created. */
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agile-focus-worktree-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const worktree = path.join(dir, 'worktree');
  const repo = path.join(dir, 'repo');
  mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  mkdirSync(repo, { recursive: true });
  return { dir, repo, worktree };
}

const artifactPath = (fx) => path.join(fx.worktree, '.taskflow-mvp', 'worktree-gate.json');
const logPath = (fx) => path.join(fx.worktree, '.taskflow-mvp', 'worktree-gate.log');
const readArtifact = (fx) => JSON.parse(readFileSync(artifactPath(fx), 'utf8'));

/**
 * Run the gate through the real phase-runner entry with the def's leaf bindings, so the test
 * covers the `<phase>.mjs` resolution the saved def relies on — not just the script in isolation.
 */
function runGate(fx, gateCommand, { cwd = fx.worktree, withCommand = true, extra = [] } = {}) {
  return spawnSync(process.execPath, [phaseRunner, 'worktree-gate',
    'TF_MVP_TASK_ID=leaf-1',
    `TF_MVP_REPO=${slash(fx.repo)}`,
    `TF_MVP_WORKTREE_CWD=${slash(fx.worktree)}`,
    ...(withCommand ? [`TF_MVP_GATE_COMMAND=${gateCommand}`] : []),
    ...extra,
  ], { cwd: slash(cwd), encoding: 'utf8', windowsHide: true });
}

// lib/test-command.mjs treats both quote characters as token delimiters, so a nested `node -e`
// payload must carry single-quoted JS literals inside the double-quoted argument — the quoting the
// existing gate fixtures already use (tests/agile-focus-worktree-contract.test.mjs countCommand).
const jsString = (text) => `'${String(text)
  .replaceAll('\\', '\\\\')
  .replaceAll("'", "\\'")
  .replaceAll('\r', '\\r')
  .replaceAll('\n', '\\n')}'`;
/** Emit `text` (and optionally fail with `exitCode`) from a spawned node, TAP-style. */
const emit = (text, exitCode) => `node -e "process.stdout.write(${jsString(text)});${exitCode === undefined ? '' : ` process.exit(${exitCode});`}"`;

// The shape `node --test` prints non-interactively and the shape post-merge-gate.mjs already
// parses: `# tests N` / `# pass N` / `# fail N` summary lines plus `not ok <n> - <name>` records.
const tap = (tests, pass, fail, names = []) => [
  `TAP results for ${slash(path.join('suite', 'unit.test.mjs'))}`,
  ...names.map((name, index) => `not ok ${index + 1} - ${name}`),
  `# tests ${tests}`,
  '# suites 0',
  `# pass ${pass}`,
  `# fail ${fail}`,
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
].join('\n');

test('a green worktree gate records a pass artifact with parsed counts and the full log', (t) => {
  const fx = fixture(t);
  const result = runGate(fx, emit(tap(3, 3, 0)));
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /WORKTREE GATE OK/);
  const artifact = readArtifact(fx);
  assert.equal(artifact.status, 'ok');
  assert.equal(artifact.exitCode, 0);
  assert.equal(artifact.tests, 3);
  assert.equal(artifact.pass, 3);
  assert.equal(artifact.fail, 0);
  assert.deepEqual(artifact.failingTests, []);
  assert.equal(slash(artifact.cwd), slash(fx.worktree), 'the gate ran in the leaf worktree');
  assert.equal(slash(artifact.logPath), slash(logPath(fx)), 'the artifact names the log it wrote');
  const log = readFileSync(logPath(fx), 'utf8');
  assert.ok(log.includes('# tests 3'), 'the log holds the full command output');
  assert.ok(log.includes('# pass 3'));
});

test('a red worktree gate fails the phase, keeps the log and records the failure counts', (t) => {
  const fx = fixture(t);
  const result = runGate(fx, emit(tap(3, 2, 1, ['a failing thing']), 3));
  assert.notEqual(result.status, 0, 'a red gate fails the phase');
  assert.match(result.stderr, /WORKTREE GATE FAIL/);
  assert.match(result.stderr, /\(3\)/, 'the failure names the gate exit code');
  assert.match(result.stderr, /a failing thing/, 'the failure names the failing test');
  assert.ok(result.stderr.includes(slash(logPath(fx))), 'the failure points at the retained log');
  const artifact = readArtifact(fx);
  assert.equal(artifact.status, 'failed');
  assert.equal(artifact.exitCode, 3);
  assert.equal(artifact.tests, 3);
  assert.equal(artifact.pass, 2);
  assert.equal(artifact.fail, 1);
  assert.deepEqual(artifact.failingTests, ['a failing thing']);
  const log = readFileSync(logPath(fx), 'utf8');
  assert.ok(log.includes('not ok 1 - a failing thing'), 'the log retains the red gate output for diagnosis');
  assert.ok(log.includes('# fail 1'));
});

test('a missing gate command binding fails the phase instead of passing silently', (t) => {
  const fx = fixture(t);
  const absent = runGate(fx, '', { withCommand: false });
  assert.notEqual(absent.status, 0, 'no binding is a phase failure');
  assert.match(absent.stderr, /TF_MVP_GATE_COMMAND/, 'the failure names the missing binding');
  const blank = runGate(fx, '   ');
  assert.notEqual(blank.status, 0, 'a blank command is a phase failure');
  assert.match(blank.stderr, /TF_MVP_GATE_COMMAND/);
  assert.equal(existsSync(artifactPath(fx)), false, 'a precondition failure writes no success artifact');
});

test('the gate runs the command in the worktree and refuses a non-worktree cwd', (t) => {
  const fx = fixture(t);
  const marker = path.join(fx.dir, 'cwd-marker.txt');
  const command = `node -e "require('node:fs').writeFileSync(${jsString(slash(marker))}, process.cwd())"`;
  const inWorktree = runGate(fx, command);
  assert.equal(inWorktree.status, 0, inWorktree.stderr || inWorktree.stdout);
  assert.equal(slash(readFileSync(marker, 'utf8')), slash(fx.worktree), 'the gate command sees the worktree as its cwd');
  // The base repo is a different directory: running the pre-merge gate there would test unmerged
  // code — the false green this change removes.
  const elsewhere = runGate(fx, command, { cwd: fx.repo });
  assert.notEqual(elsewhere.status, 0, 'the gate refuses to run outside the leaf worktree');
  assert.match(elsewhere.stderr, /worktree/i);
});

test('the gate command sees a stripped suite environment, not the leaf identity', (t) => {
  const fx = fixture(t);
  const probe = 'JSON.stringify({leaf: Object.keys(process.env).filter((k) => /^TF_MVP_/.test(k)).sort(), runner: Object.keys(process.env).filter((k) => /^NODE_TEST/.test(k)).sort()})';
  const result = runGate(fx, `node -e "process.stdout.write(${probe})"`);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const seen = JSON.parse(readFileSync(logPath(fx), 'utf8').match(/\{"leaf":.*\}/)[0]);
  // TF_MVP_TASK_ID/REPO/WORKTREE_CWD/GATE_COMMAND are the leaf identity; suiteEnv (the same module
  // post-merge-gate uses) strips them so a nested suite run cannot inherit the parent campaign.
  assert.deepEqual(seen.leaf, [], 'no TF_MVP_* leaf variable reaches the gate command');
  assert.deepEqual(seen.runner, [], 'no node test-runner marker reaches the gate command');
});

test('worktree-gate reuses the one command parser and the suite environment', () => {
  const source = readFileSync(gateScript, 'utf8');
  assert.match(source, /import \{ parseCommand \} from '\.\/lib\/test-command\.mjs'/, 'the gate reuses lib/test-command.mjs');
  assert.match(source, /import \{ suiteEnv \} from '\.\/lib\/suite-env\.mjs'/, 'the gate reuses lib/suite-env.mjs');
  assert.doesNotMatch(source, /\b(npm|yarn|pnpm)\b/, 'the pipeline hardcodes no package manager or runner');
});
// === Increment 2: the def wiring that makes a red gate terminal before the merge path. ===
//
// Engine semantics (taskflow-core schema.js:346): `optional` defaults to false — "If true, a
// failure does not abort the run". The chain is linear, so a non-optional gate failure before
// `merge-agent`/`focus-merge` stops the run before any merge activity.

const defInput = {
  issue: 'pi-agile-worktree-gate.1',
  repoCwd: repoRoot,
  worktreeCwd: path.join(repoRoot, '.tf-worktrees', 'pi-agile-worktree-gate.1'),
  blockerDir: path.join(repoRoot, '.pi', 'agile-focus-blockers', 'pi-agile-worktree-gate.1'),
  gateCommand: 'npm run test:unit',
  planSeed: '',
  openspecSlug: '',
  taskText: 'wire the pre-merge gate',
  flowSource: path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'),
  mergeModel: 'vllm-router/qwen4-35b-a3b',
};
const def = buildAgileFocusWorktreeDef(defInput);
const ids = def.phases.map((entry) => entry.id);
const phase = (id) => def.phases.find((entry) => entry.id === id);

test('the worktree gate sits between focus and the merge decision as a non-optional script phase', () => {
  const gateIndex = ids.indexOf('worktree-gate');
  assert.ok(gateIndex > 0, 'the def carries a worktree-gate phase');
  assert.equal(ids[gateIndex - 1], 'focus', 'the gate follows the focus stage');
  assert.equal(ids[gateIndex + 1], 'merge-agent', 'the gate precedes the merge decision');
  const gate = phase('worktree-gate');
  assert.equal(gate.type, 'script');
  assert.deepEqual(gate.dependsOn, ['focus'], 'the gate depends on focus through the linear chain');
  assert.equal(gate.cwd, '{args.worktreeCwd}', 'the gate runs in the leaf worktree');
  assert.equal(typeof gate.timeout, 'number', 'the phase declares an explicit timeout');
  assert.ok(gate.timeout >= 60000, 'the timeout is above the engine default 600 s, like the other gate');
  assert.deepEqual(gate.run.slice(0, 3), ['node', slash(phaseRunner), 'worktree-gate'], 'the gate runs through the phase-runner adapter');
  assert.ok(gate.run.includes('TF_MVP_GATE_COMMAND={args.gateCommand}'), 'the gate command is the launch-bound arg');
  assert.ok(gate.run.includes(`TF_MVP_WORKTREE_CWD={args.worktreeCwd}`), 'the gate is told which worktree to verify');
  assert.ok(!gate.run.some((part) => part.startsWith('TF_MVP_MERGE_LOCK=')), 'the gate takes no merge lock: it runs inside the leaf');
  // The blocking contract: no `optional` flag means a failure aborts the run (schema default false),
  // so a red gate stops the chain before merge-agent and focus-merge.
  assert.ok(!('optional' in gate), 'the gate phase is not marked optional');
  assert.notEqual(gate.id, 'work-gates', 'the id must not collide with the nested base flow phase');
});

test('the merge decision is made with the gate numbers in view', () => {
  const mergeAgent = phase('merge-agent');
  assert.ok(mergeAgent.dependsOn.includes('worktree-gate'), 'the merge decision waits for the gate');
  assert.match(mergeAgent.task, /\{steps\.worktree-gate\.output\}/, 'the merge-agent prompt binds the gate output');
  assert.doesNotMatch(mergeAgent.task, /runs later on the verified master commit, not by you\./, 'the stale "the gate runs later" sentence is gone');
  assert.match(mergeAgent.task, /post-merge-gate/, 'the post-merge gate is still named as the later check on the merged commit');
});

// Requirement 3, scenario "Artifact readable for reporting": the gate artifact lives in the same
// worktree directory the report phase reads, and the report phase runs before cleanup — so the
// numbers survive to the leaf result window instead of being released with the worktree.
test('the gate artifact stays readable for the reporting phase', (t) => {
  const fx = fixture(t);
  const green = runGate(fx, emit(tap(2, 2, 0)));
  assert.equal(green.status, 0, green.stderr || green.stdout);
  const before = readFileSync(artifactPath(fx), 'utf8');
  const env = { ...process.env, TF_MVP_TASK_ID: 'leaf-1', TF_MVP_REPO: slash(fx.repo), TF_MVP_WORKTREE_CWD: slash(fx.worktree), TF_MVP_RUN_ID: 'run-1' };
  delete env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  const report = spawnSync(process.execPath, [path.join(scripts, 'report.mjs')], { cwd: slash(fx.worktree), encoding: 'utf8', windowsHide: true, env });
  assert.equal(report.status, 0, report.stderr || report.stdout);
  assert.ok(existsSync(path.join(fx.worktree, '.taskflow-mvp', 'result.run-1.json')), 'the report phase writes its run-scoped result');
  assert.equal(readFileSync(artifactPath(fx), 'utf8'), before, 'the report phase leaves the gate artifact untouched');
  assert.equal(JSON.parse(readFileSync(artifactPath(fx), 'utf8')).status, 'ok', 'the artifact is still parseable after reporting');
  // The coupling that makes it readable: report.mjs roots its artifact directory at
  // TF_MVP_WORKTREE_CWD/.taskflow-mvp, and the def binds that variable on the report phase.
  const reportSource = readFileSync(path.join(scripts, 'report.mjs'), 'utf8');
  assert.match(reportSource, /const root = process\.env\.TF_MVP_WORKTREE_CWD \|\| process\.cwd\(\);/, 'report.mjs roots at TF_MVP_WORKTREE_CWD');
  assert.match(reportSource, /const dir = join\(root, '\.taskflow-mvp'\);/, 'report.mjs reads the .taskflow-mvp artifact directory');
  assert.ok(phase('report').run.includes('TF_MVP_WORKTREE_CWD={args.worktreeCwd}'), 'the def tells the report phase which worktree holds the artifact');
  assert.ok(ids.indexOf('report') > ids.indexOf('worktree-gate'), 'the report phase runs after the gate');
  assert.ok(ids.indexOf('cleanup') > ids.indexOf('report'), 'cleanup runs after the report, so the artifact is still on disk when it is read');
});
