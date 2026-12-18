# Evidence (spike, 2026-12-17/18, offline clone D:/tmp/smarttest-spike)

Prototype: `spike-selector/proto.mjs` in the clone (graph: tokenize via repo `lib/import-specifiers.mjs`,
four edge classes, reverse BFS, fail-open, gate-scope intersection). Spike artifacts live in the clone;
this file carries the numbers. Reviewer re-verification (2026-12-18, run spec-review-cbtg-mxsl1w3p-e74658)
recomputed the fault injection, shape table, mechanism coverage, gate-set equality and baseline; findings
below include the reviewer's corrections.

## Selection sizes by diff shape (final proto, post-fix)

| shape | selection |
|---|---|
| beads-only | 0 tests |
| docs-only (CAMPAIGN.md) | 7 |
| extensions/pi-agile/launch.ts | 15 raw / 14 after gate-scope intersection |
| mvp/scripts/merge.mjs | 25 |
| flow def agile-focus-worktree.ts | 27 |
| single test file | 1 |
| tests/blocks.mjs | FULL (fail-open) |

Mechanism coverage: 43 mechanism files, min selection 0 with 5 named zero-coverage files
(diff-final, fix-noop, incremental-diff, recheck, snapshot — pre-existing gap: no test references them).

## Historical trees (observation, not a miss measurement)

On five historical commit trees the full gate was run: four trees fail only `vendor-taskflow.test.mjs`
(stale vendored tarballs; red on the target tree, fixed later at aed9d90), one tree (97a60fd, beads-only)
is green. No tree went red because of its own change. The miss computation previously reported here was
VACUOUS: the replay TAP parser did not normalize Windows backslashes and returned empty failure sets on
all five TAPs, and the runs used the pre-fix proto (final proto gives sel=42 on 8fe95d9, not 36).
Re-run with the fixed parser and final proto is task 3.3; fault injection below is the load-bearing proof.

## Fault injection (mutation = module-level throw under TF_MUTATE=1, full gate run; final proto)

First graph had miss=3 on merge.mjs (apply-conflicts, apply-owner, merge-git-error). Causes:
`runPhase('focus-merge')` literals (phase-runner dispatches by runtime path) and relative
`new URL('../docs/.../merge.mjs')` literals. Both rules added; phase-name rule restricted to
`runPhase(` arguments because bare `merge` is a git subcommand (unrestricted match inflated
merge.mjs selection 21→55).

| mutation | failures | selection | miss | wall |
|---|---|---|---|---|
| merge.mjs | 62 tests / 17 files | 25 | 0 | 209s |
| phase-runner.mjs | 16 files | 41 | 0 | 218s |

Reviewer re-ran the miss computation against the saved TAPs and reproduced both rows exactly.

## Measured selection runs (clean tree, concurrency 6; final proto)

| shape | select compute | run |
|---|---|---|
| beads | 0-1 ms | none (zero tests; iteration = wrapper overhead ~1-3s) |
| merge.mjs (25 files) | 1 ms | 93.6s, green |
| launch.ts (15 raw → 14 after intersection) | 0 ms | 127.9s raw → ~51s after intersection |

The launch leak: raw selection pulled `release-check.test.mjs` (~78s, excluded from the gate) via path
literals and it failed 2 tests in the clone for environment reasons. Hence the wrapper intersects
selection with the gate file set (requirement 2).

## Baseline wall

`npm run test:unit` on a clean tree: 155-264s across measured runs (reviewer's clean run 264s;
spike and mutation runs 155-218s). Savings economics must be assessed against this range; the shadow
mode records wall per run so the switch decision uses multiple samples.

## Rejected alternative

SmartTest 1.2.0 (`@tkmremi/smarttest`): graph resolves the subprocess boundary (merge.mjs → 22
protecting tests), but its selection is invariant to change shape (fixed 46-file set on beads/docs/
br-sync/merge commits, 76% of heavy serial time) because data-literal false positives dominate;
its runners[].patterns cannot express the gate extglob. Custom selector keeps beads-class at 0.