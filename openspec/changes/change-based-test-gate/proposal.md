# Proposal

## Why

Per-iteration test cost on this repo is 155-412s wall (`npm run test:unit`, 942 tests, concurrency 6; observed spread across clean runs — wall varies widely with machine state), dominated by subprocess-spawning tests (real git/br/pi processes), not by test count. The owner goal (2026-12-17): ~10s iteration time by running heavy tests much less often when the change does not touch their functionality. A spike (offline clone `D:/tmp/smarttest-spike`, evidence in `evidence.md` of this change) validated a custom change-based selector: union edge graph (relative imports via the existing tokenizer, repo-root and file-relative path literals, mechanism basenames, `runPhase()` phase-name literals, curated `.beads` data node), reverse BFS to gate tests, gate-scope intersection, fail-open on infra changes. Load-bearing proof: fault injection miss=0 on two mutations (merge.mjs: 62 failures in 17 files contained in selection 25; phase-runner.mjs: 16 files contained in selection 41) after fixing two edge classes the first graph missed (`runPhase()` dispatch literals and relative `new URL()` literals). Historical-tree observation: on five historical commit trees the only red is `vendor-taskflow` (stale tarballs, red on the target tree; fixed later), i.e. no tree went red because of its own change. Measured selection runs: beads-class selection compute 0-1 ms (zero tests), mechanism-merge 93.6s for 25 files; extension-launch raw 15 files becomes 12 after gate-scope intersection (post-intersection wall recorded by shadow mode, not measured in the spike). An off-the-shelf tool (SmartTest 1.2.0) was evaluated and rejected as the gate basis: its selection is invariant to change shape (fixed 46-file set, 76% of heavy serial time) because data-literal false positives dominate; the custom selector keeps beads-class at 0.

Safety-net accounting, stated honestly: post-merge-gate was removed from the leaf pipeline on 2026-12-16 (owner decision), so the de-facto safety net for a broken merge today is the NEXT leaf's in-round full gate. Switching the campaign iteration gate to the wrapper narrows that net: a broken merge is then caught only if the next leaf's selection covers it, otherwise by campaign-integration (which never fails the campaign) and the release gate. The tradeoff is accepted for the shadow period with zero-miss evidence as the gate for the switch; restoring a real post-merge gate is a separate decision if the owner wants one.

## What Changes

- Add `tests/gate-select.mjs`: the selector library ported from the validated spike, with the gate-scope intersection (selection ∩ `tests/blocks.mjs` gateFiles) and per-test selection reasons. The spike's `GATE` export is NOT ported (regex bug: `/^release-check/` never matches `tests/`-prefixed paths); the gate set comes from `tests/blocks.mjs` only.
- Add `scripts/run-gate.mjs`: CLI wrapper — change set from `TF_MVP_BASE_SHA`, else the merge-target ref when resolvable (epic leaves merge onto the epic branch via `TF_MVP_MERGE_REPO`), else `git merge-base HEAD origin/main`, else full suite; prints mode/reason/trigger files/skip size/wall; spawns `node --test` over the selection; propagates exit code. Unresolvable base → full suite (fail-open). Empty selection → no spawn, exit 0. A `--shadow` mode runs the full suite, computes the selection, records failures outside the selection to the change artifacts, and exits with the full gate's code.
- Add `package.json` script `test:gate`; `npm run test:unit` and `test:serial` stay byte-identical.
- Add drift guard `tests/gate-select.test.mjs`: every mechanism file under `docs/plans/**` is covered by the universe or named in an explicit zero-coverage list; every gate test file is in the universe; fail-open list pinned exactly (including the wrapper and the library itself); runPhase-context and relative-literal rules pinned.
- Shadow period: for one campaign cycle the campaign testCommand is the wrapper in `--shadow` mode (same cost as today: full suite per round), recording misses; zero misses is the precondition for switching the campaign leaf testCommand to the selection mode.

## Capabilities

### New Capabilities
- `change-based-test-gate`: the contract of the per-iteration test gate — how the change set maps to a test selection, the fail-open rules, the gate-scope intersection, the drift guard, and the accounting of what safety net remains.

### Modified Capabilities
<!-- none: no existing spec covers test selection; the leaf gate contract lives in AGENTS.md pipeline tables, docs/CAMPAIGN.md and tests/blocks.mjs -->

## Decision (owner, 2026-12-18)

The narrowing of the de-facto merge safety net is accepted (option a), conditional on shadow
miss=0, AND the campaign gains an opt-in blocking full gate at campaign end (option d): off by
default, enabled through the `agile_run` option `endGate` (owner follow-up 2026-12-18: an option,
not a bare env variable; `TF_MVP_END_GATE=1` remains only for manual wrapper runs), with the
enabling conditions written into
`docs/CAMPAIGN.md` and the AGENTS.md pipeline table. Rationale: not every project this engine
campaigns has change-based selection implemented, so the flag lets a project turn the net on
exactly where its leaf gate is selection-based or its leaves are not sequentially gated.

## Impact

- New files: `tests/gate-select.mjs`, `tests/gate-select.test.mjs`, `scripts/run-gate.mjs`, this change's artifacts.
- `package.json`: one added script (`test:gate`); existing scripts untouched.
- Campaign wiring: `agile_run` testCommand switches from `npm run test:unit` to `npm run test:gate` for leaf iteration gates, via the guidance files `docs/CAMPAIGN.md` and the AGENTS.md pipeline table. The release gate (`release.ps1` layer 3, `npm run test:serial`) is NOT modified. Post-merge-gate stays disabled as it is since 2026-12-16.
- Tradeoff (stated, owner-accepted for the shadow period): the switch narrows the de-facto next-leaf full-gate net; residual coverage for a broken merge = campaign-integration + release. Restoring a real post-merge gate is out of scope here (separate decision).
- Spike artifacts stay in the clone; this change's `evidence.md` carries the numbers so the decision survives clone deletion.
- Risk (stated): a change that adds only a new uncovered mechanism under `docs/plans/**/mvp/scripts/` selects empty and the wrapper skips the spawn; the drift guard catches it at the next full gate. Zero-coverage mechanisms are out of scope here (six pinned names).
- Out of scope (separate change, owner-deferred): splitting gate tests into tiers (fast/slow) to push code-edit iterations below ~50s; restoring post-merge-gate; selector coverage for zero-coverage mechanisms (six, pinned by the drift guard).