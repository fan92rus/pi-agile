// Pins for the campaign-end blocking gate (OpenSpec change-based-test-gate, task 3.4).
// Owner decision 2026-12-18 + follow-up: opt-in via the agile_run option endGate (baked as the
// phase's --end-gate flag), off by default, because not every project this engine campaigns
// has change-based selection implemented; TF_MVP_END_GATE=1 is the manual wrapper channel only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCampaignDef } from '../extensions/pi-agile/campaign.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const wrapper = path.join(repoRoot, 'scripts', 'run-gate.mjs');
const endGate = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'end-gate.mjs');

function runNode(script, args, env = {}, cwd = os.tmpdir()) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000,
  });
}

test('wrapper --end-gate skips with a line when the flag is unset', () => {
  const saved = process.env.TF_MVP_END_GATE;
  delete process.env.TF_MVP_END_GATE;
  try {
    const r = runNode(wrapper, ['--end-gate'], {});
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /mode=skip reason=campaign-end-gate disabled/);
    assert.ok(!/\[run-gate\] mode=full/.test(r.stdout), 'skip must not claim full mode');
  } finally {
    if (saved !== undefined) process.env.TF_MVP_END_GATE = saved;
  }
});

test('wrapper --end-gate --dry-run with the flag set announces full mode without spawning', () => {
  const r = runNode(wrapper, ['--end-gate', '--dry-run'], { TF_MVP_END_GATE: '1' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /mode=full reason=campaign-end-gate \(dry-run: no spawn\)/);
});

test('end-gate script skips when the flag is unset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'end-gate-skip-'));
  try {
    const r = runNode(endGate, [dir], {});
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /skipped: not enabled/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-gate script skips with the flag set when the repo has no selector wrapper', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'end-gate-nowrapper-'));
  try {
    const r = runNode(endGate, [dir, '--end-gate'], {});
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /not present \(project has no change-based selector\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-gate phase ignores a stray TF_MVP_END_GATE export (option-only channel)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'end-gate-env-'));;
  try {
    const r = runNode(endGate, [dir], { TF_MVP_END_GATE: '1' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /skipped: not enabled/, 'a stray env export must not arm the phase');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fixture(selection, rows) {
  const run = async (args) => {
    if (args[0] === 'show') return JSON.stringify(rows.filter((r) => args.slice(1, -1).includes(r.id)));
    return JSON.stringify([]);
  };
  return buildCampaignDef({
    repo: path.join(os.tmpdir(), 'campaign-end-gate-fixture'), testCommand: 'npm run gate',
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    concurrency: 1, worktreeRoot: path.join(os.tmpdir(), 'campaign-end-gate-worktrees'), ...selection,
  }, { run });
}

const row = (id) => ({ id, title: id, status: 'open', description: `Files: ${id}.ts\nAcceptance: implement ${id}` });

test('end-gate script propagates the wrapper exit code when enabled through argv (option channel)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'end-gate-prop-argv-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'run-gate.mjs'), 'process.exit(7);\n');
    const r = runNode(endGate, [dir, '--end-gate'], { TF_MVP_END_GATE: '' });
    assert.equal(r.status, 7, `argv flag must enable and propagate: ${r.status} ${r.stdout} ${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('campaign def carries the campaign-end-gate phase after integration (task mode) or epic-land (epic mode)', async () => {
  const task = await fixture({ tasks: ['T-a'] }, [row('T-a')]);
  const phase = task.def.phases.find((entry) => entry.id === 'campaign-end-gate');
  assert.ok(phase, 'the campaign-end-gate phase exists');
  assert.equal(phase.type, 'script');
  assert.equal(phase.join, 'any');
  assert.deepEqual(phase.dependsOn, ['campaign-integration']);
  assert.equal(phase.timeout, 1_500_000);
  assert.ok(path.normalize(phase.run[1]).endsWith(path.join('campaign', 'end-gate.mjs')), 'the phase runs campaign/end-gate.mjs');
  assert.ok(!phase.run.includes('--end-gate'), 'the option is off by default: no baked flag');

  const on = await buildCampaignDef({
    repo: path.join(os.tmpdir(), 'campaign-end-gate-fixture'), testCommand: 'npm run gate',
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    concurrency: 1, worktreeRoot: path.join(os.tmpdir(), 'campaign-end-gate-worktrees'),
    tasks: ['T-a'], endGate: true,
  }, { run: async (args) => {
    if (args[0] === 'show') return JSON.stringify([row('T-a')]);
    return JSON.stringify([]);
  } });
  const onPhase = on.def.phases.find((entry) => entry.id === 'campaign-end-gate');
  assert.ok(onPhase.run.includes('--end-gate'), 'endGate: true bakes the flag into the phase');

  const epicRows = [row('E'), row('T-a')];
  const epicBuild = await buildCampaignDef({
    repo: path.join(os.tmpdir(), 'campaign-end-gate-fixture'), testCommand: 'npm run gate',
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    concurrency: 1, worktreeRoot: path.join(os.tmpdir(), 'campaign-end-gate-worktrees'), epic: 'E',
  }, { run: async (args) => {
    if (args[0] === 'show') return JSON.stringify(epicRows.filter((r) => args.slice(1, -1).includes(r.id)));
    return JSON.stringify(epicRows.map((r) => ({ ...r, parent: r.id === 'E' ? undefined : 'E' })));
  } });
  const epicPhase = epicBuild.def.phases.find((entry) => entry.id === 'campaign-end-gate');
  assert.deepEqual(epicPhase.dependsOn, ['epic-land'], 'epic mode gates after the epic lands on master');

  const report = task.def.phases.find((entry) => entry.id === 'campaign-report');
  assert.ok(report.dependsOn.includes('campaign-end-gate'), 'the report waits for the end gate');
});