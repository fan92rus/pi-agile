// Artifact-first work-review verdict (fix-blocked-after-green-root-defect-nested-run-export-gap):
// the engine's global gateBlocked latch skips persist-verdict when work-review blocks, so the
// reviewer itself must write <issueCwd>/.taskflow-mvp/gate-verdict.json in-turn — the verdict
// survives unparsed stdout without any fork change. persist-verdict stays the pass-path binder
// with its fail-open contract; phase ids, order and edges do not move.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flow = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'), 'utf8'));
const phases = flow.phases;
const phase = (id) => phases.find((entry) => entry.id === id);

test('work-review writes its verdict artifact in-turn on both outcomes', () => {
  const workReview = phase('work-review');
  assert.ok(workReview, 'work-review phase exists');
  assert.match(workReview.task, /\.taskflow-mvp\/gate-verdict\.json/, 'work-review must write the gate-verdict artifact during its turn');
  assert.match(workReview.task, /in BOTH outcomes|both outcomes/i, 'the artifact write is required on the pass path as well as the block path');
  assert.match(workReview.task, /verdict.*blockers/s, 'the artifact carries the verdict object (verdict + blockers)');
});

test('work-review writes the verdict through the ctx surface, not native write', () => {
  const workReview = phase('work-review');
  assert.ok(workReview.tools.includes('ctx_write'), 'the artifact write uses ctx_write (owner decision 2026-12-15: ctx-only agent surface)');
  assert.ok(!workReview.tools.includes('write'), 'native write is gone from the agent surface');
  assert.deepEqual(workReview.expect.required, ['verdict', 'blockers'], 'the stdout output contract is unchanged');
});

test('persist-verdict remains the pass-path binder bound to work-review only', () => {
  const ids = phases.map((entry) => entry.id);
  const idx = ids.indexOf('work-review');
  assert.ok(idx >= 0 && ids[idx + 1] === 'persist-verdict', 'persist-verdict still sits immediately after work-review');
  const persist = phase('persist-verdict');
  assert.deepEqual(persist.dependsOn, ['work-review'], 'no new edge added to the binder');
  assert.ok(persist.run.includes('TF_MVP_VERDICT_JSON={steps.work-review.json}'), 'the {steps.work-review.json} binding is unchanged');
});

test('flow structure is untouched by the prompt edit', () => {
  assert.deepEqual(phases.map((entry) => entry.id), ['plan-author', 'plan-review', 'work-author', 'work-gates', 'work-review', 'persist-verdict', 'final'], 'phase ids and order unchanged');
  assert.deepEqual(phase('work-review').dependsOn, ['work-author', 'work-gates'], 'work-review edges unchanged');
});