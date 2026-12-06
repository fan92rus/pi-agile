import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.resolve(repo, 'docs/plans/taskflow-pilot/mvp/scripts/merge-gate.mjs');
function run(cwd, finalCycle) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  assert.equal(head.status, 0, head.stderr);
  fs.mkdirSync(path.join(cwd, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.taskflow-mvp/reviewed-sha.txt'), head.stdout.trim());
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', env: { ...process.env,
    TF_MVP_REPO: repo, TF_MVP_BRANCH: 'HEAD', TF_MVP_WORKTREE_CWD: cwd, TF_MVP_GATES_OUTPUT: 'GATES OK',
    TF_MVP_RECHECK_OUTPUT: 'RECHECK OK (no diff)', TF_MVP_FINAL_CYCLE_JSON: JSON.stringify(finalCycle) } });
}
test('merge gate diagnoses parked owner-blocked results and still rejects ordinary blockers', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-owner-blocked-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const parked = run(cwd, { done: true, parked: true, blockers: [], artifacts: ['golden.vec'], needsAttention: 'parked: owner-blocked artifacts required: golden.vec' });
  assert.notEqual(parked.status, 0);
  assert.match(parked.stderr, /parked on owner-blocked artifacts: golden.vec/);
  const ordinary = run(cwd, { done: true, blockers: ['ordinary blocker'], artifacts: [], needsAttention: null });
  assert.notEqual(ordinary.status, 0);
  assert.match(ordinary.stderr, /final blockers remain: ordinary blocker/);
});
