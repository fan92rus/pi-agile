import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const repoRoot = path.resolve('.');
const campaignDir = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign');
const generator = path.join(campaignDir, 'make-campaign-flow.mjs');
const contextScript = path.join(campaignDir, 'epic-context.mjs');
const applyScript = path.join(campaignDir, 'epic-plan-apply.mjs');
const queueLockModule = path.join(campaignDir, 'queue-lock.mjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-planning-'));
  const pilot = path.join(dir, 'docs', 'plans', 'taskflow-pilot');
  fs.mkdirSync(path.join(pilot, 'campaign'), { recursive: true });
  fs.mkdirSync(path.join(pilot, 'mvp', 'scripts'), { recursive: true });
  fs.cpSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign'), path.join(pilot, 'campaign'), { recursive: true });
  fs.cpSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp'), path.join(pilot, 'mvp'), { recursive: true });
  const calls = path.join(dir, 'calls.log');
  const shim = path.join(dir, 'bd.mjs');
  const eligible = 'Files: a.mjs Acceptance: works';
  fs.writeFileSync(shim, [
    'import fs from "node:fs";',
    `const callsFile = ${JSON.stringify(calls)};`,
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(callsFile, JSON.stringify(args) + "\\n");',
    'const issues = {',
    `  "E-EMPTY": { id: "E-EMPTY", status: "open", title: "Empty epic", description: "goal" },`,
    `  "E-PLAN": { id: "E-PLAN", status: "open", title: "Plan epic", description: "goal with details" },`,
    `  "C-1": { id: "C-1", status: "open", title: "Child", description: ${JSON.stringify(eligible)}, dependencies: [{ id: "E-PLAN", type: "parent-child" }] },`,
    `  "C-2": { id: "C-2", status: "closed", title: "Done child", description: ${JSON.stringify(eligible)}, dependencies: [{ id: "E-PLAN", type: "parent-child" }] },`,
    `  "NEW-1": { id: "NEW-1", status: "open", title: "New one", description: ${JSON.stringify(eligible)}, dependencies: [{ id: "E-EMPTY", type: "parent-child" }] },`,
    `  "NEW-2": { id: "NEW-2", status: "open", title: "New two", description: ${JSON.stringify(eligible)}, dependencies: [{ id: "E-EMPTY", type: "parent-child" }] },`,
    `  "BAD-1": { id: "BAD-1", status: "open", title: "Bad", description: "no markers", dependencies: [{ id: "E-EMPTY", type: "parent-child" }] },`,
    `  "ORPHAN-1": { id: "ORPHAN-1", status: "open", title: "Orphan", description: ${JSON.stringify(eligible)}, dependencies: [{ id: "OTHER", type: "parent-child" }] },`,
    '};',
    'const children = { "E-EMPTY": [], "E-PLAN": [issues["C-1"], issues["C-2"]] };',
    'const write = (value) => process.stdout.write(JSON.stringify(value));',
    'if (args[0] === "show") { const issue = issues[args[1]]; if (!issue) process.exit(1); write(issue); process.exit(0); }',
    'if (args[0] === "children") { write(children[args[1]] || []); process.exit(0); }',
    'if (args[0] === "ready") { write(Object.values(issues).filter((row) => row.status === "open")); process.exit(0); }',
    'if (args[0] === "label") { if (process.env.FAIL_LABEL === args[2]) process.exit(1); write({ id: args[2], label: args[3] }); process.exit(0); }',
    'if (args[0] === "dep" || args[0] === "create") { write({ id: "NEW-1" }); process.exit(0); }',
    'process.exit(1);',
    '',
  ].join('\n'));
  const generatorCopy = path.join(pilot, 'campaign', 'make-campaign-flow.mjs');
  return { dir, calls, bdBin: `node ${shim.replaceAll('\\', '/')}`, generator: generatorCopy };
}

function runChild(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, options);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function generate(fx, epic, name, extra = []) {
  const out = path.join(fx.dir, `${name}.json`);
  const result = spawnSync(process.execPath, [fx.generator,
    '--repo', fx.dir, '--bdBin', fx.bdBin,
    '--epic', epic, '--mode', 'dynamic', '--slots', '2', '--concurrency', '1',
    '--name', name, '--out', out, '--planEpic', 'true', ...extra,
  ], { cwd: fx.dir, encoding: 'utf8', windowsHide: true });
  return { result, out };
}

test('queue lock acquires exclusively, releases only its own token, and fails closed on stale owners', async () => {
  const { acquireQueueLock } = await import(pathToFileURL(queueLockModule));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lock-'));
  const queuePath = path.join(dir, 'queue.json');
  const lockDir = `${queuePath}.lock`;
  try {
    const release = acquireQueueLock(queuePath, { timeoutMs: 20 });
    assert.throws(() => acquireQueueLock(queuePath, { timeoutMs: 20 }), /Timed out acquiring queue lock/);
    release();
    release();
    assert.equal(fs.existsSync(lockDir), false);

    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'stale.json'), JSON.stringify({ pid: 99999999, token: 'stale-token' }));
    assert.throws(() => acquireQueueLock(queuePath, { timeoutMs: 100 }), /Timed out acquiring queue lock/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(lockDir, 'stale.json'), 'utf8')).token, 'stale-token');
    fs.rmSync(lockDir, { recursive: true, force: true });
    const recovered = acquireQueueLock(queuePath, { timeoutMs: 100 });
    recovered();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('planEpic inserts deterministic context and trusted planner before slots', () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-EMPTY', 'epic-empty');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(flow.phases.map((phase) => phase.id), [
      'queue-init',
      'epic-context',
      'epic-plan',
      'epic-plan-apply',
      'epic-plan-commit',
      'prepare-slot-0', 'leaf-slot-0',
      'prepare-slot-1', 'leaf-slot-1',
      'campaign-report',
    ]);
    const context = flow.phases.find((phase) => phase.id === 'epic-context');
    assert.equal(context.type, 'script');
    assert.ok(context.run.some((part) => String(part).includes('epic-context.mjs')));
    assert.deepEqual(context.dependsOn, ['queue-init']);
    const plan = flow.phases.find((phase) => phase.id === 'epic-plan');
    assert.equal(plan.type, 'agent');
    assert.equal(plan.agent, 'worker');
    assert.deepEqual(plan.tools, ['read', 'grep', 'find', 'ls', 'bash', 'contact_supervisor']);
    assert.equal(plan.session.cleanup, 'keep');
    assert.deepEqual(plan.supervisor, { target: 'parent', timeoutMs: 600000 });
    assert.equal(plan.idempotent, false);
    assert.equal(plan.output, 'json');
    assert.deepEqual(plan.expect.required, ['action', 'createdIds']);
    assert.deepEqual(plan.expect.properties.action.enum, ['ready', 'needsLeadDecision']);
    assert.equal(plan.expect.properties.learned, undefined);
    assert.equal(plan.expect.properties.leadQuestion, undefined);
    assert.deepEqual(plan.dependsOn, ['epic-context']);
    assert.equal(plan.when, undefined, 'the planner runs even on an empty epic');
    assert.match(plan.task, /contact_supervisor/);
    assert.match(plan.task, /need_decision/);
    assert.match(plan.task, /Files:/);
    assert.match(plan.task, /Acceptance:/);
    const apply = flow.phases.find((phase) => phase.id === 'epic-plan-apply');
    assert.equal(apply.type, 'script');
    assert.ok(apply.run.some((part) => String(part).includes('epic-plan-apply.mjs')));
    assert.ok(apply.run.includes('{steps.epic-plan.output}'));
    assert.deepEqual(apply.dependsOn, ['epic-plan']);
    const commit = flow.phases.find((phase) => phase.id === 'epic-plan-commit');
    assert.equal(commit.type, 'script');
    assert.ok(commit.run.some((part) => String(part).includes('epic-plan-commit.mjs')));
    assert.deepEqual(commit.dependsOn, ['epic-plan-apply']);
    assert.match(plan.task, /MAX TASKS/);
    assert.match(plan.task, /ready with empty createdIds/);
    assert.match(plan.task, /never redirect output to a file named `-`/);
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    assert.equal(config.planEpic, true);
    assert.equal(config.epicId, 'E-EMPTY');
    assert.deepEqual(config.initialTasks, []);
    assert.equal(config.maxEpicTasks, 8);
    assert.ok(config.epicContextPath.endsWith('epic-context.json'));
    assert.ok(config.epicPlanApplyPath.endsWith('epic-plan-apply.json'));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('planEpic requires an epic and dynamic mode', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'invalid.json');
    const noEpic = spawnSync(process.execPath, [fx.generator,
      '--repo', fx.dir, '--bdBin', fx.bdBin,
      '--mode', 'dynamic', '--name', 'invalid', '--out', out, '--planEpic', 'true',
    ], { cwd: fx.dir, encoding: 'utf8', windowsHide: true });
    assert.notEqual(noEpic.status, 0);
    assert.match(noEpic.stderr, /planEpic requires --epic/);
    const staticMode = spawnSync(process.execPath, [fx.generator,
      '--repo', fx.dir, '--bdBin', fx.bdBin,
      '--epic', 'E-EMPTY', '--mode', 'static', '--name', 'invalid', '--out', out, '--planEpic', 'true',
    ], { cwd: fx.dir, encoding: 'utf8', windowsHide: true });
    assert.notEqual(staticMode.status, 0);
    assert.match(staticMode.stderr, /planEpic requires --mode dynamic/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('empty epic is rejected without planEpic', () => {
  const fx = fixture();
  try {
    const out = path.join(fx.dir, 'no-plan.json');
    const result = spawnSync(process.execPath, [fx.generator,
      '--repo', fx.dir, '--bdBin', fx.bdBin,
      '--epic', 'E-EMPTY', '--mode', 'dynamic', '--concurrency', '1', '--name', 'no-plan', '--out', out,
    ], { cwd: fx.dir, encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no eligible bd leaves found/);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('epic-context writes a read-only planning artifact', () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-PLAN', 'epic-context-test');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const run = spawnSync(process.execPath, [contextScript, flow.args.configPath.default], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(run.status, 0, run.stderr);
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    const context = JSON.parse(fs.readFileSync(config.epicContextPath, 'utf8'));
    assert.equal(context.epic.id, 'E-PLAN');
    assert.deepEqual(context.openChildren.map((row) => row.id), ['C-1']);
    assert.deepEqual(context.closedChildren.map((row) => row.id), ['C-2']);
    assert.deepEqual(context.eligibleIds, ['C-1']);
    assert.ok(Array.isArray(context.repoFiles));
    const calls = fs.readFileSync(fx.calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(calls.slice(-3).map((args) => args[0]), ['show', 'children', 'ready']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('epic-plan-apply rejects over-limit plans and label failures before queue insertion', () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-EMPTY', 'epic-apply-mutants');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    config.maxEpicTasks = 1;
    fs.writeFileSync(flow.args.configPath.default, JSON.stringify(config));
    const queue = { version: 2, pending: [], active: [], completed: [], skipped: [] };
    fs.writeFileSync(config.queuePath, JSON.stringify(queue));
    const overLimit = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'NEW-1,NEW-2'], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(overLimit.status, 0);
    assert.match(overLimit.stderr, /limit is 1/);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.queuePath, 'utf8')), queue);

    config.maxEpicTasks = 8;
    fs.writeFileSync(flow.args.configPath.default, JSON.stringify(config));
    const labelFailure = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'NEW-1'], {
      encoding: 'utf8', windowsHide: true, env: { ...process.env, FAIL_LABEL: 'NEW-1' },
    });
    assert.notEqual(labelFailure.status, 0);
    assert.match(labelFailure.stderr, /bd label add NEW-1 failed/);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.queuePath, 'utf8')), queue);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('concurrent epic-plan-apply and prepare-slot preserve all queue ids', async () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-EMPTY', 'epic-concurrent');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, JSON.stringify({ version: 2, pending: ['NEW-1'], active: [], completed: [], skipped: [] }));
    const prepareScript = path.join(campaignDir, 'prepare-slot.mjs');
    const env = { ...process.env, BD_CALLS_FILE: fx.calls };
    const [applied, prepared] = await Promise.all([
      runChild(process.execPath, [applyScript, configPath, 'NEW-2'], { cwd: fx.dir, env, windowsHide: true }),
      runChild(process.execPath, [prepareScript, configPath, '0'], { cwd: fx.dir, env, windowsHide: true }),
    ]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(prepared.status, 0, prepared.stderr);
    const queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
    assert.deepEqual(queue.pending, ['NEW-2']);
    assert.deepEqual(queue.active, ['NEW-1']);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('epic-plan-commit restores issues bytes and staged index after pre-commit failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-plan-commit-'));
  try {
    fs.mkdirSync(path.join(dir, '.beads'));
    fs.writeFileSync(path.join(dir, '.beads', 'issues.jsonl'), 'original\r\n');
    const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(git('init').status, 0);
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '\nbd.mjs\nconfig.json\nqueue.json.lock/\n');
    git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bd.mjs\nconfig.json\nqueue.json.lock/\n');
    fs.writeFileSync(path.join(dir, 'tracked'), 'base');
    git('add', 'tracked', '.gitignore', '.beads/issues.jsonl'); git('commit', '-m', 'base');
    fs.writeFileSync(path.join(dir, '.beads', 'issues.jsonl'), 'staged-before\n');
    git('add', '.beads/issues.jsonl');
    const indexPath = path.join(dir, '.git', 'index');
    const index = fs.readFileSync(indexPath);
    const issuesPath = path.join(dir, '.beads', 'issues.jsonl');
    const issues = fs.readFileSync(issuesPath);
    const bd = path.join(dir, 'bd.mjs');
    fs.writeFileSync(bd, 'import fs from "node:fs"; fs.writeFileSync(".beads/issues.jsonl", "exported");');
    fs.writeFileSync(path.join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const config = path.join(dir, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ repo: dir, queuePath: path.join(dir, 'queue.json'), bdBin: `node ${bd}`, epicId: 'E' }));
    const result = spawnSync(process.execPath, [path.join(campaignDir, 'epic-plan-commit.mjs'), config], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /git commit failed/);
    assert.deepEqual(fs.readFileSync(issuesPath), issues);
    assert.deepEqual(fs.readFileSync(indexPath), index);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('epic-plan-commit reports and preserves a commit followed by failing post-commit hook', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-plan-commit-post-'));
  try {
    fs.mkdirSync(path.join(dir, '.beads'));
    fs.writeFileSync(path.join(dir, '.beads', 'issues.jsonl'), 'old\n');
    const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(git('init').status, 0);
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '\nbd.mjs\nconfig.json\nqueue.json.lock/\n');
    git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bd.mjs\nconfig.json\nqueue.json.lock/\n');
    git('add', '.gitignore', '.beads/issues.jsonl'); git('commit', '-m', 'base');
    const bd = path.join(dir, 'bd.mjs');
    fs.writeFileSync(bd, 'import fs from "node:fs"; fs.writeFileSync(".beads/issues.jsonl", "new\\n");');
    fs.writeFileSync(path.join(dir, '.git', 'hooks', 'post-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const config = path.join(dir, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ repo: dir, queuePath: path.join(dir, 'queue.json'), bdBin: `node ${bd}` }));
    const result = spawnSync(process.execPath, [path.join(campaignDir, 'epic-plan-commit.mjs'), config], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.match(git('log', '-1', '--format=%s').stdout, /chore\(bd\): commit epic planner output/);
    assert.equal(fs.readFileSync(path.join(dir, '.beads', 'issues.jsonl'), 'utf8'), 'new\n');
    assert.equal(git('status', '--porcelain').stdout, '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('epic-plan-apply does not enqueue ids when the planner needs a lead decision', () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-EMPTY', 'epic-needs-lead');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const configPath = flow.args.configPath.default;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, `${JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] })}\n`);
    const run = spawnSync(process.execPath, [applyScript, configPath, JSON.stringify({ action: 'needsLeadDecision', createdIds: ['NEW-1'] })], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.queuePath, 'utf8')).pending, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.epicPlanApplyPath, 'utf8')).applied, []);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('epic-plan-apply appends only eligible unique ids to the queue', () => {
  const fx = fixture();
  try {
    const { result, out } = generate(fx, 'E-EMPTY', 'epic-apply');
    assert.equal(result.status, 0, result.stderr);
    const flow = JSON.parse(fs.readFileSync(out, 'utf8'));
    const config = JSON.parse(fs.readFileSync(flow.args.configPath.default, 'utf8'));
    fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
    fs.writeFileSync(config.queuePath, `${JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] })}\n`);
    const run = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'NEW-1,NEW-2,NEW-1'], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(run.status, 0, run.stderr);
    const queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
    assert.deepEqual(queue.pending, ['NEW-1', 'NEW-2']);
    const appliedCalls = fs.readFileSync(fx.calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(appliedCalls.filter((args) => args[0] === 'label').map((args) => args.slice(1)), [
      ['add', 'NEW-1', 'tf-queued'], ['add', 'NEW-2', 'tf-queued'],
    ]);
    for (const id of ['NEW-1', 'NEW-2']) {
      const show = appliedCalls.find((args) => args[0] === 'show' && args[1] === id);
      assert.ok(show, `${id} was validated as a direct epic child`);
    }
    const artifact = JSON.parse(fs.readFileSync(config.epicPlanApplyPath, 'utf8'));
    assert.deepEqual(artifact.applied, ['NEW-1', 'NEW-2']);
    fs.writeFileSync(config.queuePath, `${JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] })}\n`);
    const jsonIds = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, JSON.stringify({ action: 'ready', createdIds: ['NEW-1', 'NEW-2'] })], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(jsonIds.status, 0, jsonIds.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.queuePath, 'utf8')).pending, ['NEW-1', 'NEW-2']);
    const second = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'NEW-1'], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(config.queuePath, 'utf8')).pending, ['NEW-1', 'NEW-2']);
    const bad = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'BAD-1'], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, BD_CALLS_FILE: fx.calls },
    });
    assert.equal(bad.status, 0, bad.stderr);
    const badQueue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
    assert.ok(badQueue.skipped.some((row) => row.id === 'BAD-1' && row.reason === 'not an eligible open epic child'));
    const orphan = spawnSync(process.execPath, [applyScript, flow.args.configPath.default, 'ORPHAN-1'], {
      cwd: fx.dir, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(orphan.status, 0, orphan.stderr);
    const linkedQueue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
    assert.ok(!linkedQueue.pending.includes('ORPHAN-1'));
    assert.ok(linkedQueue.skipped.some((row) => row.id === 'ORPHAN-1' && row.reason === 'not an eligible open epic child'));
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
