import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'report.mjs');

function tempRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-report-'));
}

function run(repo, taskList, campaignName, flowRoot, runId) {
  const args = [script, repo, taskList];
  if (runId) {
    args.push(campaignName || '', flowRoot || '');
    args.push(runId);
  } else {
    if (campaignName) args.push(campaignName);
    if (flowRoot) args.push(flowRoot);
  }
  return spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', windowsHide: true });
}

function result(status) {
  return {
    status,
    commit: status === 'merged' ? 'abc123' : null,
    merged: status === 'merged',
    brClosed: status === 'merged',
    needsAttention: status === 'merged' ? null : 'attention',
    blockers: status === 'merged' ? [] : ['blocker'],
  };
}

test('campaign report prints a merged summary and writes the campaign artifact', () => {
  const repo = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-OK.run-ok.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({ runId: 'run-ok', ok: true }));
    const okRuns = path.join(repo, '.pi', 'taskflows', 'runs', 'wave-ok');
    fs.mkdirSync(okRuns, { recursive: true });
    fs.writeFileSync(path.join(okRuns, 'run-ok.json'), JSON.stringify({ phases: { 'campaign-integration': { status: 'done' } } }));

    const runResult = run(repo, 'T-OK', 'wave-ok', undefined, 'run-ok');
    assert.equal(runResult.status, 0, runResult.stderr);
    const printed = JSON.parse(runResult.stdout);
    assert.equal(printed.status, 'merged');
    assert.equal(printed.tasks[0].taskId, 'T-OK');
    assert.equal(printed.tasks[0].merged, true);
    assert.equal(printed.tasks[0].brClosed, true);
    assert.equal(printed.tasks[0].needsAttention, null);
    assert.deepEqual(printed.tasks[0].blockers, []);

    const artifact = JSON.parse(fs.readFileSync(path.join(results, 'campaign-wave-ok.json'), 'utf8'));
    assert.deepEqual(artifact, printed);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report reads the result stamped for this campaign only', () => {
  const repo = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T.run-a.json'), JSON.stringify(result('failed')));
    fs.writeFileSync(path.join(results, 'T.run-b.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'T.json'), JSON.stringify(result('failed')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({ runId: 'run-b', ok: true }));
    const stampRuns = path.join(repo, '.pi', 'taskflows', 'runs', 'wave');
    fs.mkdirSync(stampRuns, { recursive: true });
    fs.writeFileSync(path.join(stampRuns, 'run-b.json'), JSON.stringify({ phases: { 'campaign-integration': { status: 'done' } } }));

    const b = run(repo, 'T', 'wave', undefined, 'run-b');
    assert.equal(b.status, 0, b.stderr);
    assert.equal(JSON.parse(b.stdout).status, 'merged');
    assert.equal(JSON.parse(b.stdout).tasks[0].file.endsWith('T.run-b.json'), true);
    const scopedSummary = path.join(results, 'campaign-wave.run-b.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(scopedSummary, 'utf8')), JSON.parse(b.stdout));

    const a = run(repo, 'T', undefined, undefined, 'run-a');
    assert.equal(JSON.parse(a.stdout).status, 'failed');
    assert.equal(JSON.parse(a.stdout).tasks[0].file.endsWith('T.run-a.json'), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report backfills token usage from the run state', () => {
  const repo = tempRepo();
  const flowRoot = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    const leafFile = path.join(results, 'T-OK.run-tok.json');
    fs.writeFileSync(leafFile, JSON.stringify({ ...result('merged'), freshTokens: 999, cacheReadTokens: 999 }));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({ runId: 'run-tok', ok: true }));
    const runs = path.join(flowRoot, '.pi', 'taskflows', 'runs', 'wave-tokens');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'run-tok.json'), JSON.stringify({
      phases: { 'leaf-T-OK': { usage: { input: 100, output: 20, cacheRead: 300 } }, 'campaign-integration': { status: 'done' } },
    }));

    const runResult = run(repo, 'T-OK', 'wave-tokens', flowRoot, 'run-tok');
    assert.equal(runResult.status, 0, runResult.stderr);
    const printed = JSON.parse(runResult.stdout);
    assert.deepEqual(printed.tokens, { fresh: 120, cacheRead: 300 });
    assert.deepEqual(printed.tasks[0].tokens, { fresh: 120, cacheRead: 300 });
    const leaf = JSON.parse(fs.readFileSync(leafFile, 'utf8'));
    assert.equal(leaf.freshTokens, 120);
    assert.equal(leaf.cacheReadTokens, 300);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(flowRoot, { recursive: true, force: true });
  }
});

test('campaign report overrides stale tokens even when actual usage is zero', () => {
  const repo = tempRepo();
  const flowRoot = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    const leafFile = path.join(results, 'T-ZERO.run-zero.json');
    fs.writeFileSync(leafFile, JSON.stringify({ ...result('merged'), freshTokens: 999, cacheReadTokens: 999 }));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({ runId: 'run-zero', ok: true }));
    const runs = path.join(flowRoot, '.pi', 'taskflows', 'runs', 'wave-zero');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'run-zero.json'), JSON.stringify({
      phases: { 'leaf-T-ZERO': { usage: { input: 0, output: 0, cacheRead: 0 } }, 'campaign-integration': { status: 'done' } },
    }));

    const runResult = run(repo, 'T-ZERO', 'wave-zero', flowRoot, 'run-zero');
    assert.equal(runResult.status, 0, runResult.stderr);
    const printed = JSON.parse(runResult.stdout);
    assert.deepEqual(printed.tasks[0].tokens, { fresh: 0, cacheRead: 0 });
    const leaf = JSON.parse(fs.readFileSync(leafFile, 'utf8'));
    assert.equal(leaf.freshTokens, 0);
    assert.equal(leaf.cacheReadTokens, 0);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(flowRoot, { recursive: true, force: true });
  }
});

test('campaign report rejects merged leaves with attention or blockers', () => {
  for (const [name, overrides] of [
    ['attention', { needsAttention: 'review required' }],
    ['blockers', { blockers: ['unresolved blocker'] }],
  ]) {
    const repo = tempRepo();
    try {
      const results = path.join(repo, '.pi', 'taskflows', 'results');
      fs.mkdirSync(results, { recursive: true });
      fs.writeFileSync(path.join(results, `T-${name}.json`), JSON.stringify({ ...result('merged'), ...overrides }));
      const runResult = run(repo, `T-${name}`, `wave-${name}`);
      assert.equal(runResult.status, 1, `${name} must prevent a merged campaign`);
      const printed = JSON.parse(runResult.stdout);
      assert.equal(printed.status, 'failed');
      assert.equal(printed.tasks[0].status, 'merged');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }
});

test('campaign report writes the artifact even when a leaf failed', () => {
  const repo = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-OK.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'T-BAD.json'), JSON.stringify(result('failed')));

    const runResult = run(repo, 'T-OK,T-BAD', 'wave-bad');
    assert.equal(runResult.status, 1);
    const printed = JSON.parse(runResult.stdout);
    assert.equal(printed.status, 'failed');
    assert.equal(printed.tasks[1].needsAttention, 'attention');

    const artifact = JSON.parse(fs.readFileSync(path.join(results, 'campaign-wave-bad.json'), 'utf8'));
    assert.deepEqual(artifact, printed);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report creates the results directory for the artifact', () => {
  const repo = tempRepo();
  try {
    const runResult = run(repo, 'T-MISSING', 'wave-missing');
    assert.equal(runResult.status, 1);
    const printed = JSON.parse(runResult.stdout);
    assert.equal(printed.status, 'failed');
    assert.equal(printed.tasks[0].status, 'missing');

    const artifact = path.join(repo, '.pi', 'taskflows', 'results', 'campaign-wave-missing.json');
    assert.ok(fs.existsSync(artifact));
    assert.deepEqual(JSON.parse(fs.readFileSync(artifact, 'utf8')), printed);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report rejects an unsafe campaign name before printing', () => {
  const repo = tempRepo();
  try {
    const runResult = run(repo, 'T-OK', '../escape');
    assert.notEqual(runResult.status, 0);
    assert.equal(runResult.stdout, '');
    assert.match(runResult.stderr, /campaignName must contain only/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report rejects unsafe task ids', () => {
  const repo = tempRepo();
  try {
    const runResult = run(repo, '../secret', 'wave-unsafe');
    assert.notEqual(runResult.status, 0);
    assert.equal(runResult.stdout, '');
    assert.match(runResult.stderr, /task ids must contain only/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('campaign report rejects stale integration evidence when current phase was skipped', () => {
  const repo = tempRepo();
  const flowRoot = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-OK.run-current.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({
      runId: 'run-old', ok: true, command: 'npm run test:integration', exitCode: 0, tail: '3/3 passing',
    }));
    const runs = path.join(flowRoot, '.pi', 'taskflows', 'runs', 'wave-stale');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'run-current.json'), JSON.stringify({
      phases: { 'campaign-integration': { status: 'skipped' } },
    }));

    const output = run(repo, 'T-OK', 'wave-stale', flowRoot, 'run-current');
    // Group 6.2: a stale/skipped integration now folds into a failed campaign, not a merged one.
    assert.equal(output.status, 1, output.stderr);
    const printed = JSON.parse(output.stdout);
    assert.equal(printed.status, 'failed');
    const integration = printed.integration;
    assert.equal(integration.ok, false);
    assert.match(integration.reason, /did not complete successfully/);
    assert.doesNotMatch(JSON.stringify(integration), /3\/3 passing/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(flowRoot, { recursive: true, force: true });
  }
});

test('campaign report accepts current-run integration evidence', () => {
  const repo = tempRepo();
  const flowRoot = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-OK.run-current.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({
      runId: 'run-current', ok: true, command: 'npm run test:integration', exitCode: 0,
    }));
    const runs = path.join(flowRoot, '.pi', 'taskflows', 'runs', 'wave-current');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'run-current.json'), JSON.stringify({
      phases: { 'campaign-integration': { status: 'done' } },
    }));

    const output = run(repo, 'T-OK', 'wave-current', flowRoot, 'run-current');
    assert.equal(output.status, 0, output.stderr);
    assert.deepEqual(output.stdout && JSON.parse(output.stdout).integration, {
      runId: 'run-current', ok: true, command: 'npm run test:integration', exitCode: 0,
    });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(flowRoot, { recursive: true, force: true });
  }
});

test('campaign report accepts integration evidence when tailRunId differs from run-state filename', () => {
  const repo = tempRepo();
  const flowRoot = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    fs.writeFileSync(path.join(results, 'T-OK.tail-9f77.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({
      runId: 'tail-9f77', ok: true, command: 'npm run test:integration', exitCode: 0,
    }));
    const runs = path.join(flowRoot, '.pi', 'taskflows', 'runs', 'wave-tail');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'tf-run-1.json'), JSON.stringify({
      phases: { 'campaign-integration': { status: 'done' } },
    }));

    const output = run(repo, 'T-OK', 'wave-tail', flowRoot, 'tail-9f77');
    assert.equal(output.status, 0, output.stderr);
    assert.deepEqual(output.stdout && JSON.parse(output.stdout).integration, {
      runId: 'tail-9f77', ok: true, command: 'npm run test:integration', exitCode: 0,
    });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(flowRoot, { recursive: true, force: true });
  }
});

test('campaign report surfaces operator WIP retained in a stash (2026-12-03)', () => {
  const repo = tempRepo();
  try {
    const results = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(results, { recursive: true });
    const stash = { status: 'stash-retained', reason: 'conflict', wip: ['main.txt'], recover: 'git stash pop' };
    fs.writeFileSync(path.join(results, 'T-STASH.run-stash.json'), JSON.stringify({ ...result('merged'), operatorStash: stash }));
    fs.writeFileSync(path.join(results, 'T-CLEAN.run-stash.json'), JSON.stringify(result('merged')));
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify({ runId: 'run-stash', ok: true }));
    const stashRuns = path.join(repo, '.pi', 'taskflows', 'runs', 'wave-stash');
    fs.mkdirSync(stashRuns, { recursive: true });
    fs.writeFileSync(path.join(stashRuns, 'run-stash.json'), JSON.stringify({ phases: { 'campaign-integration': { status: 'done' } } }));

    const runResult = run(repo, 'T-STASH,T-CLEAN', 'wave-stash', undefined, 'run-stash');
    assert.equal(runResult.status, 0, runResult.stderr);
    const printed = JSON.parse(runResult.stdout);
    assert.equal(printed.status, 'merged');
    assert.deepEqual(printed.operatorStashes, [{ taskId: 'T-STASH', ...stash }]);
    assert.match(printed.warning, /remains in the base repo's git stash/);
    assert.equal(printed.tasks[0].operatorStash.status, 'stash-retained');
    assert.equal(printed.tasks[1].operatorStash, undefined);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
