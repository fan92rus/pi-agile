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

test('guardrailConflict names the rule for a positive bd command requirement', () => {
  const conflict = guardrailConflict('run bd show after timeout');
  assert.equal(conflict.rule, 1);
  assert.match(conflict.text, /bd show/);
});

test('guardrailConflict ignores negative mentions of prohibited actions', () => {
  assert.equal(guardrailConflict('no bd calls from worker'), null);
  assert.equal(guardrailConflict('worker must not commit'), null);
  assert.equal(guardrailConflict('does not git push the branch'), null);
});

test('guardrailConflict does not let an earlier negation hide a later prohibited clause', () => {
  assert.equal(guardrailConflict('Do not call bd show, then run bd update to close the task').rule, 1);
  assert.equal(guardrailConflict('no bd calls from worker; run bd show after timeout').rule, 1);
  assert.equal(guardrailConflict('Do not call bd show and never push'), null);
});

test('guardrailConflict catches commit, push and reset-hard requirements', () => {
  assert.equal(guardrailConflict('git push the branch').rule, 3);
  assert.equal(guardrailConflict('git commit the patch').rule, 2);
  assert.equal(guardrailConflict('reset --hard the tree').rule, 4);
});

test('buildCampaignDef refuses a leaf whose acceptance contradicts guardrail rule (1)', async () => {
  await assert.rejects(buildFor('run bd show after timeout'), (error) =>
    /leaf T: acceptance contradicts guardrail rule \(1\)/.test(error.message) && /bd show/.test(error.message));
});

test('buildCampaignDef accepts a leaf that only forbids bd calls', async () => {
  const { leafIds } = await buildFor('no bd calls from worker');
  assert.deepEqual(leafIds, ['T']);
});
