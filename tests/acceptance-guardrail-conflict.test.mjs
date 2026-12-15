import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import { guardrailConflict } from '../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs';
import { buildCampaignDef } from '../extensions/pi-agile/campaign.ts';

const row = (id, acceptance) => ({
  id, title: id, status: 'open', description: `Files: ${id}.ts\nAcceptance: ${acceptance}`,
});

function buildFor(acceptance) {
  const repo = path.join(os.tmpdir(), 'acceptance-guardrail-fixture');
  const run = async (args) => {
    if (args[0] === 'show') return JSON.stringify([row('T', acceptance)]);
    return JSON.stringify([]);
  };
  return buildCampaignDef({
    repo, testCommand: 'npm run gate', tasks: ['T'], concurrency: 1,
    worktreeRoot: path.join(os.tmpdir(), 'acceptance-guardrail-worktrees'),
  }, { run });
}

test('guardrailConflict names the rule for a positive br command requirement', () => {
  const conflict = guardrailConflict('run br show after timeout');
  assert.equal(conflict.rule, 1);
  assert.match(conflict.text, /br show/);
});

test('guardrailConflict ignores negative mentions of prohibited actions', () => {
  assert.equal(guardrailConflict('no br calls from worker'), null);
  assert.equal(guardrailConflict('worker must not commit'), null);
  assert.equal(guardrailConflict('does not git push the branch'), null);
});

test('guardrailConflict does not let an earlier negation hide a later prohibited clause', () => {
  assert.equal(guardrailConflict('Do not call br show, then run br update to close the task').rule, 1);
  assert.equal(guardrailConflict('no br calls from worker; run br show after timeout').rule, 1);
  assert.equal(guardrailConflict('Do not call br show and never push'), null);
});

test('guardrailConflict catches commit, push and reset-hard requirements', () => {
  assert.equal(guardrailConflict('git push the branch').rule, 3);
  assert.equal(guardrailConflict('git commit the patch').rule, 2);
  assert.equal(guardrailConflict('reset --hard the tree').rule, 4);
});

test('buildCampaignDef refuses a leaf whose acceptance contradicts guardrail rule (1)', async () => {
  await assert.rejects(buildFor('run br show after timeout'), (error) =>
    /leaf T: acceptance contradicts guardrail rule \(1\)/.test(error.message) && /br show/.test(error.message));
});

test('buildCampaignDef accepts a leaf that only forbids br calls', async () => {
  const { leafIds } = await buildFor('no br calls from worker');
  assert.deepEqual(leafIds, ['T']);
});

test('guardrailConflict recognises the widened negation class in both directions', () => {
  // r9-A9: prohibitive text with an uncovered negation used to read as a requirement.
  assert.equal(guardrailConflict('workers cannot run git push'), null);
  assert.equal(guardrailConflict("workers can't push to the remote"), null);
  assert.equal(guardrailConflict("the worker won't commit the patch"), null);
  assert.equal(guardrailConflict('workers shall not reset --hard the tree'), null);
  // Controls: positives without a negation still flag; a bare 'shall'/'must run' never negates.
  assert.equal(guardrailConflict('workers must run git push').rule, 3);
  assert.equal(guardrailConflict('the worker shall commit the patch').rule, 2);
});
