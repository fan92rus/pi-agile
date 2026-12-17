// tests/blocks.mjs — single source of truth for how the suite is partitioned.
//
// One rule, one module (same discipline as mvp/scripts/lib/change-set.mjs: the gate and the merge
// used to answer "which files may this leaf change" with two hand-written loops that drifted).
// Here the partition used to live as two exclude-globs in package.json plus an ad-hoc "everything
// else"; a new family could silently move between the leaf gate and the integration pass. One
// resolver answers for every consumer.
//
// A BLOCK is a proof class: what the block proves, and when it is allowed to run.
//   integration  — proves the system against real `pi` processes / live campaigns. Serial.
//                  NEVER inside a leaf gate (measured 2026-12-01: they die on a model fallback
//                  there). With `release-check` this is what `npm run test:unit` excludes; see
//                  `isOutOfGate`.
//   meta         — proves repo/package self-consistency: docs pins, declared dependencies, the
//                  vendor tarball, the release tooling, the skill contract. These catch a broken
//                  ship, not a broken campaign engine.
//   pbt          — proves rules with fast-check; the detectors Stryker mutates against.
//   unit         — everything else: the agile pipeline's behaviour, in-process.
//
// The leaf/merge GATE is `npm run test:unit` = the full union minus the gate-excluded tests (the
// `integration` block plus `release-check`; see `isOutOfGate`). Blocks are an ADDITIONAL targeting
// axis (`npm run test:block:<name>`); they never narrow the gate. A block is a lens for running a
// subset, not a smaller acceptance bar.
//
// Precedence when a base name could match several rules: integration > meta > pbt > unit.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));

// integration: real `pi` processes / live campaigns — the heaviest part of the gate exclusion.
export const isIntegration = (base) =>
  base.startsWith('pi-rpc-') || base === 'preflight-worktree-bulk';

// The leaf/merge gate does not run these, and why. `integration` spawns real `pi` processes (they
// die on a model fallback in a leaf gate, measured 2026-12-01). `release-check` is the end-to-end
// release-gate test: ~78s, and it exercises release tooling a leaf rarely touches, so it belongs to
// the full suite (test / test:serial) and the release pass (release.ps1), not to every leaf gate.
// Both stay in the partition — release-check remains a `meta` test — and both still run in
// test:serial, so neither proof class is lost, only moved off the per-leaf path.
const OUT_OF_GATE_EXTRA = Object.freeze(['release-check']);
export const isOutOfGate = (base) => isIntegration(base) || OUT_OF_GATE_EXTRA.includes(base);

// meta: repo/package self-consistency. Explicit, auditable list — each entry pins packaging, deps,
// docs or release integrity rather than pipeline runtime behaviour. Add here only when a test would
// catch a broken ship / broken repo state, never for campaign-engine behaviour.
export const META = Object.freeze([
  'docs-drift-pin',
  'dependency-integrity',
  'release-check',
  'release-lib',
  'vendor-taskflow',
  'taskflow-install',
  'skill-dependency-gate',
]);
const META_SET = new Set(META);

// pbt: property tests. Matched by the `.pbt` suffix plus the one named file that is a property suite
// without the suffix.
export const isPbt = (base) => base.endsWith('.pbt') || base === 'campaign-properties';

export const BLOCK_ORDER = Object.freeze(['integration', 'meta', 'pbt', 'unit']);

// Per-block worker concurrency. integration/meta are serial by contract (documented collisions and
// throwaway-repo spawns); pbt/unit parallelise like the current gate.
export const CONCURRENCY = Object.freeze({ integration: 1, meta: 1, pbt: 4, unit: 4 });

/** Which block a base name (file stem, no `.test.mjs`) belongs to. Total over every test file. */
export function blockOf(base) {
  if (isIntegration(base)) return 'integration';
  if (META_SET.has(base)) return 'meta';
  if (isPbt(base)) return 'pbt';
  return 'unit';
}

/** Every test file stem in tests/, sorted. The partition is defined over exactly this set. */
export function testFiles() {
  return readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith('.test.mjs'))
    .map((f) => f.replace(/\.test\.mjs$/, ''))
    .sort();
}

/** Files of one block, as repo-root-relative paths (what `node --test` consumes). */
export function filesOf(block) {
  return testFiles()
    .filter((base) => blockOf(base) === block)
    .map((base) => path.posix.join('tests', `${base}.test.mjs`));
}

/** The gate set: every test file that is not gate-excluded. This is what `npm run test:unit` runs. */
export function gateFiles() {
  return testFiles()
    .filter((base) => !isOutOfGate(base))
    .map((base) => path.posix.join('tests', `${base}.test.mjs`));
}