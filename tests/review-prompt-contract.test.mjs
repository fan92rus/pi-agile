import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const flow = JSON.parse(readFileSync(new URL('../docs/plans/taskflow-pilot/mvp/flow.json', import.meta.url), 'utf8'));
const reviewers = ['review-correctness', 'review-guardrails'];

// Named mutation-regression: removing the matrix, grouping allowance, or severity
// discipline from either prompt must make this contract fail.
test('review prompts require exhaustive bounded coverage and disciplined severity', () => {
  for (const id of reviewers) {
    const task = flow.phases.find(phase => phase.id === id);
    assert.ok(task, `missing ${id}`);
    assert.deepEqual(task.tools, ['read', 'grep', 'find', 'ls'], `${id} must be read-only`);
    assert.match(task.task, /EVERY changed file; grep changed symbols for call sites in the worktree/, `${id} must read changed files and trace call sites`);
    assert.match(task.task, /not a blocker by itself when the issue or acceptance justifies it|every change is justified by the issue or acceptance/, `${id} must not fence review on an optional hint`);
    assert.ok(!task.task.includes('filesHint'), `${id} must not reference the removed filesHint`);
    assert.match(task.task, /coverage matrix of at most 12 rows/, `${id} must bound coverage rows`);
    assert.match(task.task, /grouping related (criteria|rules) when needed while still covering/, `${id} must allow soft grouping without omissions`);
    assert.match(task.task, /pass\|block.*file:line evidence/s, `${id} must provide status and evidence per row`);
    assert.match(task.task, /unrelated .* minor unless supported by failing deterministic gate\/test output or a concrete regression in the changed diff; only then may they be blockers, with source test or regression/i, `${id} must constrain blocker severity`);
    for (const key of ['verdict', 'coverage', 'blockers', 'minorFindings', 'evidence']) {
      assert.ok(task.task.includes(`"${key}"`), `${id} JSON output must include ${key}`);
    }
  }
});
