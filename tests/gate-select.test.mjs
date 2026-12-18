// Drift guard + contract pins for the change-based selector (OpenSpec change-based-test-gate).
// Pins: shape selections, fail-open list (including the wrapper and the library itself), gate-scope
// intersection, runPhase-context rule (no git-subcommand false positives), relative-literal rule,
// zero-coverage list, universe completeness.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, select, isFailOpen, FAIL_OPEN_PATTERNS } from './gate-select.mjs';
import { gateFiles } from './blocks.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MERGE = 'docs/plans/taskflow-pilot/mvp/scripts/merge.mjs';
const PHASE_RUNNER = 'docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs';
const LAUNCH = 'extensions/pi-agile/launch.ts';

test('beads-only change selects nothing', () => {
  const r = select(['.beads/issues.jsonl']);
  assert.equal(r.mode, 'select');
  assert.deepEqual(r.tests, []);
});

test('docs-only change selects the doc-pinning tests', () => {
  const r = select(['docs/CAMPAIGN.md']);
  assert.ok(r.tests.includes('tests/docs-drift-pin.test.mjs'), 'docs-drift-pin must be selected');
  assert.ok(r.tests.length > 0 && r.tests.length <= 10, `docs selection small: ${r.tests.length}`);
});

test('merge.mjs change selects the fault-injection miss set and stays bounded', () => {
  const r = select([MERGE]);
  // The three tests the first graph missed (runPhase dispatch + relative URL literals).
  for (const t of [
    'tests/agile-focus-worktree-apply-conflicts.test.mjs',
    'tests/agile-focus-worktree-apply-owner.test.mjs',
    'tests/merge-git-error.test.mjs',
  ]) assert.ok(r.tests.includes(t), `${t} must be selected for a merge.mjs change`);
  // Inflation guard: the unrestricted phase-name rule (git-subcommand literals) gave 55.
  assert.ok(r.tests.length <= 30, `merge selection must stay bounded, got ${r.tests.length}`);
});

test('phase-runner change selects the phase consumers', () => {
  const r = select([PHASE_RUNNER]);
  assert.ok(r.tests.includes('tests/agile-focus-worktree-apply-conflicts.test.mjs'));
  assert.ok(r.tests.length <= 45, `phase-runner selection bounded, got ${r.tests.length}`);
});

test('launch change selection is gate-intersected (no out-of-gate files)', () => {
  const r = select([LAUNCH]);
  const gate = new Set(gateFiles());
  for (const t of r.tests) assert.ok(gate.has(t), `${t} is outside the gate set`);
  assert.ok(!r.tests.includes('tests/release-check.test.mjs'), 'release-check must be excluded');
  for (const t of r.tests) assert.ok(!/^tests\/(pi-rpc-|preflight-worktree-bulk)/.test(t), `integration leaked: ${t}`);
});

test('single test file selects itself', () => {
  const r = select(['tests/merge-lock.test.mjs']);
  assert.ok(r.tests.includes('tests/merge-lock.test.mjs'), 'the changed test selects itself');
  const gate = new Set(gateFiles());
  for (const t of r.tests) assert.ok(gate.has(t), `${t} is outside the gate set`);
});

test('fail-open covers selector infrastructure including wrapper and library', () => {
  for (const f of ['package.json', 'package-lock.json', 'tests/blocks.mjs', 'tests/run-block.mjs',
    'scripts/run-gate.mjs', 'tests/gate-select.mjs', '.taskflow/x.json', '.pi/y.json',
    'docs/plans/taskflow-pilot/mvp/scripts/lib/import-specifiers.mjs']) {
    const r = select([f]);
    assert.equal(r.mode, 'full', `${f} must fail open`);
    assert.match(r.reason, /fail-open/);
  }
  assert.ok(FAIL_OPEN_PATTERNS.some((re) => re.test('scripts/run-gate.mjs')));
  assert.ok(FAIL_OPEN_PATTERNS.some((re) => re.test('tests/gate-select.mjs')));
  assert.equal(isFailOpen('docs/CAMPAIGN.md'), false);
  assert.equal(isFailOpen('a.png'), true);
  assert.equal(isFailOpen('vendor/pi-taskflow-1.0.0.tgz'), true);
});

test('relative-literal rule links new URL() imports to their target', () => {
  const g = buildGraph();
  const src = g.rev.get(MERGE) || new Set();
  assert.ok(src.has('tests/merge-git-error.test.mjs'), 'merge-git-error imports merge.mjs via new URL()');
});

test('runPhase-context rule does not fire on bare git-subcommand literals', () => {
  const g = buildGraph();
  // Every phase-name edge from a test must come from a runPhase() call with the matching name;
  // a bare git-subcommand literal ('merge') must not create such an edge.
  const phaseEdges = [];
  for (const [f, targets] of g.fwd) {
    if (!f.startsWith('tests/')) continue;
    for (const t of targets) {
      if (g.reasons.get(f)?.get(t)?.has('phase-name')) phaseEdges.push([f, t]);
    }
  }
  assert.ok(phaseEdges.length > 0, 'phase-name edges must exist to be meaningful');
  for (const [f, t] of phaseEdges) {
    const phase = path.basename(t, '.mjs');
    const src = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.ok(new RegExp(`runPhase\\(\\s*['\"]${phase}['\"]`).test(src),
      `phase-name edge to ${t} from ${f} must come from a runPhase('${phase}') call`);
  }
});

test('flow-def change selects the worktree consumers', () => {
  const r = select(['docs/plans/taskflow-pilot/agile-focus-worktree.ts']);
  assert.ok(r.tests.includes('tests/agile-focus-worktree-contract.test.mjs'));
  assert.ok(r.tests.includes('tests/agile-focus-worktree-gate.test.mjs'));
  assert.ok(r.tests.length <= 30, `flow-def selection bounded, got ${r.tests.length}`);
});

test('zero-coverage mechanism list is pinned', () => {
  const g = buildGraph();
  assert.deepEqual(g.zeroCoverage, [
    'docs/plans/taskflow-pilot/mvp/scripts/diff-final.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/fix-noop.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/incremental-diff.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/recheck.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/reviewer-json.mjs',
    'docs/plans/taskflow-pilot/mvp/scripts/snapshot.mjs',
  ]);
});

test('every gate test file is in the graph universe', () => {
  const g = buildGraph();
  const universe = new Set(g.sources);
  for (const f of gateFiles()) assert.ok(universe.has(f), `${f} missing from universe`);
});

test('every mechanism file is covered or named in the zero-coverage list', () => {
  const g = buildGraph();
  const zero = new Set(g.zeroCoverage);
  for (const m of g.mechFiles) {
    const covered = [...(g.rev.get(m) || [])].some((s) => s.startsWith('tests/') && s !== 'tests/gate-select.test.mjs');    assert.ok(covered || zero.has(m), `${m} neither covered nor zero-coverage-listed`);
  }
});