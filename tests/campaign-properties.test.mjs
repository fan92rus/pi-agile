import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';

const repoRoot = path.resolve('.');
const campaignDir = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign');
const SEED = Number(process.env.CAMPAIGN_PROPERTY_SEED ?? 20261129);
const RUNS = 8;

function check(property, params = {}) {
  return fc.assert(property, { numRuns: RUNS, seed: SEED, ...params });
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
            status: merged ? 'merged' : 'failed', merged, brClosed: merged,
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

