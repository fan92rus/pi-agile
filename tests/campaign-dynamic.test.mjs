import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const campaignDir = path.resolve('docs/plans/taskflow-pilot/campaign');

function fixture(name, initialTasks = ['D-1'], slotCount = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-dynamic-'));
  const stateDir = path.join(dir, '.pi', 'taskflows', 'state');
  const slotArtifactDir = path.join(stateDir, 'slots');
  const decisionDir = path.join(stateDir, 'decisions');
  for (const folder of [slotArtifactDir, decisionDir]) fs.mkdirSync(folder, { recursive: true });
  const shim = path.join(dir, 'br.mjs');
  fs.writeFileSync(shim, [
    'const issues = {',
    '  "D-1": { id: "D-1", status: "open", title: "One", description: "Files: a.mjs Acceptance: works", dependencies: [{ id: "E-1", type: "parent-child" }] },',
    '  "D-2": { id: "D-2", status: "open", title: "Two", description: "Files: b.mjs Acceptance: works", dependencies: [{ id: "E-1", type: "parent-child" }] },',
    '  "D-3": { id: "D-3", status: "open", title: "Three", description: "Acceptance: works", dependencies: [{ id: "E-1", type: "parent-child" }] },',
    '};',
    'const args = process.argv.slice(2);',
    'if (args[0] === "ready") { console.log(JSON.stringify(Object.values(issues))); process.exit(0); }',
    'if (args[0] === "show") { console.log(JSON.stringify(issues[args[1]])); process.exit(0); }',
    'if (args[0] === "label" || args[0] === "update") { process.exit(0); }',
    'process.exit(1);',
    '',
  ].join('\n'));
  const config = {
    name, repo: dir, flowProjectRoot: dir, brBin: `node ${shim.replaceAll('\\', '/')}`,
    initialTasks, slotArtifactDir, decisionDir,
    slots: Array.from({ length: slotCount }, (_, index) => `slot-${index}`),
    queuePath: path.join(stateDir, `queue-${name}.json`), queueParent: 'E-1',
    epicPlanApplyPath: path.join(stateDir, 'epic-plan-apply.json'),
    worktreeRoot: path.join(dir, 'worktrees'), branchPrefix: 'tf-test', testCommand: 'npm test',
    maxCycles: 1, reuseReviewerSession: false, reviewerModel: 'test/reviewer', plannerModel: 'test/planner',
    mergeLock: path.join(dir, 'merge.lock'), plannerSessionId: 'tf-test-planner', roundDigest: 'last round completed',
  };
  const configPath = path.join(stateDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  // Disable type stripping when available: these standalone phases must be plain JS.
  const nodeFlags = process.allowedNodeEnvironmentFlags.has('--no-experimental-strip-types') ? ['--no-experimental-strip-types'] : [];
  const run = (script, ...args) => spawnSync(process.execPath, [...nodeFlags, path.join(campaignDir, script), configPath, ...args], { encoding: 'utf8' });
  return { dir, config, run };
}

test('prepare-slot accepts a queued leaf with Acceptance but no Files', () => {
  const fx = fixture('dynq-nofiles', ['D-3'], 1);
  fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: ['D-3'], active: [], completed: [], skipped: [] }));
  const run = fx.run('prepare-slot.mjs', '0');
  assert.equal(run.status, 0, run.stderr);
  const artifact = JSON.parse(run.stdout);
  assert.equal(artifact.taskId, 'D-3');
  assert.equal(artifact.ready, true);
  assert.equal(artifact.filesHint, '');
});

test('queue helpers allocate each queued task once and idle remaining slots', () => {
  const fx = fixture('dynq', ['D-1', 'D-2'], 3);
  try {
    const { run } = fx;
    const initialized = run('queue-init.mjs');
    assert.equal(initialized.status, 0, initialized.stderr);
    assert.deepEqual(JSON.parse(initialized.stdout).pending, ['D-1', 'D-2']);
    const first = run('prepare-slot.mjs', '0');
    assert.equal(first.status, 0, first.stderr);
    const firstArtifact = JSON.parse(first.stdout);
    assert.deepEqual(firstArtifact.taskId, 'D-1');
    assert.ok(firstArtifact.worktreeCwd.endsWith(path.join('dynq', 'slot-0')));
    assert.equal(firstArtifact.sessionId, 'tf-leaf-D-1-s0-worker');
    assert.equal(firstArtifact.def.args.taskId.default, 'D-1');
    assert.match(firstArtifact.def.args.acceptanceFile.default, /D-1/);
    assert.equal(
      String(firstArtifact.def.args.acceptanceFile.default).replaceAll('\\', '/'),
      String(firstArtifact.acceptanceFile).replaceAll('\\', '/'),
    );
    assert.equal(firstArtifact.def.args.plannerSessionId.default, 'tf-test-planner-s0');
    assert.equal(firstArtifact.def.args.roundDigest.default, 'last round completed');
    assert.equal(path.normalize(firstArtifact.def.args.queuePath.default), fx.config.queuePath);
    const repair = firstArtifact.def.phases.find((phase) => phase.id === 'final-cycles');
    assert.equal(repair.defTrusted, true);
    assert.equal(repair.use, undefined);
    assert.equal(repair.def.phases[0].repeat.max, 1);
    assert.equal(repair.def.phases[0].defTrusted, true);
    const packet = firstArtifact.def.phases.find((phase) => phase.id === 'prepare-packet');
    assert.equal(fs.existsSync(firstArtifact.acceptanceFile), false);
    const [node, flag, code] = packet.run;
    const written = spawnSync(node, [flag, code, firstArtifact.acceptanceFile, firstArtifact.criteriaFile], { input: packet.input, encoding: 'utf8' });
    assert.equal(written.status, 0, written.stderr);
    assert.match(fs.readFileSync(firstArtifact.acceptanceFile, 'utf8'), /Planned files \(informational\): a\.mjs/);
    const stored = JSON.parse(fs.readFileSync(path.join(fx.config.slotArtifactDir, 'slot-0.json'), 'utf8'));
    assert.equal(stored.def, undefined);
    const second = run('prepare-slot.mjs', '1');
    assert.equal(second.status, 0, second.stderr);
    const secondArtifact = JSON.parse(second.stdout);
    assert.deepEqual(secondArtifact.taskId, 'D-2');
    assert.ok(secondArtifact.worktreeCwd.endsWith('slot-1'));
    assert.notEqual(secondArtifact.sessionId, firstArtifact.sessionId);
    assert.equal(run('prepare-slot.mjs', '3').status, 1);
    const third = run('prepare-slot.mjs', '2');
    assert.equal(third.status, 0, third.stderr);
    const thirdArtifact = JSON.parse(third.stdout);
    assert.equal(thirdArtifact.ready, false);
    assert.equal(thirdArtifact.def.name, 'tf-dynamic-idle-dynq-2');
    assert.equal(thirdArtifact.def.phases[0].type, 'script');
    assert.ok(fs.existsSync(path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynq.json')));
    assert.deepEqual(fs.readdirSync(path.join(fx.dir, '.pi', 'taskflows')).sort(), ['state', 'task-packets']);
    const q = JSON.parse(fs.readFileSync(path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynq.json'), 'utf8'));
    assert.deepEqual(q.active, ['D-1', 'D-2']);
    assert.deepEqual(q.pending, []);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report drains completed queue items and succeeds', () => {
  const fx = fixture('dyndone');
  try {
    const { config } = fx;
    const qPath = config.queuePath;
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: [], active: ['D-1'], completed: [], skipped: [] }));
    const slotName = config.slots[0];
    fs.mkdirSync(path.join(fx.dir, '.pi', 'taskflows', 'results'), { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${slotName}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, brClosed: true, blockers: [], needsAttention: null,
    }));
    const report = fx.run('dynamic-report.mjs');
    assert.equal(report.status, 0, report.stderr);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'merged');
    assert.deepEqual(summary.queue.active, []);
    assert.deepEqual(summary.queue.completed, ['D-1']);
    const queue = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.deepEqual(queue.completed, ['D-1']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report preserves failed leaf phase diagnostics in the campaign report', () => {
  const fx = fixture('dynfailed');
  try {
    const { config } = fx;
    const resultsDir = path.join(fx.dir, '.pi', 'taskflows', 'results');
    const runDir = path.join(fx.dir, '.pi', 'taskflows', 'runs', 'dynfailed');
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.mkdirSync(config.slotArtifactDir, { recursive: true });
    fs.writeFileSync(config.queuePath, JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[0]}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(resultsDir, 'D-1.json'), JSON.stringify({
      status: 'failed', error: 'leaf stopped', stopReason: 'worker-error', diagnostics: ['line one', 'line two', 'line three', 'line four', 'line five', 'line six'].join('\n'),
    }));
    fs.writeFileSync(path.join(runDir, 'state.json'), JSON.stringify({ phases: {
      'leaf-slot-0': { error: 'leaf stopped', stopReason: 'worker-error', diagnostics: ['line one', 'line two', 'line three', 'line four', 'line five', 'line six'].join('\n') },
    } }));
    const report = fx.run('dynamic-report.mjs');
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.equal(summary.tasks[0].phaseId, 'leaf-slot-0');
    assert.equal(summary.tasks[0].error, 'leaf stopped');
    assert.equal(summary.tasks[0].stopReason, 'worker-error');
    assert.deepEqual(summary.tasks[0].diagnostics, ['line one', 'line two', 'line three', 'line four', 'line five']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report fails for applied id lost from queue without merged result', () => {
  const fx = fixture('dynapplied');
  try {
    const { config } = fx;
    const resultsDir = path.join(fx.dir, '.pi', 'taskflows', 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, JSON.stringify({ version: 2, pending: ['D-3'], active: [], completed: ['D-1'], skipped: [] }));
    fs.mkdirSync(config.slotArtifactDir, { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[0]}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(resultsDir, 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, brClosed: true, blockers: [], needsAttention: null,
    }));
    fs.writeFileSync(config.epicPlanApplyPath, JSON.stringify({ applied: ['D-2'] }));
    const report = fx.run('dynamic-report.mjs');
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.match(summary.reason, /D-2/);
    assert.match(summary.reason, /campaign queue is not clean/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('invalid active result JSON fails and durably releases its queue slot', () => {
  const fx = fixture('dyninvalid');
  try {
    const { config } = fx;
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, JSON.stringify({ pending: [], active: ['D-1'], completed: [], skipped: [] }));
    fs.mkdirSync(path.join(fx.dir, '.pi', 'taskflows', 'results'), { recursive: true });
    fs.writeFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), '{broken');
    fs.writeFileSync(path.join(config.slotArtifactDir, 'slot-0.json'), JSON.stringify({ taskId: 'D-1', slot: 0 }));
    const report = fx.run('dynamic-report.mjs');
    assert.notEqual(report.status, 0);
    const queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
    assert.deepEqual(queue.active, []);
    assert.deepEqual(queue.failed, ['D-1']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), 'utf8')).status, 'failed');
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('unusable queued ids are recorded as skipped instead of silently lost', () => {
  const fx = fixture('dynskip');
  try {
    const qPath = fx.config.queuePath;
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: ['MISSING-1'], active: [], completed: [], skipped: [] }));
    const prepare = fx.run('prepare-slot.mjs', '0');
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.equal(JSON.parse(prepare.stdout).ready, false);
    const queue = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.deepEqual(queue.skipped.map((row) => row.id), ['MISSING-1']);
    assert.deepEqual(queue.pending, []);
    const report = fx.run('dynamic-report.mjs');
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.deepEqual(summary.queue.skipped.map((row) => row.id), ['MISSING-1']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report fails when a valid task is mixed with a skipped queue id', () => {
  const fx = fixture('dynmix');
  try {
    const { config } = fx;
    const qPath = config.queuePath;
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({
      version: 2, pending: [], active: [], completed: ['D-1'], skipped: [{ id: 'BAD-1', reason: 'not eligible' }],
    }));
    fs.mkdirSync(path.join(fx.dir, '.pi', 'taskflows', 'results'), { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[0]}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, brClosed: true, blockers: [], needsAttention: null,
    }));
    const report = fx.run('dynamic-report.mjs');
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.match(summary.reason, /1 skipped/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('lead decisions release parked tasks before slot selection', () => {
  const fx = fixture('dynlead');
  try {
    const { config } = fx;
    fs.writeFileSync(path.join(config.decisionDir, 'D-2.json'), JSON.stringify({
      taskId: 'D-2', instructions: 'proceed with b.mjs',
    }));
    fs.writeFileSync(config.queuePath, JSON.stringify({ version: 2, pending: [], active: [], completed: [] }));
    const prepare = fx.run('prepare-slot.mjs', '0');
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.equal(JSON.parse(prepare.stdout).taskId, 'D-2');
    assert.ok(fs.existsSync(path.join(config.decisionDir, 'D-2.json.applied')));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
