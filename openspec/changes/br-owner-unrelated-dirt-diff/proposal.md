# Proposal

## Why

Evidence (campaign mxog7zby, leaf pi-agile-7ext): post-merge-gate PASSED and focus/merge done, but `br-owner` refused the issue close with `UNRELATED_DIRT` on paths that were already dirty in the shared working tree before the br write — `openspec/changes/merge-queue-gates/specs/**`, `.audit-*` dirs, and concurrent-session `.beads` churn from parallel WIP sessions. The current guard polices ALL dirt, including other sessions' pre-existing WIP, so a healthy leaf close dies on noise it did not create. Nothing was merged (tip = ticket commit 43863e8), no rollback needed — but the failure mode repeats on every parallel campaign sharing a tracker tree.

## What Changes

- Narrow the `UNRELATED_DIRT` guard in the br write boundary to a before/after diff: capture the dirty-path set (`statusPaths`) right before the br process spawns, and after write quiescence fail only for NEW paths outside `.beads/` that appeared during the write window. Pre-existing dirt (parallel sessions, audit dirs) is ignored by construction — no path-scope fence is added (scopes were removed deliberately in ex4o).
- `normalizeAfterBrWrite` gains an optional pre-write baseline (default empty = today's absolute semantics); `runBr` takes the snapshot and passes it through on both normalization paths (success and timeout-verified close). Snapshot-derived paths are excluded from the retry loop's commit decision (they trigger no commit and do not block termination; `.beads` stays committable, commit trigger stays `.beads`-driven) and from the final `UNSTABLE` decision/named list — otherwise a baseline-only dirt round would reach `commitBeads` and die with `GIT_FAILED` on an empty commit.
- No change to `br-owner.mjs` itself: the snapshot lives inside `runBr`, before the spawn. Call-site audit confirms placement.
- Direct `normalizeAfterBrWrite` callers (`preflight.mjs` pre-check, `br-export.mjs` post-sync) keep the absolute guard unchanged.

## Capabilities

### New Capabilities
- `br-write-boundary`: the contract of the single boundary every br mutation passes through — validation, quiescence wait, `.beads`-only normalization commits, and the repository-dirt guard around the write window. This change establishes the write-window diff semantics for that guard.

### Modified Capabilities
<!-- none: no existing spec covers the UNRELATED_DIRT guard (verified via openspec list --specs and grep over openspec/specs) -->

## Impact

- `docs/plans/taskflow-pilot/mvp/scripts/lib/br-boundary.mjs` — `normalizeAfterBrWrite` (optional pre-write baseline; diff-based `assertNoUnrelatedDirt`; baseline paths excluded from the retry-loop commit decision and the `UNSTABLE` list, `.beads` exempt from exclusion) and `runBr` (snapshot before spawn, passed through).
- `docs/plans/taskflow-pilot/mvp/scripts/br-owner.mjs` — audit only; no edit expected (the close call site `runBr(['close', ...], { repo, normalize: { ignoredPrefixes: ['.pi/taskflows/'] } })` is unchanged).
- `tests/br-boundary.test.mjs` — two new pins (pre-existing dirt + clean write proceeds; write-window-created non-`.beads` file still fails). Baseline-less direct-call guard tests stay green unmodified. The br-owner-level test `br-owner close fails naming unrelated dirt and commits nothing` (dirt created in `base.txt` BEFORE the spawn, asserting a non-zero exit) pins the OLD absolute semantics and cannot stay green under the new requirement — it is rewritten so its dirt is created INSIDE the write window (br shim writes the file during the spawn, same technique as `tests/agile-focus-worktree-push.test.mjs`), preserving "new dirt still fails at br-owner level" coverage. Pre-change baseline: 13 pass / 0 fail.
- Untouched (owner do-not-touch): `extensions/pi-agile/index.ts` (pi-agile-3tv6), workspace-prepare/preflight PATH files (pi-agile-os1p), `vendor/`, `.beads` history files.
- Downstream consumers unaffected: `br-export.mjs` tail-failure recording reads `error.paths` — the error contract (code + paths naming the new offenders) is preserved.