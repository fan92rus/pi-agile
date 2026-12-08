// pi-agile-7c6.4: corrupt artifacts must produce diagnostics, not silent drops.
//
// Every test runs the real report scripts against real fixture files. Each assertion set pins
// behavior the old unguarded/silent paths could not produce, so reverting a guard turns the
// named test red (acceptance (4), mutation-proven against the old code — verified by running
// this file against the pre-fix scripts from git).
//
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const campaignDir = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign');
const dynamicReport = path.join(campaignDir, 'dynamic-report.mjs');
const campaignReport = path.join(campaignDir, 'report.mjs');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function dynamicFixture(name, slotNames) {
  const dir = tempDir('corrupt-artifacts-');
  const stateDir = path.join(dir, '.pi', 'taskflows', 'state');
  const slotArtifactDir = path.join(stateDir, 'slots');
  const resultsDir = path.join(dir, '.pi', 'taskflows', 'results');
  fs.mkdirSync(slotArtifactDir, { recursive: true });
  fs.mkdirSync(resultsDir, { recursive: true });
  const config = {
    name, repo: dir, flowProjectRoot: dir,
    slotArtifactDir, slots: slotNames,
    epicId: 'E-1', epicPlanApplyPath: path.join(stateDir, 'epic-plan-apply.json'),
    queuePath: path.join(stateDir, `queue-${name}.json`),
  };
  const configPath = path.join(stateDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  const runScript = (script, ...args) => spawnSync(process.execPath, [path.join(campaignDir, script), configPath, ...args], { encoding: 'utf8', windowsHide: true });
  const run = () => runScript('dynamic-report.mjs');
  return {
    dir, config, configPath, slotArtifactDir, resultsDir, run, runScript,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const mergedResult = { status: 'merged', merged: true, brClosed: true, needsAttention: null, blockers: [] };

// ---------------------------------------------------------------------------
// Acceptance (1): unreadable or non-object slot artifacts are explicit
// failed-slot diagnostics (file name + parse error) and reporting continues.
// ---------------------------------------------------------------------------

test('corrupt slot artifact is an explicit failed-slot diagnostic and reporting continues', (t) => {
  const fx = dynamicFixture('corrupt-slot', ['slot-0', 'slot-1']);
  t.after(fx.cleanup);
  try {
    fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-0.json'), JSON.stringify({ slot: 0, phaseId: 'leaf-slot-0', taskId: 'D-1', ready: true }));
    fs.writeFileSync(path.join(fx.resultsDir, 'D-1.json'), JSON.stringify(mergedResult));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-1.json'), '{broken');

    const report = fx.run();
    // The old unguarded JSON.parse crashed the phase here with a SyntaxError and printed
    // nothing; the report must stay parseable and keep the healthy slot in it.
    assert.equal(report.status, 1, `expected a failed campaign, got ${report.status}: ${report.stderr}`);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.ok(Array.isArray(summary.failedSlots), 'failedSlots diagnostic missing');
    assert.equal(summary.failedSlots.length, 1);
    assert.equal(summary.failedSlots[0].slot, 'slot-1');
    assert.equal(summary.failedSlots[0].file, path.join(fx.slotArtifactDir, 'slot-1.json'));
    assert.match(summary.failedSlots[0].error, /unreadable slot artifact/);
    assert.ok(summary.tasks.some((row) => row.taskId === 'D-1'), 'reporting must continue for healthy slots');
    assert.match(summary.reason, /unreadable slot artifacts/);
    const artifact = JSON.parse(fs.readFileSync(path.join(fx.resultsDir, 'campaign-corrupt-slot.json'), 'utf8'));
    assert.deepEqual(artifact, summary);
  } finally { fx.cleanup(); }
});

test('non-object slot artifacts (null, bare string) produce failed-slot diagnostics', (t) => {
  const fx = dynamicFixture('bad-slot-shape', ['slot-0', 'slot-1']);
  t.after(fx.cleanup);
  try {
    fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: [], active: [], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-0.json'), 'null');
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-1.json'), '"just text"');

    const report = fx.run();
    // Old code: `null` threw an unguarded TypeError on artifact.taskId; a bare string was
    // silently skipped. Both must now be explicit diagnostics.
    assert.equal(report.status, 1, report.stderr);
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.equal(summary.failedSlots.length, 2, 'every non-object slot artifact must be diagnosed');
    for (const row of summary.failedSlots) {
      assert.match(row.error, /not a JSON object/);
      assert.ok(fs.existsSync(row.file), 'diagnostic must name a real file');
    }
    assert.match(summary.reason, /unreadable slot artifacts/);
    assert.match(summary.reason, /no dynamic slot selected a task/);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// Acceptance (2): a corrupt per-task result.json no longer silently drops the
// id from queue.active; an artifact-error entry is written and the queue can
// never remain stuck without a visible reason.
// ---------------------------------------------------------------------------

test('non-object result.json releases the queue slot with an artifact-error entry', (t) => {
  const fx = dynamicFixture('corrupt-result', ['slot-0']);
  t.after(fx.cleanup);
  try {
    fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: [], active: ['D-1'], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-0.json'), JSON.stringify({ slot: 0, taskId: 'D-1', ready: true }));
    // Valid JSON but not an object: old code fell through isMerged and left D-1 stuck in
    // queue.active with no visible reason.
    fs.writeFileSync(path.join(fx.resultsDir, 'D-1.json'), 'null');

    const report = fx.run();
    assert.equal(report.status, 1, report.stderr);
    const queue = JSON.parse(fs.readFileSync(fx.config.queuePath, 'utf8'));
    assert.deepEqual(queue.active, [], 'a corrupt result must never leave the id stuck in queue.active');
    assert.deepEqual(queue.failed, ['D-1']);
    const rewritten = JSON.parse(fs.readFileSync(path.join(fx.resultsDir, 'D-1.json'), 'utf8'));
    assert.equal(rewritten.status, 'failed');
    assert.match(rewritten.error, /not a JSON object/);
    assert.equal(rewritten.invalidResult, 'null', 'the corrupt artifact must be preserved for diagnosis');
    const summary = JSON.parse(report.stdout);
    assert.deepEqual(summary.queue.failed, ['D-1'], 'the summary must expose why the id left the active queue');
  } finally { fx.cleanup(); }
});

test('parse-broken result.json is visible in the summary queue state', (t) => {
  const fx = dynamicFixture('broken-result', ['slot-0']);
  t.after(fx.cleanup);
  try {
    fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: [], active: ['D-1'], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-0.json'), JSON.stringify({ slot: 0, taskId: 'D-1', ready: true }));
    fs.writeFileSync(path.join(fx.resultsDir, 'D-1.json'), '{broken');

    const report = fx.run();
    assert.equal(report.status, 1, report.stderr);
    const queue = JSON.parse(fs.readFileSync(fx.config.queuePath, 'utf8'));
    assert.deepEqual(queue.active, []);
    assert.deepEqual(queue.failed, ['D-1']);
    const rewritten = JSON.parse(fs.readFileSync(path.join(fx.resultsDir, 'D-1.json'), 'utf8'));
    assert.equal(rewritten.status, 'failed');
    assert.equal(rewritten.error, 'invalid result JSON');
    const summary = JSON.parse(report.stdout);
    assert.deepEqual(summary.queue.failed, ['D-1'], 'queue.failed must be visible in the summary, not hidden');
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// Acceptance (3): blockers/status fields are treated as arrays only; a string
// or number in a corrupt artifact cannot turn a failed leaf into ok.
// ---------------------------------------------------------------------------

test('campaign report refuses merged status when blockers is a corrupt non-array', (t) => {
  for (const [name, blockers] of [['number', 0], ['boolean', false], ['string', ''], ['null', null]]) {
    const repo = tempDir('corrupt-artifacts-');
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-CORRUPT.json'), JSON.stringify({
      status: 'merged', merged: true, brClosed: true, needsAttention: null, blockers,
    }));

    const output = spawnSync(process.execPath, [campaignReport, repo, 'T-CORRUPT', `wave-corrupt-${name}`], { encoding: 'utf8', windowsHide: true });
    // Old code: (!blockers || ...) treated falsy non-arrays as "no blockers" and printed a
    // green merged summary over a corrupt artifact.
    assert.equal(output.status, 1, `blockers=${JSON.stringify(blockers)} must prevent a merged campaign`);
    const printed = JSON.parse(output.stdout);
    assert.equal(printed.status, 'failed');
    assert.deepEqual(printed.tasks[0].blockers, [], 'a corrupt blockers field must not leak into the row');
  }
});

test('dynamic-report queue drain refuses a corrupt blockers artifact', (t) => {
  const fx = dynamicFixture('corrupt-blockers', ['slot-0']);
  t.after(fx.cleanup);
  try {
    fs.writeFileSync(fx.config.queuePath, JSON.stringify({ version: 2, pending: [], active: ['D-1'], completed: [], skipped: [] }));
    fs.writeFileSync(path.join(fx.slotArtifactDir, 'slot-0.json'), JSON.stringify({ slot: 0, taskId: 'D-1', ready: true }));
    // Merged-looking artifact with a falsy non-array blockers: old isMerged() accepted it and
    // moved D-1 to completed over a corrupt artifact.
    fs.writeFileSync(path.join(fx.resultsDir, 'D-1.json'), JSON.stringify({
      status: 'merged', merged: true, brClosed: true, needsAttention: null, blockers: 0,
    }));

    const report = fx.run();
    assert.equal(report.status, 1, 'a corrupt blockers artifact must not drain the queue');
    const summary = JSON.parse(report.stdout);
    assert.equal(summary.status, 'failed');
    assert.deepEqual(summary.queue.active, ['D-1'], 'the id must not reach completed on a corrupt artifact');
    assert.deepEqual(summary.queue.completed, []);
    assert.match(summary.reason, /queue is not clean/);
  } finally { fx.cleanup(); }
});

test('campaign report reports a non-object result as invalid-artifact instead of crashing', (t) => {
  const repo = tempDir('corrupt-artifacts-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const results = path.join(repo, '.pi', 'taskflows', 'results');
  fs.mkdirSync(results, { recursive: true });
  fs.writeFileSync(path.join(results, 'T-NULL.json'), 'null');

  const output = spawnSync(process.execPath, [campaignReport, repo, 'T-NULL', 'wave-null'], { encoding: 'utf8', windowsHide: true });
  // Old code: result.status on null threw a TypeError and printed nothing to stdout.
  assert.equal(output.status, 1);
  const printed = JSON.parse(output.stdout);
  assert.equal(printed.status, 'failed');
  assert.equal(printed.tasks[0].status, 'invalid-artifact');
  assert.match(printed.tasks[0].error, /not a JSON object/);
});

// pi-agile-7c6.8: top-level queue.json reads must diagnose corrupt input rather than expose
// SyntaxError/TypeError stacks or swallow the parse reason.
const brokenQueue = '{"pending": [';
const nonObjectQueues = ['null', '[]', '"text"', '42'];

function assertQueueError(result, fx, message) {
  assert.equal(result.status, 1, `expected phase failure, got ${result.status}: ${result.stderr}`);
  assert.ok(result.stderr.includes(fx.config.queuePath), `diagnostic must name queue file: ${result.stderr}`);
  assert.match(result.stderr, message);
  assert.doesNotMatch(result.stderr, /SyntaxError|TypeError/);
}

test('dynamic-report diagnoses invalid-JSON and non-object queue files', (t) => {
  for (const [index, contents] of [brokenQueue, ...nonObjectQueues].entries()) {
    const fx = dynamicFixture(`bad-queue-report-${index}`, ['slot-0']);
    t.after(fx.cleanup);
    fs.writeFileSync(fx.config.queuePath, contents);
    const result = fx.run();
    assertQueueError(result, fx, contents === brokenQueue ? /cannot read queue.*Unexpected end of JSON input/ : /is not a JSON object/);
  }
});

test('prepare-slot diagnoses invalid-JSON and non-object queue files', (t) => {
  for (const [index, contents] of [brokenQueue, ...nonObjectQueues].entries()) {
    const fx = dynamicFixture(`bad-queue-slot-${index}`, ['slot-0']);
    t.after(fx.cleanup);
    fs.writeFileSync(fx.config.queuePath, contents);
    const result = fx.runScript('prepare-slot.mjs', '0');
    assertQueueError(result, fx, contents === brokenQueue ? /cannot read queue.*Unexpected end of JSON input/ : /is not a JSON object/);
  }
});

test('epic-plan-apply diagnoses invalid-JSON and non-object queue files', (t) => {
  for (const [index, contents] of [brokenQueue, ...nonObjectQueues].entries()) {
    const fx = dynamicFixture(`bad-queue-epic-${index}`, ['slot-0']);
    t.after(fx.cleanup);
    fs.writeFileSync(fx.config.queuePath, contents);
    const result = fx.runScript('epic-plan-apply.mjs', 'NEW-1');
    assertQueueError(result, fx, contents === brokenQueue ? /cannot read queue.*Unexpected end of JSON input/ : /is not a JSON object/);
  }
});