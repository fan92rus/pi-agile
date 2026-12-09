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
  assert.equal(result.sha256, '6eca06d8be9edb6d0596b1c673b59274166524c3232fe0f7fe4ffe8958a97a14');
});

test('validatePlanSpec accepts an empty filesHint when the plan derives scope from the issue', (t) => {
  const repo = repoFixture(t);
  const result = validatePlanSpec({
    plan: plan({ amendment: { filesHint: '', acceptance: 'Derive files from call graph' } }),
    repo,
    original: 'Acceptance: old text',
  });
  assert.equal(result.filesHint, '');
  assert.equal(result.acceptance, 'Derive files from call graph');
  assert.equal(result.amendment.changed, true);
});

test('validatePlanSpec rejects unverifiable criteria checks with their index', (t) => {
  const repo = repoFixture(t);
  for (const check of [
    'ok', 'looks good', 'verify manually',
    'node --test tests/parser.test.mjs ; verify manually',
    'node --test\nverify manually',
    'npm run test:unit && br close x',
  ]) {
    assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [{ criterion: 'x', check }] }), repo }),
      /criteria\[0\]\.check/);
  }
});

test('validatePlanSpec accepts supported runnable commands and in-range path line checks', (t) => {
  const repo = repoFixture(t);
  fs.writeFileSync(path.join(repo, 'docs', 'x.mjs'), 'one\ntwo\n');
  for (const check of ['node --test tests/parser.test.mjs', 'npm run test:unit', 'docs/x.mjs:2']) {
    assert.doesNotThrow(() => validatePlanSpec({ plan: plan({ criteria: [{ criterion: 'x', check }] }), repo }));
  }
});

test('validatePlanSpec rejects path line checks for missing files and out-of-range lines', (t) => {
  const repo = repoFixture(t);
  for (const check of ['docs/missing.mjs:1', 'docs/x.mjs:2']) {
    assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [{ criterion: 'x', check }] }), repo }),
      /criteria\[0\]\.check/);
  }
});

test('validatePlanSpec rejects symlink scope escaping the repository', (t) => {
  const repo = repoFixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-spec-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'secret.mjs'), '');
  fs.symlinkSync(outside, path.join(repo, 'external'), 'dir');
  assert.throws(() => validatePlanSpec({ plan: plan({ amendment: { filesHint: 'external/secret.mjs', acceptance: 'ok' } }), repo }),
    /path escapes repo/);
});

test('validatePlanSpec canonicalizes an in-repository symlink scope', (t) => {
  const repo = repoFixture(t);
  fs.mkdirSync(path.join(repo, 'docs', 'real'));
  fs.writeFileSync(path.join(repo, 'docs', 'real', 'inside.mjs'), '');
  fs.symlinkSync(path.join(repo, 'docs', 'real'), path.join(repo, 'docs', 'alias'), 'dir');
  const result = validatePlanSpec({ plan: plan({ amendment: { filesHint: 'docs/alias/inside.mjs', acceptance: 'ok' } }), repo });
  assert.equal(result.filesHint, 'docs/real/inside.mjs');
});

test('validatePlanSpec refuses an installed hot path in the proposed filesHint', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', acceptance: 'ok' } }),
    repo,
  }), /installed hot-path scope .*merge\.mjs/);
});

test('validatePlanSpec refuses acceptance that requires a br command', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/x.mjs', acceptance: 'run br show after timeout' } }),
    repo,
  }), /guardrail rule \(1\)/);
});

test('validatePlanSpec refuses empty or malformed criteria', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [] }), repo }), /criteria is empty/);
  assert.throws(() => validatePlanSpec({ plan: plan({ criteria: [{ criterion: 'x' }] }), repo }), /criteria\[0\]/);
});

test('validatePlanSpec rejects traversal into forbidden and hot-path directories', (t) => {
  const repo = repoFixture(t);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/../.beads/issues.jsonl', acceptance: 'ok' } }), repo,
  }), /forbidden path/);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', acceptance: 'ok' } }), repo,
  }), /installed hot-path scope/);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'C:/tmp/x.mjs', acceptance: 'ok' } }), repo,
  }), /absolute or escaping path/);
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: '/tmp/x.mjs', acceptance: 'ok' } }), repo,
  }), /absolute or escaping path/);
});

test('validatePlanSpec rejects duplicate field markers in the original body', (t) => {
  const repo = repoFixture(t);
  const original = 'Files: docs/x.mjs\nФайлы: docs/y.mjs\nAcceptance: old scope';
  assert.throws(() => validatePlanSpec({ plan: plan(), repo, original }), /original: duplicate Files/);
});

test('installedHotPathScope resolves traversal before matching', () => {
  assert.equal(installedHotPathScope('docs/../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs'),
    'docs/../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs');
  assert.equal(installedHotPathScope('C:/tmp/x.mjs'), null);
});

test('installedHotPathScope is shared with the launch-time guard', () => {
  assert.equal(installedHotPathScope('docs/plans/taskflow-pilot/mvp/scripts/merge.mjs'),
    'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs');
  assert.equal(installedHotPathScope('tests/foo.test.mjs'), null);
});

test('validatePlanSpec preserves the on-disk register of filesHint on win32', (t) => {
  if (process.platform !== 'win32') return t.skip('requires a case-insensitive filesystem');
  const repo = repoFixture(t);
  fs.writeFileSync(path.join(repo, 'docs', 'CAMPAIGN.md'), '');
  const result = validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/campaign.md', acceptance: 'ok' } }),
    repo,
    original: 'Files: docs/campaign.md\nAcceptance: old',
  });
  assert.equal(result.filesHint, 'docs/CAMPAIGN.md');
  assert.throws(() => validatePlanSpec({
    plan: plan({ amendment: { filesHint: 'docs/campaign.md,../outside.mjs', acceptance: 'ok' } }),
    repo,
  }), /absolute or escaping path/);
});
