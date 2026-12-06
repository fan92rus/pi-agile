import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mvp = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp');
const cycleResult = path.join(mvp, 'scripts', 'cycle-result.mjs');

function runCycle(aggregate, fix) {
  return spawnSync(process.execPath, [cycleResult], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      TF_MVP_CYCLE_AGGREGATE_JSON: JSON.stringify(aggregate),
      TF_MVP_FIX_JSON: JSON.stringify(fix),
    },
  });
}

test('blocked first cycle and successful fix in cycle two produce valid repeat outputs', () => {
  const first = runCycle({
    cycle: 1,
    done: false,
    blockers: ['[-correctness] regression found'],
    reviewedDir: '.taskflow-mvp/snapshots/cycle-1',
    blockersFile: '.taskflow-mvp/blockers-cycle-2.json',
  }, {
    summary: 'fixed regression',
    filesChanged: ['src/example.mjs'],
    decisions: [],
  });
  assert.equal(first.status, 0, first.stderr);
  const firstResult = JSON.parse(first.stdout);
  assert.equal(firstResult.done, false);
  assert.equal(firstResult.cycle, '2');
  assert.equal(firstResult.fixSummary, 'fixed regression');

  const second = runCycle({
    cycle: 2,
    done: true,
    blockers: [],
    reviewedDir: '.taskflow-mvp/snapshots/cycle-2',
    blockersFile: '.taskflow-mvp/blockers-cycle-3.json',
  }, {
    summary: 'no changes required',
    filesChanged: [],
    decisions: [],
  });
  assert.equal(second.status, 0, second.stderr);
  const secondResult = JSON.parse(second.stdout);
  assert.equal(secondResult.done, true);
  assert.equal(secondResult.cycle, '3');
  assert.equal(secondResult.fixSummary, 'no changes required');
});

test('invalid cycle aggregate fails with a named cycle-result phase error', () => {
  const result = runCycle({ cycle: 2, blockers: [] }, {
    summary: 'fixed regression',
    filesChanged: [],
    decisions: [],
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CYCLE RESULT FAIL: cycle-aggregate returned no boolean done status/);
});

test('agent phases in both leaf templates have no engine JSON output contract', () => {
  for (const file of ['flow.json', 'final-cycle.json']) {
    const def = JSON.parse(fs.readFileSync(path.join(mvp, file), 'utf8'));
    for (const phase of def.phases.filter((item) => item.type === 'agent')) {
      assert.equal(phase.output, undefined, `${file}:${phase.id} output`);
      assert.equal(phase.expect, undefined, `${file}:${phase.id} expect`);
    }
  }
  const def = JSON.parse(fs.readFileSync(path.join(mvp, 'final-cycle.json'), 'utf8'));
  assert.equal(def.phases.find((phase) => phase.id === 'cycle-result').final, true);
});
