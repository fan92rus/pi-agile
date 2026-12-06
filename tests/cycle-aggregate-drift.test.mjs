import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aggregate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts/cycle-aggregate.mjs');
function run(cwd, cycle, blockers, guardrails = []) {
  const env = { ...process.env, TF_MVP_WORKTREE_CWD: cwd, TF_MVP_CYCLE: String(cycle), TF_MVP_MAX_CYCLES: '10',
    TF_MVP_REVIEW_CORRECTNESS_JSON: JSON.stringify({ verdict: blockers.length ? 'fail' : 'pass', blockers }),
    TF_MVP_REVIEW_GUARDRAILS_JSON: JSON.stringify({ verdict: guardrails.length ? 'fail' : 'pass', blockers: guardrails }) };
  return spawnSync(process.execPath, [aggregate], { cwd, env, encoding: 'utf8' });
}
function sandbox(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-drift-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}
const item = (description, evidence = 'src/a.js:12', acceptanceItem = 'A1') => ({ description, evidence, acceptanceItem });
function result(cwd, cycle, blockers) {
  const proc = run(cwd, cycle, blockers);
  assert.equal(proc.status, 0, proc.stderr);
  return JSON.parse(proc.stdout);
}

test('structured blockers without evidence or criterion are demoted to minor findings', (t) => {
  const cwd = sandbox(t);
  const output = result(cwd, 1, [{ description: 'weak finding', evidence: 'no location' }]);
  assert.deepEqual(output.blockers, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, '.taskflow-mvp/minor-findings-cycle-1.json'), 'utf8')), [{ description: 'weak finding', evidence: 'no location' }]);
});

test('legacy strings remain blockers and exact repeats still stop', (t) => {
  const cwd = sandbox(t);
  result(cwd, 1, ['legacy problem']);
  result(cwd, 2, ['legacy problem']);
  const output = result(cwd, 3, ['legacy problem']);
  assert.equal(output.done, true);
  assert.match(output.needsAttention, /unchanged reviewer blocker repeated/);
});

test('same-scope distinct blockers warn at cycle four and stop at cycle five', (t) => {
  const cwd = sandbox(t);
  for (let cycle = 1; cycle <= 3; cycle += 1) result(cwd, cycle, [item(`issue ${cycle}`)]);
  const fourth = result(cwd, 4, [item('issue 4')]);
  assert.equal(fourth.done, false);
  assert.match(fourth.needsAttention, /src\/a.js.*first seen cycle 1/);
  const fifth = result(cwd, 5, [item('issue 5')]);
  assert.equal(fifth.done, true);
  assert.match(fifth.needsAttention, /src\/a.js.*first seen cycle 1/);
});

test('owner-blocked drift cannot stop while a fixable blocker remains', (t) => {
  const cwd = sandbox(t);
  fs.mkdirSync(path.join(cwd, '.taskflow-mvp'));
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/owner-blocked.json'), JSON.stringify([{ artifact: 'held.bin' }]));
  for (let cycle = 1; cycle <= 4; cycle += 1) {
    result(cwd, cycle, [item(`held.bin issue ${cycle}`)]);
  }
  const fifth = result(cwd, 5, [item('held.bin issue 5'), 'unrelated fixable blocker']);
  assert.equal(fifth.done, false);
});

test('owner-blocked history is excluded when matching fixable drift scopes', (t) => {
  const cwd = sandbox(t);
  fs.mkdirSync(path.join(cwd, '.taskflow-mvp'));
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/owner-blocked.json'), JSON.stringify([{ artifact: 'held.bin' }]));
  for (let cycle = 1; cycle <= 4; cycle += 1) {
    result(cwd, cycle, [item(`held.bin issue ${cycle}`, 'src/scope.js:20'), item(`other ${cycle}`, 'src/other.js:8')]);
  }
  const fifth = result(cwd, 5, [item('new fixable issue', 'src/scope.js:20'), 'separate fixable blocker']);
  assert.equal(fifth.done, false);
});

test('later unchanged scope still stops when an earlier scope has new evidence', (t) => {
  const cwd = sandbox(t);
  for (let cycle = 1; cycle <= 4; cycle += 1) {
    result(cwd, cycle, [item(`first issue ${cycle}`, 'src/a.js:10') , item(`later issue ${cycle}`, 'src/b.js:20')]);
  }
  const fifth = result(cwd, 5, [item('first issue 5', 'src/a.js:11'), item('later issue 5', 'src/b.js:20')]);
  assert.equal(fifth.done, true);
  assert.match(fifth.needsAttention, /src\/b.js/);
});

test('named deterministic gate and concrete regression exceptions are accepted', (t) => {
  const cwd = sandbox(t);
  const output = result(cwd, 1, [
    { description: 'gate failed', evidence: 'tests/a.test.js:8', deterministicGate: 'npm test' },
    { description: 'regression', evidence: 'src/a.js:9', concreteRegression: 'introduced by reviewed diff' },
  ]);
  assert.equal(output.blockers.length, 2);
});

test('changing source or new evidence prevents same-scope drift stop', (t) => {
  const sourceCwd = sandbox(t);
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    result(sourceCwd, cycle, [item(`issue ${cycle}`, 'src/a.js:12', cycle === 2 ? 'A2' : 'A1')]);
  }
  assert.equal(result(sourceCwd, 4, [item('issue 4')]).needsAttention, null);

  const evidenceCwd = sandbox(t);
  for (let cycle = 1; cycle <= 4; cycle += 1) result(evidenceCwd, cycle, [item(`issue ${cycle}`)]);
  const fifth = result(evidenceCwd, 5, [item('issue 5', 'src/a.js:13')]);
  assert.equal(fifth.done, false);
  assert.match(fifth.needsAttention, /same-scope blocker drift/);
});

test('healthy run remains done without attention', (t) => {
  const output = result(sandbox(t), 1, []);
  assert.equal(output.done, true);
  assert.equal(output.needsAttention, null);
});
