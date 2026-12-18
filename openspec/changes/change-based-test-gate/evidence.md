# Evidence (spike, 2026-12-17/18, offline clone D:/tmp/smarttest-spike)

Prototype: `spike-selector/proto.mjs` in the clone (graph: tokenize via repo `lib/import-specifiers.mjs`,
four edge classes, reverse BFS, fail-open). Spike artifacts live in the clone; this file carries the numbers.

## Selection sizes by diff shape (after rule fixes)

| shape | selection |
|---|---|
| beads-only | 0 tests |
| docs-only (CAMPAIGN.md) | 7 |
| extensions/pi-agile/launch.ts | 15 |
| mvp/scripts/merge.mjs | 25 |
| flow def agile-focus-worktree.ts | 27 |
| single test file | 1 |
| tests/blocks.mjs | FULL (fail-open) |

Mechanism coverage: 43 mechanism files, min selection 0 with 5 named zero-coverage files
(diff-final, fix-noop, incremental-diff, recheck, snapshot — pre-existing gap: no test references them).

## Replay-5 (historical trees, full gate per tree)

miss = failure on the tree, not on its parent, and outside the selection. Result: miss=0 on all five
(4556e15 sel=3, 74aa476 sel=0, 97a60fd sel=0 green, 642b718 sel=0, 8fe95d9 sel=36).
Caveat: the window contained no tree red because of its own change; the only failure (vendor-taskflow)
was pre-existing on target and parent. Change-induced misses are the job of fault injection below.

## Fault injection (mutation = module-level throw under TF_MUTATE=1, full gate run)

First graph had miss=3 on merge.mjs (apply-conflicts, apply-owner, merge-git-error). Causes:
`runPhase('focus-merge')` literals (phase-runner dispatches by runtime path) and relative
`new URL('../docs/.../merge.mjs')` literals. Both rules added; phase-name rule restricted to
`runPhase(` arguments because bare `merge` is a git subcommand (unrestricted match inflated
merge.mjs selection 21→55).

| mutation | failures | selection | miss | wall |
|---|---|---|---|---|
| merge.mjs | 62 tests / 17 files | 25 | 0 | 209s |
| phase-runner.mjs | 16 files | 41 | 0 | 218s |

## Measured selection runs (clean tree, concurrency 6)

| shape | select | run |
|---|---|---|
| beads | 0-1 ms | none |
| merge.mjs (25 files) | 1 ms | 93.6s, green |
| launch.ts (15 files) | 0 ms | 127.9s raw → ~51s after gate-scope intersection |

The launch leak: selection pulled `release-check.test.mjs` (77s, excluded from the gate) via path
literals and it failed 2 tests in the clone for environment reasons. Hence the wrapper intersects
selection with the gate file set (requirement 1).

## Rejected alternative

SmartTest 1.2.0 (`@tkmremi/smarttest`): graph resolves the subprocess boundary (merge.mjs → 22
protecting tests), but its selection is invariant to change shape (fixed 46-file set on beads/docs/
br-sync/merge commits, 76% of heavy serial time) because data-literal false positives dominate;
its runners[].patterns cannot express the gate extglob. Custom selector keeps beads-class at 0.