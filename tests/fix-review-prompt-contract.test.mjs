import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cycle = JSON.parse(readFileSync(path.join(root, 'docs/plans/taskflow-pilot/mvp/final-cycle.json'), 'utf8'));
const prompts = cycle.phases.filter((phase) => phase.id === 'review-correctness' || phase.id === 'review-guardrails').map((phase) => phase.task);

test('incremental final reviewers receive prior blockers and apply fix-review severity', () => {
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.match(prompt, /cycle 1 read \.taskflow-mvp\/blockers\.json/);
    assert.match(prompt, /for cycles greater than 1, calculate previousCycle as the numeric value of \{args\.cycle\} minus 1, then read \.taskflow-mvp\/blockers-cycle-\$\{previousCycle\}\.json/);
    const priorBlockerPath = (cycleNumber) => `.taskflow-mvp/blockers-cycle-${Number(cycleNumber) - 1}.json`;
    assert.equal(priorBlockerPath('4'), '.taskflow-mvp/blockers-cycle-3.json');
    assert.match(prompt, /fix-review: verify each prior blocker is fixed/);
    assert.match(prompt, /do not re-litigate a fixed item on the same evidence/);
    assert.match(prompt, /new blocker requires file:line evidence and a direct acceptance item, guardrail rule, failing deterministic gate, or concrete regression caused by this cycle's patch; otherwise report it in minorFindings/);
    assert.match(prompt, /If the patch is empty, treat it as NO CHANGE since the prior review/);
    assert.match(prompt, /do not block solely because the patch is empty/);
    assert.match(prompt, /\"minorFindings\":\[\.\.\.\]/);
  }
  for (const phase of cycle.phases.filter((item) => item.id.startsWith('review-'))) {
    assert.deepEqual(phase.tools, ['read', 'grep', 'find', 'ls']);
  }
});
