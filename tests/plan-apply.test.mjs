import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validatePlanSpec } from '../docs/plans/taskflow-pilot/campaign/plan-spec.mjs';
import { applyPlan, buildAmendedDescription } from '../docs/plans/taskflow-pilot/campaign/plan-apply.mjs';

function fixture(t, { amendedFiles = 'docs/x.mjs,tests/parser.test.mjs', amendedAcceptance = 'Implement the validator', original = 'Discovered-from T-other\n\nFiles: docs/x.mjs\nAcceptance: old scope\n\nRationale stays verbatim.', bodyOriginal = original } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-apply-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'docs', 'x.mjs'), '');
  const originalFile = path.join(dir, 'original.md');
  fs.writeFileSync(originalFile, bodyOriginal);
  const shim = path.join(dir, 'br-shim.mjs');
  fs.writeFileSync(shim, [
    "import fs from 'node:fs';",
    "const log = process.env.PLAN_APPLY_LOG;",
    "const args = process.argv.slice(2);",
    "fs.appendFileSync(log, JSON.stringify(args) + '\\n');",
    "if (args[0] === 'show') process.stdout.write(JSON.stringify([{id: 'T', description: fs.readFileSync(process.env.PLAN_APPLY_ORIGINAL_FILE, 'utf8')}]));",
    "if (args[0] === 'update') fs.writeFileSync(process.env.PLAN_APPLY_BODY_OUT, fs.readFileSync(args[args.indexOf('--description-file') + 1], 'utf8'));",
  ].join('\n'));
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(log, '');
  const bodyOut = path.join(dir, 'body.md');
  process.env.TF_MVP_BR_BIN = `"${process.execPath}" "${shim}"`;
  process.env.PLAN_APPLY_LOG = log;
  process.env.PLAN_APPLY_ORIGINAL_FILE = originalFile;
  process.env.PLAN_APPLY_BODY_OUT = bodyOut;
  const plan = validatePlanSpec({
    plan: {
      analysis: 'Only docs/x.mjs owns the parser.',
      criteria: [{ criterion: 'bad marker rejected', check: 'node --test tests/parser.test.mjs' }],
      tests: ['node --test tests/parser.test.mjs'],
      risks: [],
      amendment: { filesHint: amendedFiles, acceptance: amendedAcceptance },
    },
    repo: dir,
    original,
  });
  const planFile = path.join(dir, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify(plan));
  return { dir, log, bodyOut, original, plan, planFile };
}

const calls = (log) => fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);

test('applyPlan replaces only the two fields and preserves the rest of the br body', (t) => {
  const fx = fixture(t);
  const result = applyPlan({ repo: fx.dir, leafId: 'T', planFile: fx.planFile });
  assert.deepEqual(result, { applied: true, filesHint: fx.plan.filesHint, acceptance: fx.plan.acceptance });
  const body = fs.readFileSync(fx.bodyOut, 'utf8');
  assert.match(body, /^Discovered-from T-other/m);
  assert.match(body, /Files: docs\/x\.mjs,tests\/parser\.test\.mjs/);
  assert.match(body, /Acceptance: Implement the validator/);
  assert.match(body, /Rationale stays verbatim\./);
  assert.equal(calls(fx.log).at(-1)[0], 'update');
});

test('applyPlan is a no-op when the amendment changes nothing', (t) => {
  const fx = fixture(t, { amendedFiles: 'docs/x.mjs', amendedAcceptance: 'old scope' });
  const result = applyPlan({ repo: fx.dir, leafId: 'T', planFile: fx.planFile });
  assert.deepEqual(result, { applied: false, reason: 'no-op' });
  assert.deepEqual(calls(fx.log).map((call) => call[0]), ['show']);
});

test('applyPlan refuses a tampered sha256 before any br write', (t) => {
  const fx = fixture(t);
  const tampered = { ...fx.plan, sha256: '0'.repeat(64) };
  const file = path.join(fx.dir, 'tampered.json');
  fs.writeFileSync(file, JSON.stringify(tampered));
  assert.throws(() => applyPlan({ repo: fx.dir, leafId: 'T', planFile: file }), /sha256 mismatch/);
  assert.deepEqual(calls(fx.log).map((call) => call[0]), ['show']);
});

test('buildAmendedDescription preserves CRLF line endings', () => {
  const body = buildAmendedDescription(
    'Intro\r\nFiles: a.mjs\r\nAcceptance: old\r\nTail',
    { filesHint: 'b.mjs', acceptance: 'new' });
  assert.match(body, /^Intro\r\nFiles: b\.mjs\r\nAcceptance: new\r\nTail$/);
});

test('applyPlan refuses a body whose duplicate field markers survive the amendment', (t) => {
  const fx = fixture(t, {
    bodyOriginal: 'Files: docs/x.mjs\nФайлы: docs/y.mjs\nAcceptance: old scope',
    amendedFiles: 'docs/x.mjs',
    amendedAcceptance: 'old scope',
  });
  assert.throws(() => applyPlan({ repo: fx.dir, leafId: 'T', planFile: fx.planFile }), /duplicate Files/);
  assert.deepEqual(calls(fx.log).map((call) => call[0]), ['show']);
});

test('buildAmendedDescription writes the canonical on-disk register into the br body', () => {
  const body = buildAmendedDescription(
    'Files: docs/campaign.md\nAcceptance: old',
    { filesHint: 'docs/CAMPAIGN.md', acceptance: 'new' });
  assert.match(body, /^Files: docs\/CAMPAIGN\.md\nAcceptance: new$/);
});

test('buildAmendedDescription accepts an absent Files field but still requires Acceptance', () => {
  const body = buildAmendedDescription('Intro\nAcceptance: old\nTail', {
    filesHint: '', acceptance: 'do it',
  });
  assert.equal(body, 'Intro\nAcceptance: do it\nTail');
  assert.throws(() => buildAmendedDescription('Intro\nFiles: a.mjs\nTail', {
    filesHint: '', acceptance: 'do it',
  }), /no acceptance field/);
});

 test('applyPlan supports a leaf whose plan derives the file scope from the issue', (t) => {
  const fx = fixture(t, {
    amendedFiles: '',
    amendedAcceptance: 'derive files from the issue',
    original: 'Discovered-from T-other\n\nAcceptance: old scope\n\nRationale stays verbatim.',
  });
  const result = applyPlan({ repo: fx.dir, leafId: 'T', planFile: fx.planFile });
  assert.deepEqual(result, { applied: true, filesHint: '', acceptance: 'derive files from the issue' });
  const body = fs.readFileSync(fx.bodyOut, 'utf8');
  assert.match(body, /^Discovered-from T-other/);
  assert.doesNotMatch(body, /^Files:/m);
  assert.match(body, /Acceptance: derive files from the issue/);
  assert.match(body, /Rationale stays verbatim\./);
});
