import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts/cycle-aggregate.mjs');
function execute(cwd, blockers) {
  const env = { ...process.env, TF_MVP_WORKTREE_CWD: cwd, TF_MVP_CYCLE: '1', TF_MVP_MAX_CYCLES: '4',
    TF_MVP_REVIEW_CORRECTNESS_JSON: JSON.stringify({ verdict: 'fail', blockers }),
    TF_MVP_REVIEW_GUARDRAILS_JSON: JSON.stringify({ verdict: 'pass', blockers: [] }) };
  return spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
}
function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-owner-blocked-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, '.taskflow-mvp'));
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/owner-blocked.json'), JSON.stringify([{ artifact: 'golden.vec', criterion: 'vectors' }]));
  return cwd;
}
test('owner-blocked matching excludes unrelated longer filenames and checks later occurrences', (t) => {
  const cwd = setup(t);
  const result = execute(cwd, ['golden.vector generator broken', 'prefixgolden.vec absent; missing golden.vec']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.blockers, ['[-correctness] golden.vector generator broken']);
  assert.equal(output.parked, false);
});
test('all-owner-blocked results park with named artifact dependencies', (t) => {
  const cwd = setup(t);
  const result = execute(cwd, ['prefixgolden.vec absent; missing golden.vec']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.parked, true);
  assert.equal(output.done, true);
  assert.deepEqual(output.blockers, []);
  assert.deepEqual(output.artifacts, ['golden.vec']);
  assert.match(output.needsAttention, /golden\.vec/);
});
