import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQueuedLeafDef } from '../extensions/pi-agile/campaign.ts';

const leaf = { id: 'pi-agile-dbg', title: 'debug', description: 'Files: a.mjs\nAcceptance: passes' };
const values = {
  repo: 'D:/repo',
  worktreeCwd: 'D:/repo-worktree',
  queuePath: 'D:/repo/queue.json',
  queueParent: 'PARENT',
  plannerSessionId: 'tf-leaf-mvp-pi-agile-dbg-planner',
  roundDigest: 'digest',
};

function phaseSets(def) {
  const cycle = def.phases.find((phase) => phase.id === 'final-cycles').def.phases[0].def;
  return { main: def.phases, cycle: cycle.phases };
}

function reviewerPhases(def) {
  const { main, cycle } = phaseSets(def);
  return [...main, ...cycle].filter((phase) => phase.type === 'agent' && phase.id.startsWith('review-'));
}

function sessionPhases(def) {
  const { main, cycle } = phaseSets(def);
  return [...main, ...cycle].filter((phase) => phase.type === 'agent' && phase.session);
}

test('normal leaf runs keep no reviewer transcripts and delete their own sessions', async () => {
  const { def } = await buildQueuedLeafDef(leaf, { values });
  const reviewers = reviewerPhases(def);
  assert.equal(reviewers.length, 4, 'two reviewers in the leaf and two in final-cycle');
  assert.ok(reviewers.every((phase) => !phase.session), 'reviewers are ephemeral unless debug is requested');
  const sessions = sessionPhases(def);
  assert.ok(sessions.length >= 4, 'worker, planner, fix and final-fix still have continuity sessions');
  assert.ok(
    sessions.every((phase) => phase.session.cleanup === 'run'),
    'normal sessions must be deleted at terminal state, not stored forever',
  );
});

test('debug leaf runs record every reviewer with a fresh, run-scoped session', async () => {
  const { def } = await buildQueuedLeafDef(leaf, { values, debug: true });
  const reviewers = reviewerPhases(def);
  assert.ok(reviewers.every((phase) => phase.session), 'every reviewer must have a session in debug mode');
  for (const phase of reviewers) {
    assert.equal(phase.session.mode, 'fresh', `${phase.id} must not reuse a transcript across cycles`);
    assert.equal(phase.session.cleanup, 'run', `${phase.id} must only survive while TASKFLOW_DEBUG is set`);
    assert.equal(phase.session.key, phase.id, `${phase.id} key must be stable and run-scoped`);
  }
  assert.ok(
    sessionPhases(def).every((phase) => phase.session.cleanup === 'run'),
    'debug keeps sessions via TASKFLOW_DEBUG, not by making them permanent in the flow',
  );
});
