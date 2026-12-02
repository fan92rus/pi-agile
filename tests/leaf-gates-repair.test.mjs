import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gatesScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'gates.mjs');
const flowPath = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'flow.json');
const failingCommand = `node -e "process.stderr.write('fixture failed'); process.exit(1)"`;

function runGates(cwd, mode, testCommand = failingCommand) {
  return spawnSync(process.execPath, [gatesScript, mode], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_WORKTREE_CWD: cwd,
      // gates.mjs (like diff/merge/snapshot) refuses an empty hint: the leaf must always declare its
      // field, so a missing hint is a harness bug, never a pass-through.
      TF_MVP_FILES_HINT: 'gate-fixture.mjs',
      TF_MVP_TEST_COMMAND: testCommand,
      TF_MVP_TEST_LOCK: path.join(cwd, 'suite.lock'),
      TF_MVP_TEST_LOCK_WAIT_MS: '1000',
    },
  });
}

function fixture() {
  const cwd = fs.mkdtempSync(path.join(repoRoot, '.leaf-gates-repair-'));
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true });
  assert.equal(head.status, 0, head.stderr);
  const dir = path.join(cwd, '.taskflow-mvp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'base-sha.txt'), `${head.stdout.trim()}\n`);
  return cwd;
}

function runGateFlow(cwd, repair) {
  const flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
  const byId = Object.fromEntries(flow.phases.map((phase) => [phase.id, phase]));
  const visited = [];
  const command = 'node gate-fixture.mjs';
  const runGatePhase = (id) => {
    const phase = byId[id];
    const commandIndex = phase.run.findIndex((part) => part === 'gates');
    assert.notEqual(commandIndex, -1, `${id} must invoke the gates phase runner`);
    const mode = phase.run[commandIndex + 1];
    const result = runGates(cwd, mode, command);
    visited.push(id);
    return result;
  };

  const first = runGatePhase('gates');
  assert.equal(first.status, 0, first.stderr);
  const gateStatus = JSON.parse(first.stdout);
  const repairPhase = byId['gates-repair'];
  assert.ok(repairPhase.task.includes('.taskflow-mvp/gates.log'));
  assert.ok(repairPhase.task.includes('{steps.gates.json}.'));
  assert.ok(repairPhase.task.includes('{args.maxCycles}'));
  const blocker = fs.readFileSync(path.join(cwd, '.taskflow-mvp', 'gates.log'), 'utf8');
  if (gateStatus.needsRepair) repair({ phase: repairPhase, blocker, cwd });
  visited.push('gates-repair');

  const retry = runGatePhase('gates-retry');
  assert.deepEqual(byId['gates-retry'].dependsOn, ['gates', 'gates-repair']);
  assert.deepEqual(byId['planning-context'].dependsOn, ['gates-retry']);
  assert.ok(byId['merge-gate'].run.includes('TF_MVP_GATES_OUTPUT={steps.gates-retry.output}'));
  return { first, gateStatus, retry, blocker, visited };
}

test('a failing gate invokes the repair phase with gates.log before retry; only unrepaired failures terminate', () => {
  const cwd = fixture();
  try {
    fs.writeFileSync(path.join(cwd, 'gate-fixture.mjs'), "import fs from 'node:fs'; if (fs.readFileSync('gate-state.txt', 'utf8').trim() !== 'pass') { console.error('fixture failed'); process.exitCode = 1; }\n");
    fs.writeFileSync(path.join(cwd, 'gate-state.txt'), 'fail\n');
    const repaired = runGateFlow(cwd, ({ phase, blocker }) => {
      assert.match(blocker, /GATES FAIL: tests failed/);
      assert.match(phase.task, /use it as blocker input/);
      fs.writeFileSync(path.join(cwd, 'gate-state.txt'), 'pass\n');
    });
    assert.equal(repaired.gateStatus.needsRepair, true);
    assert.deepEqual(repaired.visited, ['gates', 'gates-repair', 'gates-retry']);
    assert.equal(repaired.retry.status, 0, repaired.retry.stderr);
    assert.match(repaired.retry.stdout, /GATES OK/);

    const unrepairedCwd = fixture();
    try {
      fs.writeFileSync(path.join(unrepairedCwd, 'gate-fixture.mjs'), "import fs from 'node:fs'; if (fs.readFileSync('gate-state.txt', 'utf8').trim() !== 'pass') { console.error('fixture failed'); process.exitCode = 1; }\n");
      fs.writeFileSync(path.join(unrepairedCwd, 'gate-state.txt'), 'fail\n');
      const unrepaired = runGateFlow(unrepairedCwd, ({ blocker }) => {
        assert.match(blocker, /GATES FAIL: tests failed/);
      });
      assert.equal(unrepaired.gateStatus.needsRepair, true);
      assert.equal(unrepaired.retry.status, 1);
      assert.match(unrepaired.retry.stderr, /GATES FAIL: tests still fail after repair/);
    } finally {
      fs.rmSync(unrepairedCwd, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
