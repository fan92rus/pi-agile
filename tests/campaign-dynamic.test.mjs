import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve('.');
const campaignScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'make-campaign-flow.mjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-dynamic-'));
  const pilot = path.join(dir, 'docs', 'plans', 'taskflow-pilot');
  fs.mkdirSync(pilot, { recursive: true });
  for (const part of ['campaign', 'mvp']) {
    fs.cpSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', part), path.join(pilot, part), { recursive: true });
  }
  const shim = path.join(dir, 'bd.mjs');
  fs.writeFileSync(shim, [
    'const issues = {',
    '  "D-1": { id: "D-1", status: "open", title: "One", description: "Files: a.mjs Acceptance: works", dependencies: [{ id: "E-1", type: "parent-child" }] },',
    '  "D-2": { id: "D-2", status: "open", title: "Two", description: "Files: b.mjs Acceptance: works", dependencies: [{ id: "E-1", type: "parent-child" }] },',
    '};',
    'const args = process.argv.slice(2);',
    'if (args[0] === "ready") { console.log(JSON.stringify(Object.values(issues))); process.exit(0); }',
    'if (args[0] === "show") { console.log(JSON.stringify(issues[args[1]])); process.exit(0); }',
    'if (args[0] === "label" || args[0] === "update") { process.exit(0); }',
    'process.exit(1);',
    '',
  ].join('\n'));
  return { dir, bdBin: `node ${shim.replaceAll('\\', '/')}` };
}

test('dynamic mode emits a static slot chain and a config artifact', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const result = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1,D-2',
      '--mode', 'dynamic', '--slots', '2', '--concurrency', '1', '--name', 'dyn', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(flow.concurrency, 1);
    assert.equal(flow.mode, undefined);
    assert.deepEqual(flow.phases.map((phase) => phase.id), [
      'queue-init',
      'prepare-slot-0', 'leaf-slot-0',
      'prepare-slot-1', 'leaf-slot-1',
      'campaign-report',
    ]);
    assert.equal(flow.phases[2].use, undefined);
    assert.equal(flow.phases[4].use, undefined);
    assert.equal(flow.phases[2].def, '{steps.prepare-slot-0.json.def}');
    assert.equal(flow.phases[4].def, '{steps.prepare-slot-1.json.def}');
    assert.equal(flow.phases[2].defTrusted, true);
    assert.equal(flow.phases[4].defTrusted, true);
    // Idle slots still run a no-op generated def, so leaf phases must not be
    // skipped by a `when` guard — otherwise campaign-report is blocked by the
    // skipped upstream phase and the full cycle never reports.
    assert.equal(flow.phases[2].when, undefined);
    const prepareSource = fs.readFileSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'prepare-slot.mjs'), 'utf8');
    assert.ok(prepareSource.includes('config.leafGenerator'), 'prepare-slot must generate the leaf def at runtime');
    assert.ok(flow.args.configPath.default.endsWith('config.json'));
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    assert.equal(config.queueParent, 'E-1');
    assert.ok(config.dynamicDefDir.endsWith('dynamic-defs-dyn'));
    assert.ok(config.queuePath.replaceAll('\\', '/').includes('.pi/taskflows/state/queue-dyn.json'));
    assert.deepEqual(config.initialTasks, ['D-1', 'D-2']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('queue helpers allocate each queued task once and idle remaining slots', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1,D-2',
      '--mode', 'dynamic', '--slots', '3', '--concurrency', '1', '--name', 'dynq', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const run = (script, ...args) => spawnSync(process.execPath, [path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', script), configPath, ...args], { encoding: 'utf8' });
    assert.equal(run('queue-init.mjs').status, 0);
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
    assert.equal(fs.readdirSync(path.join(fx.dir, '.pi', 'taskflows')).some((name) => /^queue-.*\.json$/.test(name)), false);
    const q = JSON.parse(fs.readFileSync(path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynq.json'), 'utf8'));
    assert.deepEqual(q.active, ['D-1', 'D-2']);
    assert.deepEqual(q.pending, []);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report drains completed queue items and succeeds', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dyndone', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const qPath = path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dyndone.json');
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: [], active: ['D-1'], completed: [], skipped: [] }));
    const slotName = config.slots[0];
    fs.mkdirSync(path.join(fx.dir, '.pi', 'taskflows', 'results'), { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${slotName}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, bdClosed: true, blockers: [], needsAttention: null,
    }));
    const report = spawnSync(process.execPath, [config.dynamicReportScript, configPath], { encoding: 'utf8' });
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
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dynfailed', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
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
    const report = spawnSync(process.execPath, [config.dynamicReportScript, flow.args.configPath.default], { encoding: 'utf8' });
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
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dynapplied', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const resultsDir = path.join(fx.dir, '.pi', 'taskflows', 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, JSON.stringify({ version: 2, pending: ['D-3'], active: [], completed: ['D-1'], skipped: [] }));
    fs.mkdirSync(config.slotArtifactDir, { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[0]}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(resultsDir, 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, bdClosed: true, blockers: [], needsAttention: null,
    }));
    fs.writeFileSync(config.epicPlanApplyPath, JSON.stringify({ applied: ['D-2'] }));
    const report = spawnSync(process.execPath, [config.dynamicReportScript, configPath], { encoding: 'utf8' });
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.match(summary.reason, /D-2/);
    assert.match(summary.reason, /campaign queue is not clean/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('unusable queued ids are recorded as skipped instead of silently lost', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dynskip', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const qPath = path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynskip.json');
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: ['MISSING-1'], active: [], completed: [], skipped: [] }));
    const prepare = spawnSync(process.execPath, [
      path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'prepare-slot.mjs'),
      configPath, '0',
    ], { encoding: 'utf8' });
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.equal(JSON.parse(prepare.stdout).ready, false);
    const queue = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.deepEqual(queue.skipped.map((row) => row.id), ['MISSING-1']);
    assert.deepEqual(queue.pending, []);
    const report = spawnSync(process.execPath, [
      config.dynamicReportScript, configPath,
    ], { encoding: 'utf8' });
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.deepEqual(summary.queue.skipped.map((row) => row.id), ['MISSING-1']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('dynamic report fails when a valid task is mixed with a skipped queue id', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dynmix', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const qPath = path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynmix.json');
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({
      version: 2, pending: [], active: [], completed: ['D-1'], skipped: [{ id: 'BAD-1', reason: 'not eligible' }],
    }));
    fs.mkdirSync(path.join(fx.dir, '.pi', 'taskflows', 'results'), { recursive: true });
    fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[0]}.json`), JSON.stringify({
      slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true,
    }));
    fs.writeFileSync(path.join(fx.dir, '.pi', 'taskflows', 'results', 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, bdClosed: true, blockers: [], needsAttention: null,
    }));
    const report = spawnSync(process.execPath, [config.dynamicReportScript, configPath], { encoding: 'utf8' });
    assert.notEqual(report.status, 0);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.match(summary.reason, /1 skipped/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('lead decisions release parked tasks before slot selection', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'dynamic.json');
    const generated = spawnSync(process.execPath, [campaignScript,
      '--repo', fx.dir, '--bdBin', fx.bdBin, '--tasks', 'D-1',
      '--mode', 'dynamic', '--slots', '1', '--concurrency', '1', '--name', 'dynlead', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    fs.writeFileSync(path.join(config.decisionDir, 'D-2.json'), JSON.stringify({
      taskId: 'D-2', instructions: 'proceed with b.mjs',
    }));
    const qPath = path.join(fx.dir, '.pi', 'taskflows', 'state', 'queue-dynlead.json');
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: [], active: [], completed: [] }));
    const prepare = spawnSync(process.execPath, [
      path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'prepare-slot.mjs'),
      flow.args.configPath.default, '0',
    ], { encoding: 'utf8' });
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.equal(JSON.parse(prepare.stdout).taskId, 'D-2');
    assert.ok(fs.existsSync(path.join(config.decisionDir, 'D-2.json.applied')));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
