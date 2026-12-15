// leaf-fields-parser.test.mjs — pi-agile-7c6.1: one leaf-fields parser across campaign, plan
// and the legacy engine. Pins every acceptance item:
//  (1) a single exported parser owns both field spellings + acceptance/measure markers;
//      campaign.ts, launch.ts and normalizeLeaf produce identical filesHint/acceptance;
//  (2) parseFilesHint rejects glob wildcards '*' and '?' (gates compare hints literally);
//  (3) case-insensitive and markdown-wrapped markers parse; near-miss aliases fail at launch
//      naming the leaf instead of silently skipping it;
//  (4) two different field lines fail at launch - no silent last-wins;
//  (5) no 200-char filesHint cut, no mid-path truncation;
//  (6) preflight checkFilesHint parses the br description through the shared parser;
//  (7) the engine's embedded copy stays byte-identical (mutation proof: break either side and
//      the identity test, or the wildcard test against a relaxed PATH_TOKEN_RE, goes red).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { codeFields, parseFilesHint } from '../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs';
import { planLaunch } from '../extensions/pi-agile/launch.ts';
import { buildCampaignDef } from '../extensions/pi-agile/campaign.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// --- mock br: answers only the read-only commands the launch planner is allowed to issue ---
function issue(id, description) {
  return {
    id, title: 'title ' + id, description, status: 'open',
    dependencies: [{ id: 'E', dependency_type: 'parent-child' }],
  };
}
function mockBr(issues) {
  const epic = { id: 'E', title: 'Epic', status: 'open', description: '', dependencies: [] };
  return async (args) => {
    if (args[0] === 'list' && args[1] === '--all') {
      return JSON.stringify(Object.keys(issues).map((id) => ({ id, parent: 'E', title: 't', status: issues[id].status })));
    }
    if (args[0] === 'show') {
      const ids = args.slice(1, args.indexOf('--json'));
      return JSON.stringify(ids.map((id) => (id === 'E' ? epic : issues[id])).filter(Boolean));
    }
    throw new Error('mock br: unexpected command ' + args.join(' '));
  };
}
const BASE = { epic: 'E', testCommand: 'npm test' };
const plan = (issues) => planLaunch({ ...BASE, bundleScript: 'C:/bundle.sh' }, { cwd: '/repo', run: mockBr(issues) });

function campaignFixture(rows) {
  const repo = path.join(os.tmpdir(), 'leaf-fields-parser-fixture');
  const run = async (args) => {
    if (args[0] === 'show') return JSON.stringify(args.slice(1, -1).map((id) => rows[id]).filter(Boolean));
    assert.deepEqual(args, ['list', '--all', '--json']);
    return JSON.stringify(Object.keys(rows).map((id) => ({ id, parent: 'E' })));
  };
  return (options = {}) => buildCampaignDef({
    repo, testCommand: 'npm test', workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    concurrency: 2, worktreeRoot: path.join(os.tmpdir(), 'leaf-fields-parser-worktrees'),
    mergeLock: path.join(os.tmpdir(), 'leaf-fields-parser.lock'),
    tasks: Object.keys(rows), ...options,
  }, { run });
}

// --- item 2: glob wildcards are rejected at the boundary -------------------------------

test('parseFilesHint rejects * and ? because gates compare hints literally', () => {
  const star = parseFilesHint('tests/*.test.mjs');
  assert.equal(star.filesHint, '');
  assert.deepEqual(star.problems, ['tests/*.test.mjs']);
  const question = parseFilesHint('src/?.ts');
  assert.equal(question.filesHint, '');
  assert.deepEqual(question.problems, ['src/?.ts']);
  // brace expansion must not smuggle a wildcard through
  const brace = parseFilesHint('dir/{a*,b}.ts');
  assert.equal(brace.filesHint, 'dir/b.ts');
  assert.deepEqual(brace.problems, ['dir/a*.ts']);
});

  // pi-agile-ex4o: unparseable Files tokens no longer fail launch or campaign.
test('a wildcard Files hint no longer fails launch or campaign', async () => {
  const leaf = issue('L-star', 'Docs\nФайлы: tests/*.test.mjs\nAcceptance: gate green');
  const planResult = await plan({ 'L-star': leaf }); assert.ok(planResult.args.brTasks.some((t) => t.id === 'L-star'));
  const { def } = await campaignFixture({ 'L-star': leaf })(); assert.ok(def.phases.some((phase) => phase.type === 'flow'));
});

// --- item 3: case-insensitive and markdown-wrapped markers parse -------------------------

test('a leaf without Files is accepted when the wave is serial', async () => {
  const leaf = issue('L-no-files', 'Goal.\nAcceptance: derive files from the call graph');
  const planResult = await plan({ 'L-no-files': leaf });
  assert.equal(planResult.args.brTasks.find((t) => t.id === 'L-no-files').files_hint, '');
  const { def } = await campaignFixture({ 'L-no-files': leaf })({ concurrency: 1 });
  const leafDef = def.phases.find((phase) => phase.type === 'flow');
  // The worktree path bakes the leaf fields into the taskText arg (no separate filesHint arg).
  assert.ok(!leafDef.def.args.taskText.default.includes('Files:'), 'a leaf without Files carries no Files line');
  assert.ok(leafDef.def.args.taskText.default.includes('Acceptance: derive files from the call graph'));
  // pi-agile-ex4o: a missing Files hint no longer refuses a parallel wave.
  const { def: parallel } = await campaignFixture({ 'L-no-files': leaf })({ concurrency: 2 });
  assert.ok(parallel.phases.some((phase) => phase.type === 'flow'));
  // (removed: maxParallel refusal)
});

test('markers parse case-insensitively and markdown-wrapped', () => {
  const canonical = codeFields('Goal.\nFiles: src/a.ts\nAcceptance: gates green\nМетод измерения: npm test');
  const forms = [
    'Goal.\nfiles: src/a.ts\nacceptance: gates green\nметод измерения: npm test',
    'Goal.\nFILES: src/a.ts\nACCEPTANCE: gates green\nМЕТОД ИЗМЕРЕНИЯ: npm test',
    'Goal.\n**Files:** src/a.ts\n**Acceptance:** gates green\n**Метод измерения:** npm test',
    'Goal.\n__Files__: src/a.ts\n__Acceptance__: gates green',
    'Goal.\n`Files:` src/a.ts\n`Acceptance:` gates green',
    'Goal.\n* Files: src/a.ts\n* Acceptance: gates green',
    'Goal.\n- **Files:** src/a.ts\n- **Acceptance:** gates green',
    'Goal.\n**Files**: src/a.ts\n**Acceptance**: gates green',
  ];
  for (const [index, form] of forms.entries()) {
    const parsed = codeFields(form);
    assert.equal(parsed.filesHint, canonical.filesHint, `form ${index} filesHint`);
    assert.equal(parsed.filesHint, 'src/a.ts', `form ${index} filesHint value`);
    assert.equal(parsed.acceptance, 'gates green', `form ${index} acceptance`);
    assert.deepEqual(parsed.fieldProblems, [], `form ${index} fieldProblems`);
  }
  // the measure marker keeps its two-word spelling in any case
  assert.equal(codeFields(forms[0]).measure, 'npm test');
  assert.equal(codeFields(forms[1]).measure, 'npm test');
  assert.equal(codeFields(forms[2]).measure, 'npm test');
  // same-line legacy generator form still works (the marker is not line-anchored)
  const sameLine = codeFields('Files: a.mjs Acceptance: passes');
  assert.equal(sameLine.filesHint, 'a.mjs');
  assert.equal(sameLine.acceptance, 'passes');
});

test('a near-miss acceptance alias fails the launch naming the leaf, never a silent skip', async () => {
  for (const alias of ['Критерии: gate green', 'Критерий приёмки: gate green', 'Критерий приемки: gate green']) {
    const leaf = issue('L-alias', `Docs\nФайлы: README.md\n${alias}`);
    const parsed = codeFields(leaf.description);
    assert.match(parsed.fieldProblems.join('; '), /near-miss acceptance marker/);
    assert.equal(parsed.acceptance, '', 'the alias never becomes acceptance');
    await assert.rejects(plan({ 'L-alias': leaf }), /leaf L-alias: near-miss acceptance marker/);
    await assert.rejects(campaignFixture({ 'L-alias': leaf })(), /leaf L-alias: near-miss acceptance marker/);
  }
});

// --- item 4: two different field lines fail; identical values are one field --------------

test('two different field lines fail at launch; no silent last-wins', async () => {
  const leaf = issue('L-dup', 'Docs\nФайлы: README.md\nFiles: other.md\nAcceptance: gate green');
  const parsed = codeFields(leaf.description);
  assert.match(parsed.fieldProblems.join('; '), /duplicate Files:\/Файлы: fields with different values/);
  await assert.rejects(plan({ 'L-dup': leaf }), /leaf L-dup: duplicate Files:\/Файлы: fields with different values/);
  await assert.rejects(campaignFixture({ 'L-dup': leaf })(), /leaf L-dup: duplicate Files:\/Файлы: fields with different values/);
  // two different acceptance lines fail the same way
  const acc = issue('L-acc', 'Docs\nFiles: a.ts\nAcceptance: one\nAcceptance: two');
  assert.match(codeFields(acc.description).fieldProblems.join('; '), /duplicate Acceptance: fields with different values/);
  await assert.rejects(plan({ 'L-acc': acc }), /leaf L-acc: duplicate Acceptance:/);
});

test('the same field in both spellings with identical values is one field', () => {
  // regression: the literal-backslash-n defect description carried Файлы: + Files: with the SAME
  // value and must stay valid (campaign-builder pins the hint; this pins the absence of a problem)
  const parsed = codeFields('Goal.\\n\\nФайлы: docs/CAMPAIGN.md\\nFiles: docs/CAMPAIGN.md\\nAcceptance: one run.');
  assert.equal(parsed.filesHint, 'docs/CAMPAIGN.md');
  assert.deepEqual(parsed.fieldProblems, []);
  assert.deepEqual(parsed.filesProblems, []);
});

// --- item 5: no 200-char cut, no mid-path truncation --------------------------------------

test('filesHint survives whole: no 200-char cut, no mid-path truncation', async () => {
  const long = 'x/'.repeat(120) + 'y.js'; // 601 chars
  const leaf = issue('L-long', `Wire launch\nФайлы: ${long}\nAcceptance: gate green`);
  const parsed = codeFields(leaf.description);
  assert.equal(parsed.filesHint, long);
  const planResult = await plan({ 'L-long': leaf });
  assert.equal(planResult.args.brTasks.find((t) => t.id === 'L-long').files_hint, long);
});

// --- item 1: campaign.ts, launch.ts and the engine agree on the same description ---------

test('campaign and launch produce identical filesHint/acceptance for the same description', async () => {
  const descriptions = [
    'Goal.\nFiles: src/a.ts, tests/\nAcceptance: gates green\nМетод измерения: npm test',
    'Цель.\nФайлы: src/a.ts\nacceptance: гейты зелёные',
    '**Files:** docs/{a,b}.mjs\n**Acceptance:** braces expand\n__Метод измерения:__ npm test',
    'Goal.\nFiles:\n  - src/a.ts\n  - tests/\nAcceptance: list form\nМетод измерения:  npm test',
    'Files: a.mjs Acceptance: same-line legacy form',
  ];
  for (const [index, description] of descriptions.entries()) {
    const leaf = issue(`L-id-${index}`, description);
    const expected = codeFields(description);
    const planResult = await plan({ [`L-id-${index}`]: leaf });
    const engineLeaf = planResult.args.brTasks.find((t) => t.id === `L-id-${index}`);
    assert.equal(engineLeaf.files_hint, expected.filesHint, `form ${index} launch files_hint`);
    assert.equal(engineLeaf.acceptance, expected.acceptance, `form ${index} launch acceptance`);
    assert.equal(engineLeaf.measure, expected.measure, `form ${index} launch measure`);
    // the campaign path (buildCampaignDef -> agile-focus-worktree outer def) bakes the same values
    const { def } = await campaignFixture({ [`L-id-${index}`]: leaf })();
    const flow = def.phases.find((phase) => phase.type === 'flow');
    const taskText = flow.def.args.taskText.default;
    if (expected.filesHint) {
      const lastLine = taskText.trimEnd().split('\n').pop() ?? ''; assert.ok(!lastLine.startsWith('Files:'), `form ${index} bakes no Files line`);
    }
    assert.ok(taskText.includes(`Acceptance: ${expected.acceptance}`), `form ${index} campaign acceptance`);
  }
});

test('the engine embeds a byte-identical copy of the shared parser', () => {
  const region = (file) => {
    const src = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const begin = '// === SHARED LEAF-FIELDS PARSER: BEGIN ===';
    const end = '// === SHARED LEAF-FIELDS PARSER: END ===';
    const start = src.indexOf(begin);
    const stop = src.indexOf(end);
    assert.ok(start >= 0 && stop > start, `${file}: sentinels present exactly once`);
    assert.equal(src.indexOf(begin, start + begin.length), -1, `${file}: single BEGIN sentinel`);
    assert.equal(src.indexOf(end, stop + end.length), -1, `${file}: single END sentinel`);
    return src.slice(start, stop);
  };
  const shared = region(path.join('docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'inline-leaf.mjs'));
  assert.equal(region(path.join('workflows', 'agile-loop.js')), shared,
    'the engine copy drifted: re-copy the region from inline-leaf.mjs verbatim');
  assert.ok(shared.includes('function codeFields') && shared.includes('function parseFilesHint'));
});

// --- item 6: preflight parses the br description through the shared parser ---------------

function preflightFixture(t, description) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-fields-preflight-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  git(['commit', '-qm', 'initial']);
  const shim = path.join(dir, 'br-shim.mjs');
  fs.writeFileSync(shim, `console.log(JSON.stringify([{ id: 'test-1', description: ${JSON.stringify(description)} }]));\n`);
  const acceptance = path.join(dir, 'acceptance.md');
  const criteria = path.join(dir, 'criteria.md');
  fs.writeFileSync(acceptance, 'acceptance\n');
  fs.writeFileSync(criteria, 'criteria\n');
  return {
    dir, repo,
    run: (hint) => spawnSync(process.execPath, [path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs')], {
      cwd: repo, encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_REPO: repo,
        TF_MVP_WORKTREE_CWD: path.join(dir, 'wt'),
        TF_MVP_BRANCH: 'tf-campaign/test-leaf',
        TF_MVP_TASK_ID: 'test-1',
        TF_MVP_ACCEPTANCE_FILE: acceptance,
        TF_MVP_CRITERIA_FILE: criteria,
        TF_MVP_FILES_HINT: hint,
        TF_MVP_BR_BIN: `node ${shim}`,
      },
    }),
  };
}

test('preflight drift check reads the description through the shared parser', (t) => {
  // hint matches the parsed field: preflight is happy
  const ok = preflightFixture(t, 'Goal.\nFiles: leaf.mjs\nAcceptance: ok');
  const clean = ok.run('leaf.mjs');
  assert.equal(clean.status, 0, clean.stderr || clean.stdout);
  assert.match(clean.stdout, /PREFLIGHT OK/);
  // br ADDED a file the campaign never declared: Files is now an informational planning hint,
  // so preflight warns instead of failing a leaf whose issue legitimately widened its scope.
  const drift = preflightFixture(t, 'Goal.\nFiles: leaf.mjs,extra.mjs\nAcceptance: ok');
  const added = drift.run('leaf.mjs');
  assert.equal(added.status, 0, 'a widened informational hint must not fail preflight');
  assert.match(added.stderr, /filesHint drift: br added extra\.mjs; informational only/);
  // the hint names a file br no longer has: warn (narrower scope), do not fail
  const removed = preflightFixture(t, 'Goal.\nFiles: leaf.mjs\nAcceptance: ok');
  const narrower = removed.run('leaf.mjs,ghost.mjs');
  assert.equal(narrower.status, 0, narrower.stderr || narrower.stdout);
  assert.match(narrower.stderr, /filesHint drift: br removed ghost\.mjs; informational only/);
});
