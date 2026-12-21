import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { assertHotPathExports, assertRelativeGateCommand, buildCampaignDef, campaignWorktreeRoot, CAMPAIGN_LOCK_HOLD_CAP_MS, CAMPAIGN_LOCK_MARGIN_MS, CAMPAIGN_LOCK_WAIT_MS } from '../extensions/pi-agile/campaign.ts';
import { MAX_SCRIPT_TIMEOUT_MS } from 'taskflow-core/schema';
import * as inlineLeaf from '../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs';
import { writeCampaignReport } from '../docs/plans/taskflow-pilot/campaign/report.mjs';
import { clean } from './fixtures/agile-focus-worktree/index.mjs';
import { runPhase } from './fixtures/agile-focus-worktree/builder.mjs';

const runner = fileURLToPath(new URL('../docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs', import.meta.url));
const report = fileURLToPath(new URL('../docs/plans/taskflow-pilot/campaign/report.mjs', import.meta.url));
const dependency = (id, dependency_type = 'blocks') => ({ id, dependency_type });
const row = (id, fields = {}) => ({
  id, title: id, status: 'open', description: `Files: ${id}.ts\nAcceptance: implement ${id}`, ...fields,
});

function fixture(rows, children = {}, repo = path.join(os.tmpdir(), 'campaign-builder-fixture-repo')) {
  const calls = [];
  const run = async (args, cwd) => {
    assert.equal(path.resolve(cwd), path.resolve(repo));
    calls.push(args);
    if (args[0] === 'show') {
      assert.equal(args.at(-1), '--json');
      return JSON.stringify(rows.filter((item) => args.slice(1, -1).includes(item.id)));
    }
    assert.deepEqual(args, ['list', '--all', '--json']);
    const parentOf = new Map(Object.entries(children).flatMap(([parent, kids]) => kids.map((id) => [id, parent])));
    return JSON.stringify(rows.map((row) => ({ ...row, parent: parentOf.get(row.id) })));
  };
  return {
    calls,
    build: (selection, options = {}, runtime = {}) => buildCampaignDef({
      repo, testCommand: 'npm run gate', workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
      concurrency: 2, worktreeRoot: path.join(os.tmpdir(), 'campaign-builder-fixture-worktrees'), ...selection, ...options,
    }, { run, ...runtime }),
  };
}

const leaves = (def) => def.phases.filter((phase) => phase.type === 'flow');
const RESUME_DIFF = 'a'.repeat(64);

async function seedResume(worktree, { runId = 'run-1', base = 'abc12345', stamped = true } = {}) {
  const meta = path.join(worktree, '.taskflow-mvp');
  await fs.mkdir(meta, { recursive: true });
  await fs.writeFile(path.join(meta, 'base-sha.txt'), `${base}\n`);
  await fs.writeFile(path.join(meta, 'gates.log'), stamped ? `GATES RUN ${runId}\nGATES OK\n` : 'GATES OK\n');
  await fs.writeFile(path.join(meta, 'review-gate.json'), JSON.stringify(stamped
    ? { runId, initialPass: true, blockers: [] } : { initialPass: true, blockers: [] }));
  await fs.writeFile(path.join(meta, 'resume-checkpoint.json'), JSON.stringify(stamped
    ? { runId, baseSha: base, phase: 'gates', diffSha256: RESUME_DIFF }
    : { runId: 'other', baseSha: base, phase: 'gates', diffSha256: RESUME_DIFF }));
}

const phaseIds = (leaf) => leaf.def.phases.map((phase) => phase.id);
const phaseById = (leaf, id) => leaf.def.phases.find((phase) => phase.id === id);

test('the worktree path binds the campaign run id to leaf artifact phases and skips legacy resume', async () => {
  const worktreePhases = ['worktree-prepare', 'focus', 'merge-agent', 'focus-merge', 'br-owner', 'br-export', 'report', 'cleanup'];
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-runid-'));
  try {
    // A stamped checkpoint must NOT truncate the new path: resume is a legacy inline-leaf feature.
    await seedResume(path.join(root, 'T-a'));
    const fx = fixture([row('T-a', { description: 'Files: a.ts\nAcceptance: implement T-a' })]);
    const { def, notes } = await fx.build({ tasks: ['T-a'] }, { worktreeRoot: root }, { headSha: () => 'abc12345', diffSha256: () => RESUME_DIFF });
    const leaf = leaves(def)[0];
    assert.deepEqual(phaseIds(leaf), worktreePhases, 'all ten worktree phases remain even with a stamped checkpoint');
    assert.ok(!notes.some((note) => /resumed T-a/.test(note)), 'resume notes are not produced on the worktree path');
    // The campaign run id is bound to every artifact-writing phase and the failure hook, so
    // campaign-report finds each leaf's result.<tailRunId>.json.
    const runIdOf = (id) => (phaseById(leaf, id)?.run ?? []).find((entry) => entry.startsWith('TF_MVP_RUN_ID='));
    for (const id of ['worktree-prepare', 'report', 'br-export', 'cleanup']) {
      assert.match(runIdOf(id) ?? '', /^TF_MVP_RUN_ID=[a-f0-9]{32}$/, `${id} binds the campaign run id`);
    }
    // Run mxouwlgs: five concurrent npm installs serialized on the cache lock and the engine
    // default 600 s cap killed a healthy prepare; the phase needs an explicit cap above it.
    assert.equal(phaseById(leaf, 'worktree-prepare')?.timeout, 1800000, 'worktree-prepare carries an explicit 30-minute cap above the engine default');
    const hook = leaf.def.hooks?.onFail?.[0];
    assert.ok(hook?.run.some((entry) => /^TF_MVP_RUN_ID=[a-f0-9]{32}$/.test(entry)), 'the failure hook binds the campaign run id');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('epic selects open code leaves in dependency order and wires only blocking edges', async () => {
  const fx = fixture([
    row('E'),
    row('T-later', { dependencies: [dependency('T-first'), dependency('T-closed'), dependency('T-independent', 'related')] }),
    row('T-closed', { status: 'closed' }),
    row('T-no-acceptance', { description: 'Files: a.ts' }),
    row('T-no-files', { description: 'Files: nofiles.ts\nAcceptance: test it' }),
    row('T-independent'),
    row('T-first', { description: 'Файлы: a.ts; b.ts. Acceptance: npm test' }),
    row('T-parent'), row('T-grandchild'),
  ], { E: ['T-later', 'T-closed', 'T-no-acceptance', 'T-no-files', 'T-independent', 'T-first', 'T-parent'], 'T-parent': ['T-grandchild'] });

  const { def, leafIds, notes } = await fx.build({ epic: 'E' });
  assert.equal(def.concurrency, 2);
  assert.deepEqual(new Set(leafIds), new Set(['T-first', 'T-later', 'T-independent', 'T-no-files']));
  assert.ok(leafIds.indexOf('T-first') < leafIds.indexOf('T-later'));
  assert.deepEqual(leaves(def).map((phase) => phase.id), leafIds.map((id) => `leaf-${id}`));
  assert.deepEqual(leaves(def).find((phase) => phase.id === 'leaf-T-later').dependsOn, ['repo-setup-check', 'epic-prepare', 'leaf-T-first']);
  assert.ok(notes.some((note) => note.includes('T-no-acceptance')));
  assert.ok(!notes.some((note) => note.includes('T-no-files')));
});

test('campaign builds get distinct campaign run ids even under a frozen clock', async () => {
  const fx = fixture([row('T-a')]);
  const now = Date.now;
  Date.now = () => 1_700_000_000_000;
  try {
    const runIdOf = (def) => {
      const leaf = def.phases.find((phase) => phase.type === 'flow');
      const report = leaf.def.phases.find((phase) => phase.id === 'report');
      return (report.run ?? []).find((entry) => entry.startsWith('TF_MVP_RUN_ID='));
    };
    const a = await fx.build({ tasks: ['T-a'] });
    const b = await fx.build({ tasks: ['T-a'] });
    const idA = runIdOf(a.def);
    const idB = runIdOf(b.def);
    assert.match(idA ?? '', /^TF_MVP_RUN_ID=[a-f0-9]{32}$/);
    assert.notEqual(idA, idB);
  } finally {
    Date.now = now;
  }
});

test('agent phases in both leaf templates have no engine JSON output contract', async () => {
  for (const file of ['flow.json', 'final-cycle.json']) {
    const template = JSON.parse(await fs.readFile(
      fileURLToPath(new URL(`../docs/plans/taskflow-pilot/mvp/${file}`, import.meta.url)), 'utf8'));
    for (const phase of template.phases.filter((item) => item.type === 'agent')) {
      assert.equal(phase.output, undefined, `${file}:${phase.id} output`);
      assert.equal(phase.expect, undefined, `${file}:${phase.id} expect`);
    }
  }
});

test('the campaign leaf delegates review to the nested agile-focus flow, not inline reviewer phases', async () => {
  const fx = fixture([row('T-a')]);
  const { def } = await fx.build({ tasks: ['T-a'] });
  const leaf = leaves(def)[0];
  const focus = leaf.def.phases.find((phase) => phase.id === 'focus');
  assert.equal(focus.use, 'agile-focus', 'review is composed by reference, not inlined');
  assert.equal(focus.def, undefined, 'the nested flow carries no inline def on the campaign path');
  for (const id of ['review-correctness', 'review-guardrails', 'review-gate']) {
    assert.equal(leaf.def.phases.some((phase) => phase.id === id), false, `${id} is not an inline phase`);
  }
});

// pi-agile-ex4o: the Files:/filesHint mechanism is removed entirely — shared-state scope and
// missing-hint refusals no longer gate parallel waves; every wave builds and bakes no Files line.
test('Files:/filesHint scope no longer gates parallel waves', async () => {
  const cases = [
    ['T-vendor', 'Files: vendor/taskflow-core-1.0.0.tgz\nAcceptance: repack the tarball'],
    ['T-lock', 'Files: package-lock.json\nAcceptance: pin the lock'],
    ['T-parent-bare', 'Files: ..\nAcceptance: escape the worktree root'],
  ];
  for (const [id, description] of cases) {
    const fx = fixture([row(id, { description })]);
    const { def, leafIds } = await fx.build({ tasks: [id], concurrency: 2 });
    assert.deepEqual(leafIds, [id]);
    const taskText = leaves(def)[0].def.args.taskText.default;
    const lastLine = taskText.trimEnd().split('\n').pop() ?? '';
    assert.ok(!lastLine.startsWith('Files:'), `${id}: no Files line is baked as the last taskText segment`);
  }
});

// pi-agile-ex4o: junction-alias shared-state refusal is removed with the whole mechanism.
test('junction-alias leaves build without a shared-state refusal', async () => {
  const rows = () => [
    row('T-alias', { description: 'Files: deps-alias/shared.txt\nAcceptance: traverse the shared junction' }),
    row('T-new', { description: 'Files: deps-alias/new.txt\nAcceptance: create a file through the shared junction' }),
    row('T-normal'),
  ];
  const fx = fixture(rows());
  const { leafIds } = await fx.build({ tasks: ['T-alias', 'T-new', 'T-normal'], concurrency: 2 });
  assert.deepEqual(leafIds, ['T-alias', 'T-new', 'T-normal']);
});

test('explicit task ids are deduplicated and parents are not scheduled', async () => {
  const fx = fixture([row('T-a'), row('T-b'), row('T-parent')], { 'T-parent': ['T-b'] });
  const { leafIds } = await fx.build({ tasks: ['T-b', 'T-parent', 'T-b', 'T-a'] });
  assert.deepEqual(leafIds, ['T-b', 'T-a']);
  assert.deepEqual(fx.calls[0], ['show', 'T-b', 'T-parent', 'T-a', '--json']);
});

test('a blocking cycle errors with its member ids', async () => {
  const fx = fixture([
    row('T-a', { dependencies: [dependency('T-b')] }),
    row('T-b', { dependencies: [dependency('T-a')] }),
  ]);
  await assert.rejects(fx.build({ tasks: ['T-a', 'T-b'] }), /cycle.*T-a.*T-b.*T-a/i);
});

test('empty and all-ineligible epics are clear errors', async () => {
  const fx = fixture([row('E-empty'), row('E-ineligible'), row('T-invalid', { description: 'Files: a.ts' })], {
    'E-ineligible': ['T-invalid'],
  });
  for (const id of ['E-empty', 'E-ineligible']) {
    await assert.rejects(fx.build({ epic: id }), new RegExp(`${id}.*no eligible.*leaves`));
  }
});

test('builds trusted worktree leaf defs from plugin assets without writing files', async (t) => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'agile-worktree-campaign-'));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const fx = fixture([row('T-a'), row('T-b')], {}, repo);
  const { def } = await fx.build({ tasks: ['T-a', 'T-b'] }, { mergeModel: 'merge/a' });
  assert.deepEqual(await fs.readdir(repo), []);
  const [a, b] = leaves(def);
  assert.equal(a.id, 'leaf-T-a');
  assert.equal(b.id, 'leaf-T-b');
  assert.equal(a.defTrusted, true);
  assert.deepEqual(phaseIds(a), WORKTREE_PHASE_IDS);
  assert.equal(a.def.phases.find((phase) => phase.id === 'merge-agent').model, 'merge/a');
  assert.equal(b.def.phases.find((phase) => phase.id === 'merge-agent').model, 'merge/a');

  function inspect(flow) {
    for (const phase of flow.phases) {
      if (phase.type === 'flow') {
        // Only inline-def flow phases carry defTrusted; reference-composed flows (use) do not.
        if (phase.def) {
          assert.equal(phase.defTrusted, true);
          inspect(phase.def);
        }
      } else if (phase.type === 'script' && !['campaign-report', 'campaign-integration', 'campaign-guard', 'campaign-end-gate', 'repo-setup-check'].includes(phase.id)) {
        assert.equal(path.normalize(phase.run[1]), runner);
        const cwdArg = /^\{args\.(\w+)\}$/.exec(phase.cwd);
        if (cwdArg) {
          assert.ok(path.isAbsolute(String(flow.args?.[cwdArg[1]]?.default ?? '')), `arg ${cwdArg[1]} default is absolute`);
        } else {
          assert.ok(path.isAbsolute(phase.cwd), `script cwd is absolute or an arg template: ${phase.cwd}`);
        }
      }
    }
  }
  inspect(def);
  const reportPhase = def.phases.find((phase) => phase.id === 'campaign-report');
  assert.equal(path.normalize(reportPhase.run[1]), report);
  const integrationPhase = def.phases.find((phase) => phase.id === 'campaign-integration');
  assert.ok(integrationPhase, 'integration is its own phase, not a side effect of the report');
  const tailRunId = (phaseById(a, 'report').run ?? []).find((entry) => entry.startsWith('TF_MVP_RUN_ID=')).slice('TF_MVP_RUN_ID='.length);
  assert.ok(integrationPhase.run.includes(`TF_MVP_RUN_ID=${tailRunId}`), 'the integration artifact must be stamped with this campaign run id, not legacy');
  assert.deepEqual(integrationPhase.dependsOn, ['repo-setup-check', a.id, b.id]);
  assert.equal(integrationPhase.join, 'any', 'a failed leaf must not hide the integration result');
  const guardPhase = def.phases.find((phase) => phase.id === 'campaign-guard');
  assert.ok(guardPhase, 'the summary needs a dependency that always holds');
  assert.equal(reportPhase.join, 'any');
  assert.deepEqual(reportPhase.dependsOn, ['repo-setup-check', a.id, b.id, integrationPhase.id, 'campaign-end-gate', guardPhase.id]);
  // No hardcoded repo roots in ARGUMENT DEFAULTS, except the plugin-derived flowSource (the same
  // category as the runner/report script paths, which legitimately derive from the plugin location).
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const flowSourcePath = repoRoot.split(path.sep).join('/') + '/docs/plans/taskflow-pilot/agile-focus.json';
  const argObjects = [def.args ?? {}, ...leaves(def).map((phase) => phase.def.args ?? {})];
  const findLeak = (objects) => {
    let serialized = JSON.stringify(objects).replaceAll(flowSourcePath, '');
    // Plugin-derived scriptCwd default: exempt the COMPLETE serialized value (value-exact), never
    // the repo root as a prefix of another value — a suffixed root stays visible to the check.
    for (const args of objects) {
      const scriptCwd = args?.scriptCwd?.default;
      if (typeof scriptCwd === 'string' && scriptCwd.length > 0) {
        serialized = serialized.replaceAll(JSON.stringify(scriptCwd), '');
      }
    }
    return serialized.match(/D:\/Documents\/Repositories\/pi-agile|D:\/tmp\/tf-leaf-mvp-/);
  };
  assert.strictEqual(findLeak(argObjects), null, 'no hardcoded repo roots in argument defaults');
  // The main-repo bake shape (scriptCwd default = the hardcoded repo root) is the exact condition
  // that reddened the gate in the main-repo checkout: the plugin-derived scriptCwd default (the
  // D1 external-repo contract, extensions/pi-agile/campaign.ts:55-58) must be exempted there too.
  assert.strictEqual(findLeak([
    { flowSource: { default: flowSourcePath }, scriptCwd: { default: 'D:/Documents/Repositories/pi-agile' } },
    { scriptCwd: { default: 'D:/Documents/Repositories/pi-agile' } },
  ]), null, 'the plugin-derived scriptCwd default is exempted value-exactly in any checkout');
  // Teeth: the value-exact exemption must not blunt the check. Each leak shape is asserted
  // separately: the suffixed repo-root case fails under a bare-root prefix exemption (the root
  // would be stripped from the suffix too), so this assertion pins the value-exact form.
  assert.ok(findLeak([
    { scriptCwd: { default: 'D:/Documents/Repositories/pi-agile' } },
    { gateCommand: { default: 'D:/Documents/Repositories/pi-agile/npm run gate' } },
  ]), 'a suffixed repo-root default in a non-exempt argument must still be rejected');
  // The legacy tf-leaf-mvp workspace-path canary is untouched by the exemptions.
  assert.ok(findLeak([
    { scriptCwd: { default: 'D:/Documents/Repositories/pi-agile' } },
    { scratch: { default: 'D:/tmp/tf-leaf-mvp-42/work' } },
  ]), 'a tf-leaf-mvp workspace path must still be rejected');
});

test('the worktree leaf def carries no legacy inline-leaf phases', async (t) => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'agile-no-legacy-'));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const fx = fixture([row('T-a', { description: 'Files: a.ts\nAcceptance: implement T-a' })], {}, repo);
  const { def } = await fx.build({ tasks: ['T-a'] });
  const ids = leaves(def)[0].def.phases.map((phase) => phase.id);
  for (const legacy of ['prepare-packet', 'preflight', 'work', 'gates', 'gates-retry', 'recheck', 'merge-gate', 'merge', 'review-correctness', 'review-guardrails', 'review-gate', 'final-cycles']) {
    assert.equal(ids.includes(legacy), false, `${legacy} is not inlined on the worktree path`);
  }
});

// pi-agile-ex4o: no Files line is baked at all; escaped-newline descriptions must not leak
// literal \n sequences into the taskText Acceptance segment.
test('literal backslash-n in br descriptions does not leak into the baked taskText', async () => {
  const description = 'The gates path needs evidence.\\n\\nФайлы: docs/CAMPAIGN.md\\nFiles: docs/CAMPAIGN.md\\nAcceptance: one run is recorded where a gate goes red and the leaf merges.';
  const fx = fixture([row('T-a', { description })]);
  const { def } = await fx.build({ tasks: ['T-a'] });
  const taskText = leaves(def)[0].def.args.taskText.default;
  const lastLine = taskText.trimEnd().split('\n').pop() ?? '';
  assert.ok(!lastLine.startsWith('Files:'), 'no Files line is baked as the last segment');
  assert.match(taskText, /Acceptance: one run is recorded where a gate goes red and the leaf merges/);
});

// pi-agile-ex4o: brace-group normalization stays in codeFields for informational readers only;
// the campaign bakes no Files line.
test('Files: brace groups never reach the leaf taskText', async () => {
  const description = [
    'Implement a leaf.',
    'Files: docs/{preflight,merge-gate}.mjs,`tests/`; "extensions/other/index.ts"',
    'Acceptance: paths are literal and usable by gates',
  ].join('\n');
  const fx = fixture([row('T-brace', { description })]);
  const { def } = await fx.build({ tasks: ['T-brace'] });
  const taskText = leaves(def)[0].def.args.taskText.default;
  const lastLine = taskText.trimEnd().split('\n').pop() ?? '';
  assert.ok(!lastLine.startsWith('Files:') && !taskText.includes('docs/preflight.mjs'),
    'no normalized Files CSV is baked into the leaf taskText');
});

// pi-agile-ex4o: unparseable Files prose no longer fails the launch.
test('Files: prose that cannot be a path no longer fails the launch', async () => {
  const description = 'Files: extensions/pi-agile/{index,status}.ts + tests. Use the normal pipeline.\nAcceptance: still builds';
  const fx = fixture([row('T-prose', { description })]);
  const { leafIds } = await fx.build({ tasks: ['T-prose'] });
  assert.deepEqual(leafIds, ['T-prose']);
});

// pi-agile-ex4o: the installed-hot-path launch refusal is removed with the hint mechanism.
test('installed hot-path Files hints no longer refuse the launch', async () => {
  for (const p of [
    'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs',
    'extensions/pi-agile/campaign.ts',
  ]) {
    const fx = fixture([row('T-hot', { description: `Files: ${p}\nAcceptance: fix the pipeline` })]);
    const { leafIds } = await fx.build({ tasks: ['T-hot'] });
    assert.deepEqual(leafIds, ['T-hot'], `${p} must build without a hot-path refusal`);
  }
});

test('campaign generator hot path exports every symbol it uses', () => {
  assert.doesNotThrow(() => assertHotPathExports(inlineLeaf));
  for (const name of ['codeFields', 'guardrailConflict']) {
    assert.equal(typeof inlineLeaf[name], 'function', name);
  }
  assert.ok(inlineLeaf.safeId instanceof RegExp, 'safeId regex is present');
});

test('a stale hot-path export fails before br is read and names extension identity', async () => {
  const broken = { ...inlineLeaf, guardrailConflict: undefined };
  assert.throws(() => assertHotPathExports(broken), (error) =>
    /Cannot build campaign: hot-path export missing guardrailConflict/.test(error.message)
    && /extension path .+/.test(error.message)
    && /version .+/.test(error.message)
    && /git HEAD .+/.test(error.message));
  const fx = fixture([row('T', { description: 'Files: tests/foo.test.mjs\nAcceptance: normal work' })]);
  await assert.rejects(() => fx.build({ tasks: ['T'] }, {}, { hotPathModule: broken }),
    /Cannot build campaign: hot-path export missing guardrailConflict/);
  assert.deepEqual(fx.calls, [], 'the self-check runs before any br read');
});

// === Group 4 (task 4.1): result publication — the report phase binds token fields from the
// outer leaf run state, keyed by the real run id (never a hardcoded flow name). Real-git chain:
// clean fixture -> focus-merge -> br-owner (br shim) -> report through the real phase-runner
// entry, with a seeded run-state file carrying usage.

const GROUP4_BASE_ENV = (() => {
  const env = { ...process.env };
  delete env.TF_MVP_PUSH;
  delete env.TF_MVP_RUN_ID;
  delete env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  return env;
})();

function greenLeafWithRunState(t, runId) {
  // The committed .gitignore keeps .pi/ bookkeeping out of the boundary's clean-tree check.
  const fx = clean(t, { extraFiles: { '.gitignore': '.pi/\n' } });
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_BASE_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const sha = fsSync.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fsSync.writeFileSync(shim, 'process.exit(0);\n');
  const closed = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`], fx.repo, GROUP4_BASE_ENV);
  assert.equal(closed.status, 0, closed.stderr || closed.stdout);
  // Seed the outer leaf run state under an arbitrary flow dir: the lookup is keyed by the run id,
  // never by a hardcoded flow name.
  const stateDir = path.join(fx.repo, '.pi', 'taskflows', 'runs', 'nested-campaign-leaf');
  fsSync.mkdirSync(stateDir, { recursive: true });
  fsSync.writeFileSync(path.join(stateDir, `${runId}.json`), JSON.stringify({
    runId,
    phases: { focus: { usage: { input: 100, output: 50, cacheRead: 25, turns: 2 } } },
  }));
  return { fx, sha };
}

test('a green worktree leaf publishes result.json and result.<runId>.json with the four fields and run-scoped tokens', (t) => {
  const runId = 'group4-run-1';
  const { fx, sha } = greenLeafWithRunState(t, runId);
  const reported = runPhase('report', fx, [`TF_MVP_RUN_ID=${runId}`], fx.repo, GROUP4_BASE_ENV);
  assert.equal(reported.status, 0, reported.stderr || reported.stdout);
  for (const name of ['result.json', `result.${runId}.json`]) {
    const file = path.join(fx.worktree, '.taskflow-mvp', name);
    assert.ok(fsSync.existsSync(file), `${name} exists`);
    const result = JSON.parse(fsSync.readFileSync(file, 'utf8'));
    assert.equal(result.status, 'merged', `${name}: status`);
    assert.equal(result.merged, true, `${name}: merged`);
    assert.equal(result.brClosed, true, `${name}: brClosed`);
    assert.equal(result.commit, sha, `${name}: commit equals the merge SHA`);
    assert.equal(result.freshTokens, 150, `${name}: freshTokens from the run state`);
    assert.equal(result.cacheReadTokens, 25, `${name}: cacheReadTokens from the run state`);
  }
  // Explicit env bindings keep priority over the run-state usage.
  const overridden = runPhase('report', fx,
    [`TF_MVP_RUN_ID=${runId}`, 'TF_MVP_FRESH_TOKENS=999', 'TF_MVP_CACHE_READ_TOKENS=77'], fx.repo, GROUP4_BASE_ENV);
  assert.equal(overridden.status, 0, overridden.stderr || overridden.stdout);
  const result = JSON.parse(fsSync.readFileSync(path.join(fx.worktree, '.taskflow-mvp', `result.${runId}.json`), 'utf8'));
  assert.equal(result.freshTokens, 999, 'TF_MVP_FRESH_TOKENS wins');
  assert.equal(result.cacheReadTokens, 77, 'TF_MVP_CACHE_READ_TOKENS wins');
});

test('writeCampaignReport reads the exported leaf artifact with its four fields and tokens', (t) => {
  const runId = 'group4-run-2';
  const { fx, sha } = greenLeafWithRunState(t, runId);
  const reported = runPhase('report', fx, [`TF_MVP_RUN_ID=${runId}`], fx.repo, GROUP4_BASE_ENV);
  assert.equal(reported.status, 0, reported.stderr || reported.stdout);
  const cleaned = runPhase('cleanup', fx,
    [`TF_MVP_BRANCH=${fx.branch}`, `TF_MVP_RUN_ID=${runId}`], fx.repo, GROUP4_BASE_ENV);
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  // Group 6.2: a green integration is required for the campaign to stay merged.
  const g4Results = path.join(fx.repo, '.pi', 'taskflows', 'results');
  fsSync.mkdirSync(g4Results, { recursive: true });
  fsSync.writeFileSync(path.join(g4Results, 'campaign-integration.json'), JSON.stringify({ runId, ok: true }));
  const g4Runs = path.join(fx.repo, '.pi', 'taskflows', 'runs', 'group4-publication');
  fsSync.mkdirSync(g4Runs, { recursive: true });
  fsSync.writeFileSync(path.join(g4Runs, `${runId}.json`), JSON.stringify({ phases: { 'campaign-integration': { status: 'done' } } }));
  const { summary, failed } = writeCampaignReport({ repo: fx.repo, taskIds: fx.taskId, campaignName: 'group4-publication', runId });
  assert.equal(failed, false);
  assert.equal(summary.status, 'merged');
  const row = summary.tasks[0];
  assert.equal(row.taskId, fx.taskId);
  assert.equal(row.status, 'merged');
  assert.equal(row.merged, true);
  assert.equal(row.brClosed, true);
  assert.equal(row.commit, sha);
  assert.equal(row.tokens.fresh, 150);
  assert.equal(row.tokens.cacheRead, 25);
});

// === Group 6.1 (k2eg.11): each campaign leaf is an agile-focus-worktree outer def. The legacy
// inline-leaf engine was removed from buildCampaignDef in task 7.2. The four
// invariants the migration must preserve: leaf-* phase ids, notes, dependency order, result fields.

const WORKTREE_PHASE_IDS = [
  'worktree-prepare', 'focus', 'merge-agent', 'focus-merge',
  'br-owner', 'br-export', 'report', 'cleanup',
];

test('each campaign leaf is an agile-focus-worktree outer def with the eight worktree phases', async () => {
  const fx = fixture([row('T-a', { description: 'Files: a.ts\nAcceptance: implement T-a' })]);
  const { def } = await fx.build({ tasks: ['T-a'] }, { mergeModel: 'merge/a' });
  const leaf = leaves(def)[0];
  assert.equal(leaf.id, 'leaf-T-a');
  assert.equal(leaf.type, 'flow');
  assert.equal(leaf.defTrusted, true);
  assert.deepEqual(leaf.def.phases.map((phase) => phase.id), WORKTREE_PHASE_IDS);
  const focus = leaf.def.phases.find((phase) => phase.id === 'focus');
  assert.equal(focus.use, 'agile-focus', 'the nested focus flow is composed by reference');
  const mergeAgent = leaf.def.phases.find((phase) => phase.id === 'merge-agent');
  assert.equal(mergeAgent.model, 'merge/a', 'mergeModel reaches the merge-agent phase');
  // The campaign bakes the leaf requirement into the def's taskText arg default (no launch args).
  const taskText = leaf.def.args.taskText.default;
  assert.match(taskText, /T-a/);
  assert.match(taskText, /Acceptance: implement T-a/);
  assert.match(taskText, /Files: a\.ts/);
});

test('campaign leaves bake planSeed into the leaf def arg default (empty by default)', async () => {
  const seeded = fixture([row('T-a'), row('T-b')]);
  const { def: seededDef } = await seeded.build({ tasks: ['T-a', 'T-b'] }, { planSeed: 'owner decision: keep vendor/ untouched' });
  for (const leaf of leaves(seededDef)) {
    assert.equal(leaf.def.args.planSeed.default, 'owner decision: keep vendor/ untouched', `${leaf.id}: planSeed is baked, not left at the schema default`);
  }
  const plain = fixture([row('T-a')]);
  const { def: plainDef } = await plain.build({ tasks: ['T-a'] });
  assert.equal(leaves(plainDef)[0].def.args.planSeed.default, '', 'planSeed defaults to empty when not supplied');
});

test('campaign leaves bake the owner-decided merge model when none is supplied', async () => {
  const fx = fixture([row('T-a')]);
  const { def } = await fx.build({ tasks: ['T-a'] });
  const leaf = leaves(def)[0];
  const mergeAgent = leaf.def.phases.find((phase) => phase.id === 'merge-agent');
  assert.equal(mergeAgent.model, 'vllm-router/qwen4-35b-a3b');
});

test('the worktree path keeps epic snapshot, notes, dependency order and the campaign tail phases', async () => {
  const fx = fixture([
    row('E'),
    row('T-first', { description: 'Files: a.ts\nAcceptance: first' }),
    row('T-later', { dependencies: [dependency('T-first')], description: 'Files: b.ts\nAcceptance: later' }),
  ], { E: ['T-first', 'T-later'] });
  const { def, leafIds, notes } = await fx.build({ epic: 'E' }, { mergeModel: 'merge/a' });
  assert.deepEqual(leafIds, ['T-first', 'T-later']);
  assert.deepEqual(leaves(def).map((phase) => phase.id), ['leaf-T-first', 'leaf-T-later']);
  assert.deepEqual(leaves(def).find((phase) => phase.id === 'leaf-T-later').dependsOn, ['repo-setup-check', 'epic-prepare', 'leaf-T-first']);
  for (const id of ['campaign-integration', 'campaign-guard', 'campaign-report']) {
    assert.ok(def.phases.some((phase) => phase.id === id), `${id} phase preserved`);
  }
  const report = def.phases.find((phase) => phase.id === 'campaign-report');
  assert.equal(report.final, true);
  assert.ok(notes.every((note) => typeof note === 'string'));
});

// epic-branches tasks 1.1-1.4 / 3.1: the epic def wires epic-prepare -> leaves -> epic-land ->
// integration, epic-land lands under the master merge lock, and the epic branch/worktree/lock are
// baked into every leaf def. A tasks-mode def carries no epic phase and no epic bake (master path).
test('epic def wires epic-prepare -> leaves -> epic-land -> integration and bakes the epic args', async () => {
  const repo = path.join(os.tmpdir(), 'campaign-epic-pin-repo');
  const root = path.join(os.tmpdir(), 'campaign-epic-pin-worktrees');
  const fx = fixture([row('E'), row('T-a'), row('T-b', { dependencies: [dependency('T-a')] })], { E: ['T-a', 'T-b'] }, repo);
  const { def, leafIds } = await fx.build({ epic: 'E', worktreeRoot: root });
  const byId = (id) => def.phases.find((phase) => phase.id === id);
  const slashPath = (value) => value.split(path.sep).join('/');
  const repoInDef = slashPath(path.resolve(repo));

  const prepare = byId('epic-prepare');
  assert.ok(prepare, 'the epic def carries the epic-prepare phase');
  assert.deepEqual(prepare.dependsOn, ['repo-setup-check'], 'epic-prepare runs after the campaign-start gate');
  assert.equal(prepare.run[2], 'epic-prepare', 'epic-prepare is routed through phase-runner');
  assert.equal(path.resolve(prepare.run[3]), path.resolve(repo), 'epic-prepare names the base repo');
  assert.equal(prepare.run[4], 'tf-epic/E', 'epic-prepare creates the epic branch');
  assert.equal(prepare.run[5], slashPath(path.join(path.resolve(root), 'epic-E')), 'epic-prepare creates the dedicated epic worktree');

  const land = byId('epic-land');
  assert.ok(land, 'the epic def carries the epic-land phase');
  assert.deepEqual(land.dependsOn, leafIds.map((id) => `leaf-${id}`), 'epic-land waits for every leaf');
  assert.equal(land.run[2], 'epic-land', 'epic-land is routed through phase-runner');
  assert.equal(path.resolve(land.run[3]), path.resolve(repo), 'epic-land runs in the base repo');
  assert.equal(land.run[4], 'tf-epic/E', 'epic-land lands the epic branch');
  assert.ok(land.run.some((entry) => entry.startsWith('TF_MVP_MERGE_LOCK=') && entry.includes('.git/tf-agile-focus-worktree.lock')),
    'epic-land lands under the master merge lock');

  assert.deepEqual(byId('campaign-integration').dependsOn, ['epic-land'],
    'in epic mode integration follows the landing (skipped when the landing fails)');

  const leafArgs = leaves(def)[0].def.args;
  assert.equal(leafArgs.epicBranch.default, 'tf-epic/E', 'the leaf merges against the epic branch');
  assert.equal(leafArgs.epicWorktree.default, slashPath(path.join(path.resolve(root), 'epic-E')), 'the leaf merge repo is the epic worktree');
  assert.equal(leafArgs.epicLock.default, slashPath(path.join(repoInDef, '.git', 'tf-epic-E.lock')), 'the leaf merge holds the epic lock');
});

test('tasks-mode def keeps the master path: no epic phases and no epic arg bakes', async () => {
  const fx = fixture([row('T-a')]);
  const { def } = await fx.build({ tasks: ['T-a'] });
  assert.equal(def.phases.some((phase) => phase.id === 'epic-prepare'), false, 'tasks mode has no epic-prepare');
  assert.equal(def.phases.some((phase) => phase.id === 'epic-land'), false, 'tasks mode has no epic-land');
  assert.ok(!leaves(def)[0].dependsOn.includes('epic-prepare'), 'tasks-mode leaves do not wait for an epic prepare');
  const integration = def.phases.find((phase) => phase.id === 'campaign-integration');
  assert.ok(!integration.dependsOn.includes('epic-land'), 'tasks-mode integration does not wait for an epic landing');
  const leafArgs = leaves(def)[0].def.args;
  assert.equal(leafArgs.epicBranch?.default, '', 'the empty schema default keeps the merge-agent target rule on master');
  assert.equal(leafArgs.epicWorktree?.default, undefined, 'no epic worktree is baked');
  assert.equal(leafArgs.epicLock?.default, undefined, 'no epic lock is baked');
});

// audit r10 A-F3 / D2 (external-repo campaigns): every campaign phase that carries a
// merge-lock binding also carries the hold-relative wait budget (campaign.ts): budget >= the
// longest lock hold + margin, and every lock-waiting phase cap fits the budget within the
// engine script-timeout ceiling. Enforcement point of the ceiling (verified 2026-12-17):
// taskflow-core MAX_SCRIPT_TIMEOUT_MS = 1_800_000 (fork packages/taskflow-core/src/
// schema.ts:83, enforced by validateTaskflow schema.ts:1658; applied to inline campaign
// leaf defs at launch via runtime.ts validateTaskflow — defTrusted relaxes capability
// bans, NOT this cap). The same-class holder+waiter cap math (timeout >= budget >=
// timeout + margin) is unsatisfiable for ANY numbers, so the relation binds the holder's
// OPERATIONAL hold bound — the gate-holding class's GATE_TIMEOUT_MS (post-merge-gate.mjs
// default 1_500_000; that mode is removed from the leaf pipeline, owner 2026-12-16) —
// not a hang-guard phase cap; merge holds (focus-merge/epic-land) are git ops, seconds.
// Resolution recorded in work.resolution.engine-cap: holder cap 1_500_000 + margin
// 300_000 = budget 1_800_000; waiter caps stay at the engine max. The raise-the-ceiling
// exit needs a fork change (separate repo, release protocol) and is out of this leaf.
// merge-lock.mjs defaults stay unchanged for other callers.
test('every campaign merge-lock phase carries the hold-relative wait budget (task and epic mode)', async () => {
  // Budget relation, derived from the builder's own constants: budget = hold cap + margin,
  // margin >= 300_000, hold cap covers the gate-holding class (GATE_TIMEOUT_MS 1_500_000).
  assert.equal(CAMPAIGN_LOCK_WAIT_MS, CAMPAIGN_LOCK_HOLD_CAP_MS + CAMPAIGN_LOCK_MARGIN_MS,
    'the budget is hold-relative: longest hold cap plus margin');
  assert.ok(CAMPAIGN_LOCK_MARGIN_MS >= 300_000, `margin ${CAMPAIGN_LOCK_MARGIN_MS} must be at least 300_000 ms`);
  assert.ok(CAMPAIGN_LOCK_HOLD_CAP_MS >= 1_500_000,
    `hold cap ${CAMPAIGN_LOCK_HOLD_CAP_MS} must cover the gate-holding class (GATE_TIMEOUT_MS 1_500_000)`);
  const taskFx = fixture([row('T-a')]);
  const epicFx = fixture([row('E'), row('T-a')], { E: ['T-a'] });
  const builds = [['task', await taskFx.build({ tasks: ['T-a'] })], ['epic', await epicFx.build({ epic: 'E' })]];
  for (const [mode, built] of builds) {
    // Top-level campaign phases plus every phase inside each leaf def.
    const candidates = [
      ...built.def.phases.map((phase) => ({ owner: 'campaign', phase })),
      ...leaves(built.def).flatMap((leaf) => leaf.def.phases.map((phase) => ({ owner: leaf.id, phase }))),
    ];
    for (const { owner, phase } of candidates) {
      const run = phase.run ?? [];
      if (!run.some((entry) => entry.startsWith('TF_MVP_MERGE_LOCK='))) continue;
      const budget = run.find((entry) => entry.startsWith('TF_MVP_TEST_LOCK_WAIT_MS='));
      assert.ok(budget, `${mode} ${owner}/${phase.id}: a merge-lock phase carries the wait budget`);
      assert.equal(budget, `TF_MVP_TEST_LOCK_WAIT_MS=${CAMPAIGN_LOCK_WAIT_MS}`, `${mode} ${owner}/${phase.id}: the budget is the campaign constant`);
      // The phase cap must fit the wait budget, or the budget is unobservable — the engine
      // kills the phase before the wait can elapse — and stays within the engine ceiling.
      if (phase.timeout !== undefined) {
        assert.ok(phase.timeout >= CAMPAIGN_LOCK_WAIT_MS && phase.timeout <= MAX_SCRIPT_TIMEOUT_MS,
          `${mode} ${owner}/${phase.id}: phase cap ${phase.timeout} must fit the wait budget ${CAMPAIGN_LOCK_WAIT_MS} within the engine cap ${MAX_SCRIPT_TIMEOUT_MS}`);
      }
    }
  }
});

test('assertRelativeGateCommand rejects an absolute repo-root path and allows a relative one', () => {
  const repo = 'D:/work/Relampa';
  // A repo-relative gate command is accepted (resolves inside cwd = merge target).
  assert.doesNotThrow(() => assertRelativeGateCommand('cd PlayTorrioTV-Fork && flutter test', repo));
  assert.doesNotThrow(() => assertRelativeGateCommand('npm test', repo));
  // An absolute repo-root path (either separator) is rejected — it would test the unmerged base tree.
  assert.throws(() => assertRelativeGateCommand('cd D:/work/Relampa/PlayTorrioTV-Fork && flutter test', repo), /repo-relative/);
  assert.throws(() => assertRelativeGateCommand('cd D:\\work\\Relampa && npm test', repo), /repo-relative/);
});

// full-audit-r8 F2/F1 pins: the build path refuses what the launch path already refuses.
test('F2/F1: env-prefixed gate commands and contradicting model inputs fail the build loudly', async () => {
  const fx = fixture([row('L1')]);
  await assert.rejects(() => fx.build({ tasks: ['L1'] }, { testCommand: 'FOO=bar npm test' }), /env-prefix/);
  await assert.rejects(
    () => buildCampaignDef({ repo: fx.calls ? 'D:/x' : 'D:/x', tasks: ['L1'], testCommand: 'npm test', workModels: ['other/model'] }, { run: async () => '[]' }),
    /contradict the flow-pinned models/,
  );
});

// se8c remainder F6: the model-pin guard fails loud on its OWN errors. A malformed or absent pin
// source must refuse the build (no campaign def, models not passed through) instead of swallowing
// the read/parse error and proceeding unvalidated. The pin source is injectable so this test points
// the guard at a controlled file; buildCampaignDef defaults it to the campaign's real agile-focus.json.
test('F6: a malformed or missing model-pin source refuses the build instead of passing models through', async () => {
  const fx = fixture([row('L1')]);
  const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'f6-model-pin-'));
  try {
    const malformed = path.join(dir, 'agile-focus.json');
    fsSync.writeFileSync(malformed, '{ this is not json');
    await assert.rejects(
      () => fx.build({ tasks: ['L1'] }, {}, { pinSource: malformed }),
      (error) => {
        assert.match(error.message, /model-pin guard cannot read its pin source/);
        assert.ok(error.message.includes(malformed), `the diagnostic must name the pin source (${malformed})`);
        return true;
      },
      'a malformed pin source must refuse the build, naming the pin source',
    );
    const missing = path.join(dir, 'absent-agile-focus.json');
    await assert.rejects(
      () => fx.build({ tasks: ['L1'] }, {}, { pinSource: missing }),
      (error) => {
        assert.match(error.message, /model-pin guard cannot read its pin source/);
        assert.ok(error.message.includes(missing), `the diagnostic must name the pin source (${missing})`);
        return true;
      },
      'a missing pin source must refuse the build, naming the pin source',
    );
  } finally { fsSync.rmSync(dir, { recursive: true, force: true }); }
});

// full-audit-r9 A12: the user-facing parallelism error names the public schema term, not an
// internal identifier (extensions/pi-agile/index.ts declares maxParallel).
test('out-of-range parallelism names the public schema term maxParallel', async () => {
  const fx = fixture([row('T-par')]);
  await assert.rejects(fx.build({ tasks: ['T-par'] }, { concurrency: 5 }), /maxParallel must be an integer from 1 to 4/);
});

// full-audit-r8 F7/F15 + r9-A11 half: dead declarations and leftovers are removed while every
// behavior pin (debug window, group fixtures) stays green.
test('dead declarations and leftovers are removed without behavior change', () => {
  const campaignSource = fsSync.readFileSync(fileURLToPath(new URL('../extensions/pi-agile/campaign.ts', import.meta.url)), 'utf8');
  assert.doesNotMatch(campaignSource, /debug\?:\s*boolean/, 'CampaignInput.debug declaration is removed');
  const mergeSource = fsSync.readFileSync(fileURLToPath(new URL('../docs/plans/taskflow-pilot/mvp/scripts/merge.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(mergeSource, /TF_MVP_ACTIVE_WORKTREES/, 'the unreachable sibling-refresh block is removed');
  const parsed = inlineLeaf.codeFields('Goal.\nFiles: src/a.ts\nAcceptance: gate green');
  assert.equal('filesProblems' in parsed, false, 'the leftover filesProblems surface is removed from the parser output');
});

test('worktree root priority: input > env parent > platform default > tmpdir fallback', () => {
  const savedEnv = process.env.TF_MVP_WORKTREE_ROOT;
  const savedDrive = process.env.SystemDrive;
  try {
    // 1. An explicit worktreeRoot input is the exact root, winning over env and platform default.
    process.env.TF_MVP_WORKTREE_ROOT = os.tmpdir();
    assert.equal(campaignWorktreeRoot('D:/repo/x', 'D:/custom/root'), path.resolve('D:/custom/root'));
    // 2. The env names the PARENT: the per-repo convention root is created under it.
    const envRoot = campaignWorktreeRoot('D:/repo/x');
    assert.ok(envRoot.startsWith(path.join(os.tmpdir(), 'pi-agile-worktrees-')), envRoot);
    // 3. An unwritable system drive falls back to tmpdir (fail-open, review M2).
    delete process.env.TF_MVP_WORKTREE_ROOT;
    process.env.SystemDrive = 'Z:';
    const fallback = campaignWorktreeRoot('D:/repo/x');
    assert.ok(fallback.startsWith(path.join(os.tmpdir(), 'pi-agile-worktrees-')), fallback);
    // 4. Platform default on win32 is the <SystemDrive>\worktrees container (owner decision
    //    2026-12-19: the drive root itself stays clean), with the drive root as the fallback.
    if (process.platform === 'win32') {
      process.env.SystemDrive = savedDrive ?? 'C:';
      const container = path.join(process.env.SystemDrive, path.sep, 'worktrees');
      const def = campaignWorktreeRoot('D:/repo/x');
      // The call creates the container when the drive is writable, so its existence AFTER the call
      // is the honest discriminator — no ACL gymnastics, no guessing which rung was taken.
      const expected = fsSync.existsSync(container)
        ? path.join(container, 'pi-agile-worktrees-')
        : path.join(process.env.SystemDrive, path.sep, 'pi-agile-worktrees-');
      assert.ok(def.startsWith(expected), `${def} must start with ${expected}`);
      if (fsSync.existsSync(container)) {
        assert.ok(def.startsWith(container), `the container wins over the bare drive root: ${def}`);
      }
    }
  } finally {
    if (savedEnv === undefined) delete process.env.TF_MVP_WORKTREE_ROOT;
    else process.env.TF_MVP_WORKTREE_ROOT = savedEnv;
    if (savedDrive === undefined) delete process.env.SystemDrive;
    else process.env.SystemDrive = savedDrive;
  }
});
