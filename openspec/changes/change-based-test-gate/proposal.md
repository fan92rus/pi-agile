# Proposal

## Why

Per-iteration test cost on this repo is 155s wall (`npm run test:unit`, 942 tests, concurrency 6), dominated by subprocess-spawning tests (real git/br/pi processes), not by test count. The owner goal (2026-12-17): ~10s iteration time by running heavy tests much less often when the change does not touch their functionality, with the full suite kept as an immutable safety net at merge and release. A spike (offline clone `D:/tmp/smarttest-spike`, evidence in `evidence.md` of this change) validated a custom change-based selector: union edge graph (relative imports via the existing tokenizer, repo-root and relative path literals, mechanism basenames, `runPhase()` phase-name literals, curated `.beads` data node), reverse BFS to gate tests, fail-open on infra changes. Validation results: replay-5 miss=0 on five historical commit trees; fault-injection miss=0 on two mutations (merge.mjs: 62 failures in 17 files ⊆ selection 25; phase-runner.mjs: 16 files ⊆ selection 41) after fixing two edge classes the first graph missed (`runPhase()` dispatch literals and relative `new URL()` literals); measured selection runs: beads-class ~0-1s (no tests), mechanism-merge 93.6s for 25 files, extension-launch ~51s after gate-scope intersection. An off-the-shelf tool (SmartTest 1.2.0) was evaluated and rejected as the gate basis: its selection is invariant to change shape (fixed 46-file set, 76% of heavy serial time) because data-literal false positives dominate; the custom selector keeps beads-class at 0.

## What Changes

- Add `tests/gate-select.mjs`: the selector library ported from the validated spike, with the gate-scope intersection (selection ∩ `tests/blocks.mjs` gateFiles) and per-test selection reasons.
- Add `scripts/run-gate.mjs`: CLI wrapper — change set from `TF_MVP_BASE_SHA` else `git merge-base HEAD origin/main` else full suite; prints mode/reason/trigger files/skip size; spawns `node --test` over the selection; propagates exit code. Unresolvable base → full suite (fail-open).
- Add `package.json` script `test:gate` wired as the campaign iteration gate; `npm run test:unit` stays byte-identical and remains the merge gate and the release.ps1 safety net.
- Add drift guard `tests/gate-select.test.mjs`: every mechanism file under `docs/plans/**` is covered by the universe or named in an explicit zero-coverage list; every gate test file is in the universe; fail-open list pinned; runPhase-context and relative-literal rules pinned.
- Shadow period: for one campaign cycle the wrapper runs alongside `npm run test:unit` and records any failure outside the selection (miss) before the campaign gate switches to the wrapper.

## Capabilities

### New Capabilities
- `change-based-test-gate`: the contract of the per-iteration test gate — how the change set maps to a test selection, the fail-open rules, the gate-scope intersection, the drift guard, and the immutability of the full suite at merge/release.

### Modified Capabilities
<!-- none: no existing spec covers test selection; the leaf/merge gate contract lives in AGENTS.md pipeline tables and tests/blocks.mjs -->

## Impact

- New files: `tests/gate-select.mjs`, `tests/gate-select.test.mjs`, `scripts/run-gate.mjs`, this change's artifacts.
- `package.json`: one added script (`test:gate`); existing scripts untouched.
- Campaign wiring: `agile_run` testCommand switches from `npm run test:unit` to `npm run test:gate` for leaf iteration gates; the merge gate (`npm run test:unit` inside the flow) and `release.ps1` layer 3 (`npm run test:serial`) are NOT modified.
- Spike artifacts stay in the clone; this change's `evidence.md` carries the numbers so the decision survives clone deletion.
- Out of scope (separate change, owner-deferred): splitting gate tests into tiers (fast/slow) to push code-edit iterations below ~50s; selector coverage for openspec/docs zero-selection classes beyond the drift guard.