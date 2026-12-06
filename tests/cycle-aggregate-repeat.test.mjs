import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aggregate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts/cycle-aggregate.mjs');
const blocker = 'impossible requirement';

function run(cwd, cycle, blockers = [blocker], max = 10) {
  return spawnSync(process.execPath, [aggregate], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      TF_MVP_WORKTREE_CWD: cwd,
      TF_MVP_CYCLE: String(cycle),
      TF_MVP_MAX_CYCLES: String(max),
      TF_MVP_REVIEW_CORRECTNESS_JSON: JSON.stringify({ verdict: blockers.length ? 'fail' : 'pass', blockers }),
      TF_MVP_REVIEW_GUARDRAILS_JSON: JSON.stringify({ verdict: 'pass', blockers: [] }),
    },
  });
}

function history(cwd, cycle, blockers) {
  const dir = path.join(cwd, '.taskflow-mvp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `blockers-cycle-${cycle}.json`), JSON.stringify({
    cycle,
    blockers: blockers.map((item) => item.startsWith('[-') ? item : `[-correctness] ${item}`),
  }));
}

test('three consecutive unchanged blocker cycles stop and name first-seen cycle', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-repeat-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  history(cwd, 1, [blocker]);
  const secondCycle = run(cwd, 2);
  assert.equal(secondCycle.status, 0, secondCycle.stderr);
  assert.equal(JSON.parse(secondCycle.stdout).done, false);
  const result = run(cwd, 3);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.done, true);
  assert.match(output.needsAttention, /unchanged reviewer blocker repeated/);
  assert.match(output.needsAttention, /first seen cycle 1/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, '.taskflow-mvp/blockers-cycle-3.json'), 'utf8')).needsAttention, output.needsAttention);
});

test('changing blockers, absent history, and malformed history do not trigger repeat stop', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-repeat-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  history(cwd, 1, ['old blocker']);
  history(cwd, 2, ['different blocker']);
  let result = run(cwd, 3, [blocker], 4);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).done, false);
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/blockers-cycle-2.json'), JSON.stringify({
    cycle: 2,
    blockers: [`[-correctness] ${blocker}`, 17],
  }));
  result = run(cwd, 3, [blocker], 4);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).done, false);
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/blockers-cycle-2.json'), '{broken');
  result = run(cwd, 3, [blocker], 4);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).done, false);
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/blockers-cycle-3.json'), '{broken');
  result = run(cwd, 4, [blocker], 4);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).done, true);
  assert.match(JSON.parse(result.stdout).needsAttention, /final review still blocked after 4 cycles/);
});
