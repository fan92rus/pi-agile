import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeCampaignReport } from '../docs/plans/taskflow-pilot/campaign/report.mjs';

// Group 6.2 (k2eg.11): a red or skipped integration makes the campaign status non-merged and is
// named in the summary; a green integration with green leaves stays merged; an empty runId cannot
// bind the integration to a run, so it is forced ok:false.
const GREEN_LEAF = { status: 'merged', commit: 'abc123', merged: true, brClosed: true, needsAttention: null, blockers: [] };

function setup(t, { runId = 'run-x', integration, campaignName = 'wave-x', phaseStatus = 'done' } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-report-integration-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const results = path.join(repo, '.pi', 'taskflows', 'results');
  fs.mkdirSync(results, { recursive: true });
  const leafName = runId ? `T-OK.${runId}.json` : 'T-OK.json';
  fs.writeFileSync(path.join(results, leafName), JSON.stringify(GREEN_LEAF));
  if (integration !== undefined) {
    fs.writeFileSync(path.join(results, 'campaign-integration.json'), JSON.stringify(integration));
  }
  // Run state marks the campaign-integration phase so the fold's phase-presence condition can hold.
  const runs = path.join(repo, '.pi', 'taskflows', 'runs', campaignName);
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, `${runId || 'newest'}.json`), JSON.stringify({
    phases: { 'campaign-integration': { status: phaseStatus } },
  }));
  return { repo, campaignName };
}

test('a green integration with green leaves keeps the campaign merged', (t) => {
  const { repo, campaignName } = setup(t, { runId: 'run-x', integration: { runId: 'run-x', ok: true } });
  const { summary, failed } = writeCampaignReport({ repo, taskIds: 'T-OK', campaignName, runId: 'run-x' });
  assert.equal(failed, false);
  assert.equal(summary.status, 'merged');
  assert.equal(summary.integration.ok, true);
  assert.equal(summary.warning, undefined, 'a green integration adds no warning');
});

test('a red integration folds into failed and is named in the summary', (t) => {
  const { repo, campaignName } = setup(t, { runId: 'run-x', integration: { runId: 'run-x', ok: false, reason: 'integration suite red' } });
  const { summary, failed } = writeCampaignReport({ repo, taskIds: 'T-OK', campaignName, runId: 'run-x' });
  assert.equal(failed, true);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.integration.ok, false);
  assert.match(summary.warning ?? '', /integration did not pass in this run/);
  assert.match(summary.warning ?? '', /integration suite red/);
});

test('a skipped integration (phase present, not done) folds into failed and is named in the summary', (t) => {
  const { repo, campaignName } = setup(t, { runId: 'run-x', phaseStatus: 'skipped' });
  const { summary, failed } = writeCampaignReport({ repo, taskIds: 'T-OK', campaignName, runId: 'run-x' });
  assert.equal(failed, true);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.integration.ok, false);
  assert.match(summary.warning ?? '', /integration did not pass in this run/);
});

test('the legacy queue path without a campaign-integration phase is not failed by the fold', (t) => {
  // dynamic-report / queue shape: no run-state carrying a campaign-integration phase. The fold's
  // condition is the phase's presence, so this path is left unfaild (group 6.2 option (b)).
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-report-legacy-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const results = path.join(repo, '.pi', 'taskflows', 'results');
  fs.mkdirSync(results, { recursive: true });
  fs.writeFileSync(path.join(results, 'T-OK.json'), JSON.stringify(GREEN_LEAF));
  const { summary, failed } = writeCampaignReport({ repo, taskIds: 'T-OK', campaignName: 'wave-legacy' });
  assert.equal(failed, false, 'the fold does not apply when no campaign-integration phase exists');
  assert.equal(summary.status, 'merged');
  assert.equal(summary.warning, undefined);
});

test('an empty runId cannot bind the integration, so it is forced ok:false and the campaign fails', (t) => {
  // Even a green integration artifact is ignored: with no runId there is nothing to bind it to.
  const { repo, campaignName } = setup(t, { runId: '', integration: { runId: '', ok: true } });
  const { summary, failed } = writeCampaignReport({ repo, taskIds: 'T-OK', campaignName, runId: '' });
  assert.equal(failed, true);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.integration.ok, false);
  assert.match(summary.warning ?? '', /integration did not pass in this run/);
});
