import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const specScript = fileURLToPath(new URL('../docs/plans/taskflow-pilot/campaign/plan-spec.mjs', import.meta.url));
const applyScript = fileURLToPath(new URL('../docs/plans/taskflow-pilot/campaign/plan-apply.mjs', import.meta.url));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'docs', 'x.mjs'), '');
  const originalFile = path.join(dir, 'original.md');
  fs.writeFileSync(originalFile, 'Files: docs/x.mjs\nAcceptance: old scope');
  const draft = path.join(dir, 'draft.json');
  fs.writeFileSync(draft, JSON.stringify({
    analysis: 'docs/x.mjs owns the parser',
    criteria: [{ criterion: 'bad marker rejected', check: 'node --test tests/parser.test.mjs' }],
    tests: ['node --test tests/parser.test.mjs'],
    risks: [],
    amendment: { filesHint: 'docs/x.mjs,tests/parser.test.mjs', acceptance: 'Implement the validator' },
  }));
  const shim = path.join(dir, 'br-shim.mjs');
  fs.writeFileSync(shim, [
    "import fs from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args[0] === 'show') process.stdout.write(JSON.stringify([{id: 'T', description: fs.readFileSync(process.env.PLAN_APPLY_ORIGINAL_FILE, 'utf8')}]));",
    "if (args[0] === 'update') fs.writeFileSync(process.env.PLAN_APPLY_BODY_OUT, fs.readFileSync(args[args.indexOf('--description-file') + 1], 'utf8'));",
  ].join('\n'));
  return { dir, originalFile, draft, shim, canonical: path.join(dir, 'plan.json'), bodyOut: path.join(dir, 'body.md') };
}

function runSpec(fx, draft) {
  // Same contract as the shell handoff in SKILL.md: validator stdout becomes the canonical plan
  // file. Invoke node directly so the test does not depend on a shell's redirection/mv behavior.
  const result = spawnSync(process.execPath, [specScript, fx.dir, draft, fx.originalFile], {
    encoding: 'utf8', timeout: 120000,
  });
  if (result.status === 0) fs.writeFileSync(fx.canonical, result.stdout);
  return result;
}

function runApply(fx, env = process.env) {
  return spawnSync(process.execPath, [applyScript, fx.dir, 'T', fx.canonical], {
    encoding: 'utf8', timeout: 120000,
    env: {
      ...env,
      TF_MVP_BR_BIN: `"${process.execPath}" "${fx.shim}"`,
      PLAN_APPLY_ORIGINAL_FILE: fx.originalFile,
      PLAN_APPLY_BODY_OUT: fx.bodyOut,
    },
  });
}

test('documented plan-spec to plan-apply sequence succeeds with the canonical file', (t) => {
  const fx = fixture(t);
  const spec = runSpec(fx, fx.draft);
  assert.equal(spec.status, 0, spec.stderr);
  assert.equal(JSON.parse(fs.readFileSync(fx.canonical, 'utf8')).sha256.length, 64);
  const applied = runApply(fx);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /PLAN APPLY OK/);
  assert.match(fs.readFileSync(fx.bodyOut, 'utf8'), /Files: docs\/x\.mjs,tests\/parser\.test\.mjs/);
});

test('a failed validator leaves the previous canonical plan untouched', (t) => {
  const fx = fixture(t);
  assert.equal(runSpec(fx, fx.draft).status, 0);
  const before = fs.readFileSync(fx.canonical, 'utf8');
  const badDraft = path.join(fx.dir, 'bad.json');
  fs.writeFileSync(badDraft, JSON.stringify({
    analysis: 'bad', criteria: [{ criterion: 'x', check: 'y' }], tests: [], risks: [],
    amendment: { filesHint: 'docs/x.mjs', acceptance: 'run br show after timeout' },
  }));
  const failed = runSpec(fx, badDraft);
  assert.notEqual(failed.status, 0);
  assert.equal(fs.readFileSync(fx.canonical, 'utf8'), before);
  assert.notEqual(JSON.parse(before).sha256, undefined);
});
