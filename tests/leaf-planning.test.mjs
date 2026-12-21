import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve('docs/plans/taskflow-pilot/mvp/scripts');

function shim(dir, calls, ready = [{ id: 'leaf-1', status: 'open', title: 'Leaf', description: 'Files: a.mjs Acceptance: works' }]) {
  const file = path.join(dir, 'br.mjs');
  fs.writeFileSync(file, [
    'import fs from "node:fs";',
    `const calls = ${JSON.stringify(calls)};`,
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(process.env.BR_CALLS_FILE || "calls.log", JSON.stringify(args) + "\\n");',
    `const ready = ${JSON.stringify(ready)};`,
    'const created = {id:"child-1"};',
    'process.stdout.write(JSON.stringify(args[0] === "ready" ? ready : created));',
    '',
  ].join('\n'));
  return `node ${file.replaceAll('\\', '/')}`;
}

test('no filesHint plumbing in the legacy flows (pi-agile-gnvm)', () => {
  for (const file of ['docs/plans/taskflow-pilot/mvp/flow.json', 'docs/plans/taskflow-pilot/mvp/final-cycle.json']) {
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('filesHint') && !raw.includes('FILES_HINT'), `${file} must not carry filesHint`);
    const flow = JSON.parse(raw);
    assert.equal('filesHint' in flow.args, false, `${file} args`);
  }
});

test('generated leaf passes planner wiring without mutating the current task', () => {
  const flow = JSON.parse(fs.readFileSync('docs/plans/taskflow-pilot/mvp/flow.json', 'utf8'));
  const context = flow.phases.find((phase) => phase.id === 'planning-context');
  const plan = flow.phases.find((phase) => phase.id === 'plan');
  assert.ok(context.run.includes('plan-backlog'));
  assert.deepEqual(plan.tools, ['read', 'grep', 'find', 'ls', 'bash']);
  assert.equal(plan.session.id, '{args.plannerSessionId}');
  assert.equal(plan.session.cleanup, 'run');
  assert.equal(plan.idempotent, false);
  for (const phase of flow.phases.filter((item) => item.type === 'agent')) {
    assert.equal(phase.output, undefined, `flow.json:${phase.id} output`);
    assert.equal(phase.expect, undefined, `flow.json:${phase.id} expect`);
  }
  const finalCycle = JSON.parse(fs.readFileSync(path.join(root, '..', 'final-cycle.json'), 'utf8'));
  for (const phase of finalCycle.phases.filter((item) => item.type === 'agent')) {
    assert.equal(phase.output, undefined, `final-cycle.json:${phase.id} output`);
    assert.equal(phase.expect, undefined, `final-cycle.json:${phase.id} expect`);
  }
  assert.match(plan.task, /ROUND DIGEST/);
  assert.match(plan.task, /queue/);
  assert.match(plan.task, /br create/);
  assert.match(plan.task, /br dep add/);
  assert.ok(!flow.phases.some((phase) => phase.id === 'plan-apply'));
  const diff = flow.phases.find((phase) => phase.id === 'diff');
  assert.ok(diff.dependsOn.includes('plan'));
  assert.ok(!fs.existsSync(path.join(root, 'plan-apply.mjs')));
  assert.ok(flow.args.plannerModel);
  assert.ok(flow.args.queueParent);
  assert.ok(flow.args.queuePath);
});

test('plan-backlog writes a read-only context artifact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-planning-backlog-'));
  try {
    const worktree = path.join(dir, 'worktree');
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
    const callsFile = path.join(dir, 'calls.log');
    const brBin = shim(dir, callsFile);
    const result = spawnSync(process.execPath, [path.join(root, 'plan-backlog.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_BR_BIN: brBin,
        TF_MVP_REPO: dir,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_TASK_ID: 'parent-1',
        BR_CALLS_FILE: callsFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    // pi-agile-y0x.4: the healthy-run stdout contract is exactly one JSON line; the boundary's
    // success line goes to stderr. Drop the log routing and this goes red.
    assert.equal(result.stdout, '{"count":1,"currentTaskId":"parent-1"}\n', 'the stdout contract is one JSON line');
    const context = JSON.parse(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'planning-context.json'), 'utf8'));
    assert.equal(context.currentTaskId, 'parent-1');
    assert.deepEqual(context.backlog.map((row) => row.id), ['leaf-1']);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(calls, [['ready', '--json']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('plan-backlog keeps the full description so acceptance criteria past 1200 chars stay visible', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-planning-backlog-full-'));
  try {
    const worktree = path.join(dir, 'worktree');
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
    const callsFile = path.join(dir, 'calls.log');
    const criterion = 'Acceptance: the criterion past character 1200 stays verbatim.';
    const description = `Files: a.mjs\n${'filler '.repeat(300)}\n${criterion}`;
    assert.ok(description.indexOf(criterion) > 1200, 'test fixture: the criterion must sit past the old 1200-char cut');
    const brBin = shim(dir, callsFile, [{ id: 'leaf-long', status: 'open', title: 'Long leaf', description }]);
    const result = spawnSync(process.execPath, [path.join(root, 'plan-backlog.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_BR_BIN: brBin,
        TF_MVP_REPO: dir,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_TASK_ID: 'parent-1',
        BR_CALLS_FILE: callsFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const context = JSON.parse(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'planning-context.json'), 'utf8'));
    assert.deepEqual(context.backlog.map((row) => row.id), ['leaf-long']);
    // Full text, verbatim: no silent slice, and the late criterion survives into the planner context.
    assert.equal(context.backlog[0].description, description);
    assert.ok(context.backlog[0].description.includes(criterion));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('planner contract includes campaign queue effects and round context', () => {
  const flow = JSON.parse(fs.readFileSync('docs/plans/taskflow-pilot/mvp/flow.json', 'utf8'));
  const plan = flow.phases.find((phase) => phase.id === 'plan');
  assert.match(plan.task, /append.*queue|queue.*append/i);
  assert.match(plan.task, /ROUND DIGEST/);
  assert.deepEqual(plan.supervisor, { target: 'parent', timeoutMs: 600000 });
  assert.match(plan.task, /contact_supervisor/);
  assert.match(plan.task, /need_decision/);
  assert.ok(flow.args.plannerSessionId);
  assert.ok(flow.args.roundDigest);
});
