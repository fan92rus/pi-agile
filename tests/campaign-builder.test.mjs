import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { assertHotPathExports, assertRelativeGateCommand, buildCampaignDef } from '../extensions/pi-agile/campaign.ts';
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
      repo, testCommand: 'npm run gate', workModels: ['worker/a', 'worker/b'], reviewerModel: 'reviewer/a',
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
  const worktreePhases = ['worktree-prepare', 'focus', 'merge-agent', 'focus-merge', 'post-merge-gate', 'br-owner', 'br-export', 'report', 'cleanup'];
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campaign-runid-'));
  try {
    // A stamped checkpoint must NOT truncate the new path: resume is a legacy inline-leaf feature.
    await seedResume(path.join(root, 'T-a'));
    const fx = fixture([row('T-a', { description: 'Files: a.ts\nAcceptance: implement T-a' })]);
    const { def, notes } = await fx.build({ tasks: ['T-a'] }, { worktreeRoot: root }, { headSha: () => 'abc12345', diffSha256: () => RESUME_DIFF });
    const leaf = leaves(def)[0];
    assert.deepEqual(phaseIds(leaf), worktreePhases, 'all nine worktree phases remain even with a stamped checkpoint');
    assert.ok(!notes.some((note) => /resumed T-a/.test(note)), 'resume notes are not produced on the worktree path');
    // The campaign run id is bound to every artifact-writing phase and the failure hook, so
    // campaign-report finds each leaf's result.<tailRunId>.json.
    const runIdOf = (id) => (phaseById(leaf, id)?.run ?? []).find((entry) => entry.startsWith('TF_MVP_RUN_ID='));
    for (const id of ['worktree-prepare', 'report', 'br-export', 'cleanup']) {
      assert.match(runIdOf(id) ?? '', /^TF_MVP_RUN_ID=[a-f0-9]{32}$/, `${id} binds the campaign run id`);
    }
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

test('shared-state leaves are refused above maxParallel 1 and accepted serially', async () => {
  const repo = path.join(os.tmpdir(), 'campaign-builder-fixture-repo');
  // A rooted path into the BASE checkout is shared even when it resolves inside the repo:
  // the leaf worktree is elsewhere (review finding on mx a456h4 cleanup).
  const rootedBase = `/${path.relative(path.parse(repo).root, repo).replaceAll('\\', '/')}/tests/campaign-builder.test.mjs`;
  const cases = [
    ['T-vendor', 'Files: vendor/taskflow-core-1.0.0.tgz\nAcceptance: repack the tarball'],
    ['T-deps', 'Files: node_modules/pi-taskflow/dist/detached-view.js\nAcceptance: rebuild dist'],
    ['T-lock', 'Files: package-lock.json\nAcceptance: pin the lock'],
    ['T-fork', 'Files: ../taskflow/packages/taskflow-core/src/hooks.ts\nAcceptance: patch the fork'],
    ['T-root', `Files: ${rootedBase}\nAcceptance: patch the base checkout`],
    ['T-dot-vendor', 'Files: ./vendor/taskflow-core-1.0.0.tgz\nAcceptance: repack through a dot alias'],
    ['T-dot-deps', 'Files: ./node_modules/pi-taskflow/dist/detached-view.js\nAcceptance: rebuild through a dot alias'],
    ['T-dot-lock', 'Files: ./package-lock.json\nAcceptance: pin through a dot alias'],
    ['T-parent-vendor', 'Files: tests/../vendor/leaf.tgz\nAcceptance: repack through a parent alias'],
    ['T-parent-deps', 'Files: tests/../node_modules/pi-taskflow/package.json\nAcceptance: rebuild through a parent alias'],
    ['T-parent-lock', 'Files: tests/../package-lock.json\nAcceptance: pin through a parent alias'],
    ['T-trailing-dot-lock', 'Files: package-lock.json..\nAcceptance: pin through a Windows trailing-dot alias'],
    ['T-junction-parent', 'Files: node_modules/../only-base.txt\nAcceptance: traverse the shared junction'],
    ['T-parent-bare', 'Files: ..\nAcceptance: escape the worktree root'],
    ['T-parent-chain', 'Files: tests/../..\nAcceptance: escape the worktree root through tests'],
  ];
  for (const [id, description] of cases) {
    const fx = fixture([row(id, { description })]);
    await assert.rejects(fx.build({ tasks: [id], concurrency: 2 }), (error) => {
      assert.match(error.message, /shared-state scope/);
      assert.ok(error.message.includes(id), `${id} must be named in the diagnostic`);
      const hint = description.slice('Files: '.length).split('\n')[0];
      // The Files parser itself strips one trailing dot, so the diagnostic names the parsed form.
      assert.ok(error.message.includes(hint) || error.message.includes(hint.replace(/\.+$/, "")),
        'the offending scope must be named, not just the leaf');
      assert.match(error.message, /maxParallel 1/);
      return true;
    });
  }
  // A relative escape into the base checkout is shared when the worktree root sits beside it.
  const escapeHint = `../${path.basename(repo)}/tests/campaign-builder.test.mjs`;
  const escape = fixture([row('T-escape', { description: `Files: ${escapeHint}\nAcceptance: patch the base checkout` })]);
  await assert.rejects(escape.build({ tasks: ['T-escape'], worktreeRoot: path.dirname(repo), concurrency: 2 }), (error) => {
    assert.match(error.message, /T-escape.*shared-state scope/);
    assert.ok(error.message.includes(escapeHint));
    return true;
  });
  // A mixed wave must be rejected under the same rule, not only two shared-state leaves.
  const mixed = fixture([row('T-vendor', { description: cases[0][1] }), row('T-plain')]);
  await assert.rejects(mixed.build({ tasks: ['T-plain', 'T-vendor'], concurrency: 2 }), /T-vendor.*shared-state scope/);
  const serial = fixture([row('T-vendor', { description: cases[0][1] }), row('T-plain')]);
  const { def, leafIds } = await serial.build({ tasks: ['T-vendor', 'T-plain'], concurrency: 1 });
  assert.equal(def.concurrency, 1);
  assert.deepEqual(leafIds, ['T-vendor', 'T-plain']);
});

test('a junction alias in a reused worktree is refused above maxParallel 1', { skip: process.platform !== 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xa06-build-alias-'));
  const repo = path.join(dir, 'base');
  const worktreeRoot = path.join(dir, 'wts');
  const worktree = path.join(worktreeRoot, 'T-alias');
  const alias = path.join(worktree, 'deps-alias');
  const newWorktree = path.join(worktreeRoot, 'T-new');
  const newAlias = path.join(newWorktree, 'deps-alias');
  try {
    await fs.mkdir(path.join(repo, 'node_modules'), { recursive: true });
    await fs.writeFile(path.join(repo, 'node_modules', 'shared.txt'), 'base only');
    await fs.mkdir(worktree, { recursive: true });
    await fs.symlink(path.join(repo, 'node_modules'), alias, 'junction');
    await fs.mkdir(newWorktree, { recursive: true });
    await fs.symlink(path.join(repo, 'node_modules'), newAlias, 'junction');
    const rows = () => [
      row('T-alias', { description: 'Files: deps-alias/shared.txt\nAcceptance: traverse the shared junction' }),
      row('T-new', { description: 'Files: deps-alias/new.txt\nAcceptance: create a file through the shared junction' }),
      row('T-normal'),
    ];
    const parallel = fixture(rows(), {}, repo);
    await assert.rejects(
      parallel.build({ tasks: ['T-alias', 'T-normal'], worktreeRoot, concurrency: 2 }),
      /T-alias.*shared-state scope.*deps-alias\/shared\.txt/);
    await assert.rejects(
      parallel.build({ tasks: ['T-new', 'T-normal'], worktreeRoot, concurrency: 2 }),
      /T-new.*shared-state scope.*deps-alias\/new\.txt/);
    const serial = fixture(rows(), {}, repo);
    const { leafIds } = await serial.build({ tasks: ['T-new', 'T-normal'], worktreeRoot, concurrency: 1 });
    assert.deepEqual(leafIds, ['T-new', 'T-normal']);
  } finally {
    try { await fs.unlink(alias); } catch { /* already gone */ }
    try { await fs.unlink(newAlias); } catch { /* already gone */ }
    await fs.rm(dir, { recursive: true, force: true });
  }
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
      } else if (phase.type === 'script' && !['campaign-report', 'campaign-integration', 'campaign-guard', 'repo-setup-check'].includes(phase.id)) {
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
  assert.deepEqual(reportPhase.dependsOn, ['repo-setup-check', a.id, b.id, integrationPhase.id, guardPhase.id]);
  // No hardcoded repo roots in ARGUMENT DEFAULTS, except the plugin-derived flowSource (the same
  // category as the runner/report script paths, which legitimately derive from the plugin location).
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const flowSourcePath = repoRoot.split(path.sep).join('/') + '/docs/plans/taskflow-pilot/agile-focus.json';
  const argDefaults = JSON.stringify([
    def.args ?? {},
    ...leaves(def).map((phase) => phase.def.args ?? {}),
  ]).replaceAll(flowSourcePath, '');
  assert.doesNotMatch(argDefaults, /D:\/Documents\/Repositories\/pi-agile|D:\/tmp\/tf-leaf-mvp-/);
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

test('literal backslash-n in br descriptions does not leak into the baked Files line', async () => {
  // Real defect (pi-agile-vc3 runs mx66j3qn/mx66mrdx/mx67akjt): an issue description created with
  // escaped newlines made codeFields yield filesHint "docs/CAMPAIGN.md\n"; the parser must unescape
  // the literal two-char sequence. On the worktree path the unescaped hint lands in the baked
  // taskText Files line (the last segment), never with a trailing literal \n.
  const description = 'The gates path needs evidence.\\n\\nФайлы: docs/CAMPAIGN.md\\nFiles: docs/CAMPAIGN.md\\nAcceptance: one run is recorded where a gate goes red and the leaf merges.';
  const fx = fixture([row('T-a', { description })]);
  const { def } = await fx.build({ tasks: ['T-a'] });
  const taskText = leaves(def)[0].def.args.taskText.default;
  assert.ok(taskText.endsWith('Files: docs/CAMPAIGN.md'), 'the baked Files line is the unescaped normalized path');
  assert.match(taskText, /Acceptance: one run is recorded where a gate goes red and the leaf merges/);
});

test('Files: brace groups, markdown lists and quoted tokens normalize to a literal CSV in the leaf taskText', async () => {
  const description = [
    'Implement a leaf.',
    'Files: docs/{preflight,merge-gate}.mjs,`tests/`; "extensions/other/index.ts"',
    'Acceptance: paths are literal and usable by gates',
  ].join('\n');
  const fx = fixture([row('T-brace', { description })]);
  const { def } = await fx.build({ tasks: ['T-brace'] });
  const taskText = leaves(def)[0].def.args.taskText.default;
  assert.ok(taskText.endsWith('Files: docs/preflight.mjs,docs/merge-gate.mjs,tests/,extensions/other/index.ts'),
    'the baked Files line is the normalized literal CSV');
});

test('Files: prose that cannot be a path fails the launch, not the leaf gates', async () => {
  const description = 'Files: extensions/pi-agile/{index,status}.ts + tests. Use the normal pipeline.\nAcceptance: still builds';
  const fx = fixture([row('T-prose', { description })]);
  await assert.rejects(() => fx.build({ tasks: ['T-prose'] }),
    /unparseable Files: tokens .*Use the normal pipeline/);
});

test('installed hot-path scopes are refused at launch, ordinary paths are allowed', async () => {
  for (const path of [
    'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs',
    'docs/plans/taskflow-pilot/campaign/integration.mjs',
    'extensions/pi-agile/campaign.ts',
    'docs/plans/taskflow-pilot/mvp/flow.json',
  ]) {
    const fx = fixture([row('T-hot', { description: `Files: ${path}\nAcceptance: fix the pipeline` })]);
    await assert.rejects(() => fx.build({ tasks: ['T-hot'] }), (error) =>
      /leaf T-hot: installed hot-path scope/.test(error.message)
      && /land it directly on main and run release sync/.test(error.message));
  }
  const fx = fixture([row('T-ok', { description: 'Files: tests/foo.test.mjs,docs/plans/taskflow-pilot/campaign/epic-context.mjs\nAcceptance: normal work' })]);
  const { leafIds } = await fx.build({ tasks: ['T-ok'] });
  assert.deepEqual(leafIds, ['T-ok']);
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
  'post-merge-gate', 'br-owner', 'br-export', 'report', 'cleanup',
];

test('each campaign leaf is an agile-focus-worktree outer def with the nine worktree phases', async () => {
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

test('assertRelativeGateCommand rejects an absolute repo-root path and allows a relative one', () => {
  const repo = 'D:/work/Relampa';
  // A repo-relative gate command is accepted (resolves inside cwd = merge target).
  assert.doesNotThrow(() => assertRelativeGateCommand('cd PlayTorrioTV-Fork && flutter test', repo));
  assert.doesNotThrow(() => assertRelativeGateCommand('npm test', repo));
  // An absolute repo-root path (either separator) is rejected — it would test the unmerged base tree.
  assert.throws(() => assertRelativeGateCommand('cd D:/work/Relampa/PlayTorrioTV-Fork && flutter test', repo), /repo-relative/);
  assert.throws(() => assertRelativeGateCommand('cd D:\\work\\Relampa && npm test', repo), /repo-relative/);
});
