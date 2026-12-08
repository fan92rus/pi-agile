import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aggregate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts/cycle-aggregate.mjs');

function run(cwd, cycle, blockers) {
  return spawnSync(process.execPath, [aggregate], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      TF_MVP_WORKTREE_CWD: cwd,
      TF_MVP_CYCLE: String(cycle),
      TF_MVP_MAX_CYCLES: '10',
      TF_MVP_REVIEW_CORRECTNESS_JSON: JSON.stringify({ verdict: 'fail', blockers }),
      TF_MVP_REVIEW_GUARDRAILS_JSON: JSON.stringify({ verdict: 'pass', blockers: [] }),
    },
  });
}

function history(cwd, cycle, blockers) {
  const dir = path.join(cwd, '.taskflow-mvp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `blockers-cycle-${cycle}.json`), JSON.stringify({
    cycle,
    blockers: blockers.map((item) => `[-correctness] ${item}`),
  }));
}

test('two reworded findings about the same conflict stop the loop and name the first cycle', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-semantic-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  history(cwd, 1, ['guardrail rule forbids the br show probe in acceptance']);
  history(cwd, 2, ['acceptance still requires br show and the guardrail forbids it']);
  const result = run(cwd, 3, ['requirements conflict: br show acceptance contradicts the guardrail rule']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.done, true);
  assert.match(output.needsAttention, /same reviewer blocker repeated with different wording/);
  assert.match(output.needsAttention, /first seen cycle 1/);
  assert.match(JSON.parse(fs.readFileSync(path.join(cwd, '.taskflow-mvp/blockers-cycle-3.json'), 'utf8')).needsAttention,
    /same reviewer blocker repeated with different wording/);
});

test('genuinely different findings in consecutive cycles do not trigger the semantic stop', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-semantic-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  history(cwd, 1, ['queue parse fails with a truncated file']);
  history(cwd, 2, ['prepare-commit-msg hook exits nonzero']);
  const result = run(cwd, 3, ['epic description is silently truncated at 4000 chars']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.done, false);
  assert.equal(output.needsAttention, null);
});
