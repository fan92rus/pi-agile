import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import { buildQueuedLeafDef } from '../extensions/pi-agile/campaign.ts';

const repoRoot = path.resolve('.');
const campaignDir = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign');
const SEED = Number(process.env.CAMPAIGN_PROPERTY_SEED ?? 20261129);
const RUNS = 8;

function check(property, params = {}) {
  return fc.assert(property, { numRuns: RUNS, seed: SEED, ...params });
}

function writeBdShim(dir, issues, createIds) {
  const shim = path.join(dir, 'bd.mjs');
  fs.writeFileSync(shim, [
    'import fs from "node:fs";',
    `const issues = ${JSON.stringify(issues)};`,
    `const createIds = ${JSON.stringify(createIds)};`,
    'const args = process.argv.slice(2);',
    'if (process.env.BD_CALLS_FILE) fs.appendFileSync(process.env.BD_CALLS_FILE, JSON.stringify(args) + "\\n");',
    'if (args[0] === "ready") { process.stdout.write(JSON.stringify(Object.values(issues).filter((x) => x.status === "open"))); process.exit(0); }',
    'if (args[0] === "show") { const issue = issues[args[1]]; if (!issue) { console.error("issue not found: " + args[1]); process.exit(1); } process.stdout.write(JSON.stringify(issue)); process.exit(0); }',
    'if (args[0] === "create") { const n = Number(fs.existsSync(process.env.BD_COUNTER || "") ? fs.readFileSync(process.env.BD_COUNTER, "utf8") : "0"); fs.writeFileSync(process.env.BD_COUNTER || (process.env.BD_COUNTER = "counter"), String(n + 1)); process.stdout.write(JSON.stringify({ id: createIds[n] })); process.exit(0); }',
    'process.exit(0);',
    '',
  ].join('\n'));
  return `node ${shim.replaceAll('\\', '/')}`;
}

function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-properties-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function writeQueue(file, queue) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`, 'utf8');
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

const ids = ['P-A', 'P-B', 'P-C', 'P-D', 'P-E'];

const issueShapeArb = fc.record({
  closed: fc.boolean(),
  files: fc.boolean(),
  acceptance: fc.boolean(),
});
const issuesArb = fc.array(issueShapeArb, { minLength: ids.length, maxLength: ids.length })
  .map((rows) => rows.map((row, index) => ({
    id: ids[index],
    status: row.closed ? 'closed' : 'open',
    title: ids[index],
    description: `${row.files ? 'Files: a.mjs' : 'no files marker'}\n${row.acceptance ? 'Acceptance: works' : 'no acceptance marker'}`,
  })));
const idListArb = fc.array(fc.constantFrom(...ids), { minLength: 1, maxLength: ids.length });

test('property: prepare-slot never loses or duplicates queue ids', (t) => {
  check(fc.property(issuesArb, idListArb, idListArb, (issues, pending, activeSeed) => {
    const fx = temp();
    try {
      const bdBin = writeBdShim(fx.dir, Object.fromEntries(issues.map((issue) => [issue.id, issue])), []);
      const decisionDir = path.join(fx.dir, 'decisions');
      fs.mkdirSync(decisionDir, { recursive: true });
      const queuePath = path.join(fx.dir, 'queue.json');
      const active = activeSeed.filter((id) => !pending.includes(id));
      writeQueue(queuePath, { version: 2, pending, active, completed: [], skipped: [] });
      const configPath = path.join(fx.dir, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify({
        repo: fx.dir, bdBin, queuePath, decisionDir,
        flowProjectRoot: fx.dir, slotArtifactDir: path.join(fx.dir, 'slots'),
        worktreeRoot: path.join(fx.dir, 'worktrees'),
        branchPrefix: 'tf-prop', testCommand: 'npm test', maxCycles: 1,
        reuseReviewerSession: 'false', reviewerModel: 'r', plannerModel: 'p',
        mergeLock: path.join(fx.dir, 'lock'), queueParent: '', slots: ['tf-prop-slot'],
      }));
      fs.mkdirSync(path.join(fx.dir, 'slots'), { recursive: true });
      const result = spawnSync(process.execPath, [path.join(campaignDir, 'prepare-slot.mjs'), configPath, '0'], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const queue = readJson(queuePath);
      const buckets = [queue.pending, queue.active, queue.completed, queue.skipped.map((row) => row.id)].flat();
      assert.equal(new Set(buckets).size, buckets.length, 'duplicate id in queue buckets');
      assert.deepEqual([...buckets].sort(), [...new Set([...pending, ...active])].sort(), 'id lost from queue');
      const selection = JSON.parse(result.stdout);
      const eligible = issues.filter((issue) => issue.status === 'open' && issue.description.includes('Files:') && issue.description.includes('Acceptance:')).map((issue) => issue.id);
      const hasEligible = pending.some((id) => eligible.includes(id));
      if (hasEligible) assert.equal(selection.ready, true, 'eligible queued task was not selected');
      if (selection.ready) {
        assert.ok(pending.includes(selection.taskId), 'selected id was not in pending');
        assert.ok(eligible.includes(selection.taskId), 'selected id was not eligible');
      } else {
        assert.equal(queue.skipped.length, new Set(pending).size, 'every unusable id must be recorded once');
      }
    } finally { fx.cleanup(); }
  }));
  t.diagnostic(`fast-check seed ${SEED}, ${RUNS} generated queue states`);
});

test('lead-decision files are applied once and moved out of the pending decision path', () => {
  const fx = temp();
  try {
    const issue = { id: 'P-A', status: 'open', title: 'P-A', description: 'Files: a.mjs\\nAcceptance: works' };
    const bdBin = writeBdShim(fx.dir, { 'P-A': issue }, []);
    const decisionDir = path.join(fx.dir, 'decisions');
    fs.mkdirSync(decisionDir, { recursive: true });
    const decisionFile = path.join(decisionDir, 'P-A.json');
    fs.writeFileSync(decisionFile, JSON.stringify({ taskId: 'P-A', instructions: 'resume work' }));
    const queuePath = path.join(fx.dir, 'queue.json');
    writeQueue(queuePath, { version: 2, pending: [], active: [], completed: [], skipped: [] });
    fs.mkdirSync(path.join(fx.dir, 'slots'), { recursive: true });
    const configPath = path.join(fx.dir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({
      repo: fx.dir, bdBin, queuePath, decisionDir, flowProjectRoot: fx.dir,
      slotArtifactDir: path.join(fx.dir, 'slots'),
      worktreeRoot: path.join(fx.dir, 'worktrees'), branchPrefix: 'tf-decision',
      testCommand: 'npm test', maxCycles: 1, reuseReviewerSession: 'false',
      reviewerModel: 'r', plannerModel: 'p', mergeLock: path.join(fx.dir, 'lock'),
      queueParent: '', slots: ['tf-decision-slot'],
    }));
    const result = spawnSync(process.execPath, [path.join(campaignDir, 'prepare-slot.mjs'), configPath, '0'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).taskId, 'P-A');
    assert.equal(fs.existsSync(decisionFile), false, 'consumed decision must not be replayed');
    assert.deepEqual(readJson(path.join(decisionDir, 'P-A.json.applied')), { taskId: 'P-A', instructions: 'resume work' });
  } finally { fx.cleanup(); }
});

test('property: dynamic-report status matches queue cleanliness and task results', (t) => {
  const tasksArb = fc.array(fc.constantFrom('R-A', 'R-B', 'R-C'), { minLength: 1, maxLength: 3 });
  for (const scenario of [0, 1, 2]) {
    check(fc.property(tasksArb, fc.boolean(), (seedTasks, dirty) => {
      const tasks = [...new Set(seedTasks)];
      const fx = temp();
      try {
        const queuePath = path.join(fx.dir, 'queue.json');
        const active = scenario === 2 ? (dirty ? [tasks[0]] : ['R-X']) : [];
        const pending = scenario === 2 && dirty ? ['R-Y'] : [];
        const skipped = scenario === 2 && dirty ? [{ id: 'R-Z', reason: 'bad' }] : [];
        writeQueue(queuePath, { version: 2, pending, active, completed: [], skipped });
        const resultsDir = path.join(fx.dir, '.pi', 'taskflows', 'results');
        fs.mkdirSync(resultsDir, { recursive: true });
        const slotArtifactDir = path.join(fx.dir, 'slots');
        fs.mkdirSync(slotArtifactDir, { recursive: true });
        for (const [index, taskId] of tasks.entries()) {
          const merged = scenario === 0 ? true : scenario === 1 ? false : dirty;
          fs.writeFileSync(path.join(resultsDir, `${taskId}.json`), JSON.stringify({
            status: merged ? 'merged' : 'failed', merged, bdClosed: merged,
            blockers: merged ? [] : ['x'], needsAttention: merged ? null : 'x',
          }));
          fs.writeFileSync(path.join(slotArtifactDir, `slot-${index}.json`), JSON.stringify({
            slot: index, phaseId: `leaf-slot-${index}`, taskId, ready: true,
          }));
        }
        const configPath = path.join(fx.dir, 'config.json');
        fs.writeFileSync(configPath, JSON.stringify({
          name: `prop-${scenario}`, repo: fx.dir, flowProjectRoot: fx.dir,
          queuePath, slotArtifactDir, dynamicReportScript: path.join(campaignDir, 'dynamic-report.mjs'),
          slots: tasks.map((_, index) => `slot-${index}`),
        }));
        const result = spawnSync(process.execPath, [path.join(campaignDir, 'dynamic-report.mjs'), configPath], { encoding: 'utf8' });
        assert.equal(result.error, undefined, result.error?.message);
        assert.match(result.stdout, /^\{/, result.stderr);
        const summary = JSON.parse(result.stdout);
        const artifact = readJson(path.join(resultsDir, `campaign-prop-${scenario}.json`));
        assert.deepEqual(artifact, summary, 'artifact differs from stdout');
        const allMerged = tasks.every((taskId) => readJson(path.join(resultsDir, `${taskId}.json`)).merged);
        for (const taskId of tasks) {
          const leaf = readJson(path.join(resultsDir, `${taskId}.json`));
          const reportTask = summary.tasks.find((row) => row.taskId === taskId);
          assert.ok(reportTask, `missing report task ${taskId}`);
          assert.equal(reportTask.status, leaf.status);
          assert.equal(reportTask.needsAttention, leaf.needsAttention);
          assert.deepEqual(reportTask.blockers, leaf.blockers);
        }
        const clean = !summary.queue.pending.length && !summary.queue.active.length && !summary.queue.skipped.length;
        assert.equal(summary.status, allMerged && clean ? 'merged' : 'failed', 'wrong status');
        assert.equal(result.status, summary.status === 'merged' ? 0 : 1, 'wrong exit code');
        if (!clean) assert.match(summary.reason, /queue is not clean/, 'missing queue reason');
        else if (!allMerged) assert.match(summary.reason, /leaf results failed/, 'missing result reason');
      } finally { fx.cleanup(); }
    }));
  }
  t.diagnostic(`fast-check seed ${SEED}, ${RUNS} cases for each of 3 report scenarios`);
});

test('mutation controls: queue uniqueness, eligibility, and report status oracles reject violations', () => {
  const assertQueueUnique = (buckets) => assert.equal(new Set(buckets).size, buckets.length);
  const assertEligible = (issue) => assert.ok(issue.status === 'open' && issue.description.includes('Files:') && issue.description.includes('Acceptance:'));
  const assertReportStatus = (status, allMerged, clean) => assert.equal(status, allMerged && clean ? 'merged' : 'failed');

  assert.throws(() => assertQueueUnique(['A', 'A']), assert.AssertionError);
  assert.throws(() => assertEligible({ status: 'open', description: 'Files: a.mjs' }), assert.AssertionError);
  assert.throws(() => assertReportStatus('merged', true, false), assert.AssertionError);
});

test('property: inline planner flow preserves per-round contract', async (t) => {
  const safe = fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,15}$/);
  let cases = 0;
  await check(fc.asyncProperty(safe, safe, safe, async (taskId, plannerSessionId, roundDigest) => {
    const fx = temp();
    const queuePath = path.join(fx.dir, 'queue.json');
    const queueParent = `PARENT-${taskId}`;
    cases++;
    try {
      const { def: flow } = await buildQueuedLeafDef({ id: taskId, title: taskId, description: 'Files: a.mjs\nAcceptance: works' }, {
        values: { repo: fx.dir, worktreeCwd: path.join(fx.dir, 'worktree'), queuePath, queueParent, plannerSessionId, roundDigest },
        reuseReviewerSession: true,
      });
      assert.deepEqual(fs.readdirSync(fx.dir), []);
      const plan = flow.phases.find((phase) => phase.id === 'plan');
      assert.ok(plan);
      for (const tool of ['read', 'grep', 'find', 'ls', 'bash']) assert.ok(plan.tools.includes(tool));
      assert.equal(plan.session.id, '{args.plannerSessionId}');
      assert.equal(flow.args.plannerSessionId.default, plannerSessionId);
      assert.equal(flow.args.roundDigest.default, roundDigest);
      assert.equal(plan.session.cleanup, 'run');
      assert.deepEqual(plan.supervisor, { target: 'parent', timeoutMs: 600000 });
      assert.ok(plan.task.includes('contact_supervisor') && plan.task.includes('need_decision'));
      assert.equal(plan.idempotent, false);
      for (const phase of flow.phases.filter((item) => item.type === 'agent')) {
        assert.equal(phase.output, undefined, `flow.json:${phase.id} output`);
        assert.equal(phase.expect, undefined, `flow.json:${phase.id} expect`);
      }
      const finalCycle = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs/plans/taskflow-pilot/mvp/final-cycle.json'), 'utf8'));
      for (const phase of finalCycle.phases.filter((item) => item.type === 'agent')) {
        assert.equal(phase.output, undefined, `final-cycle.json:${phase.id} output`);
        assert.equal(phase.expect, undefined, `final-cycle.json:${phase.id} expect`);
      }
      const renderedTask = plan.task.replace(/\{args\.(\w+)\}/g, (original, key) => flow.args[key]?.default ?? original);
      for (const text of ['ROUND DIGEST', roundDigest, queuePath, queueParent, taskId, 'bd create', 'dep', 'label']) assert.ok(renderedTask.includes(text), `missing ${text}`);
      const repair = flow.phases.find((phase) => phase.id === 'final-cycles').def.phases[0].def;
      for (const phase of repair.phases.filter((phase) => phase.type === 'agent' && phase.id.startsWith('review-'))) {
        assert.ok(phase.session);
        assert.equal(phase.cache, undefined);
      }
      assert.ok(!flow.phases.some((phase) => phase.id === 'plan-apply'));
      assert.ok(flow.phases.find((phase) => phase.id === 'diff').dependsOn.includes('plan'));
    } finally {
      fx.cleanup();
    }
  }));
  t.diagnostic(`fast-check seed ${SEED}, ${cases} inline planner flows`);
});
