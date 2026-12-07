import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validatePlanSpec } from '../docs/plans/taskflow-pilot/campaign/plan-spec.mjs';
import { installedHotPathScope } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/installed-hot-path.mjs';

function repoFixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-spec-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.mkdirSync(path.join(repo, 'tests'));
  fs.writeFileSync(path.join(repo, 'docs', 'x.mjs'), '');
  return repo;
}

const plan = (overrides = {}) => ({
  analysis: 'Only docs/x.mjs owns the parser; callers stay unchanged.',
  criteria: [{ criterion: 'parser rejects a bad marker', check: 'node --test tests/parser.test.mjs' }],
  filesHint: 'docs/x.mjs',
  tests: ['node --test tests/parser.test.mjs'],
  risks: [],
  amendment: { filesHint: 'docs/x.mjs,tests/parser.test.mjs', acceptance: 'Implement the validator' },
  ...overrides,
});

test('validatePlanSpec accepts a justified new file and returns a canonical sha256', (t) => {
  const repo = repoFixture(t);
  const result = validatePlanSpec({ plan: plan(), repo, original: 'Files: docs/x.mjs\nAcceptance: old text' });
  assert.equal(result.filesHint, 'docs/x.mjs,tests/parser.test.mjs');
  assert.equal(result.acceptance, 'Implement the validator');
  assert.equal(result.amendment.changed, true);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
});

test('validatePlanSpec refuses an installed hot path in the proposed filesHint', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', acceptance: 'ok' } }),
    repo,
  }), /installed hot-path scope .*merge\.mjs/);
});

test('validatePlanSpec refuses acceptance that requires a bd command', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/x.mjs', acceptance: 'run bd show after timeout' } }),
    repo,
  }), /guardrail rule \(1\)/);
});

test('validatePlanSpec refuses empty or malformed criteria', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [] }), repo }), /criteria is empty/);
  assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [{ criterion: 'x' }] }), repo }), /criteria\[0\]/);
});

test('installedHotPathScope is shared with the launch-time guard', () => {
  assert.equal(installedHotPathScope('docs/plans/taskflow-pilot/mvp/scripts/merge.mjs'),
    'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs');
  assert.equal(installedHotPathScope('tests/foo.test.mjs'), null);
});
