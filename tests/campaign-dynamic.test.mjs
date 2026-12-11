import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const campaignDir = path.resolve('docs/plans/taskflow-pilot/campaign');

function fixture(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-dynamic-'));
  const stateDir = path.join(dir, '.pi', 'taskflows', 'state');
  const slotArtifactDir = path.join(stateDir, 'slots');
  fs.mkdirSync(slotArtifactDir, { recursive: true });
  const config = {
    name, repo: dir, flowProjectRoot: dir,
    slotArtifactDir, slots: ['slot-0'],
    queuePath: path.join(stateDir, `queue-${name}.json`),
    epicPlanApplyPath: path.join(stateDir, 'epic-plan-apply.json'),
  };
  const configPath = path.join(stateDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  // Disable type stripping when available: these standalone phases must be plain JS.
  const nodeFlags = process.allowedNodeEnvironmentFlags.has('--no-experimental-strip-types') ? ['--no-experimental-strip-types'] : [];
  const run = (script, ...args) => spawnSync(process.execPath, [...nodeFlags, path.join(campaignDir, script), configPath, ...args], { encoding: 'utf8' });
  return { dir, config, run };
}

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

test('dynamic report fails for an unusable queued id recorded as skipped', () => {
  const fx = fixture('dynskip');
  try {
    const qPath = fx.config.queuePath;
    fs.mkdirSync(path.dirname(qPath), { recursive: true });
    fs.writeFileSync(qPath, JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [{ id: 'MISSING-1', reason: 'br show failed' }] }));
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

