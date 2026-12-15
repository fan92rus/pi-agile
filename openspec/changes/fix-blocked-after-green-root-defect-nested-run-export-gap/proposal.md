# Proposal

## Why

Run `mxo52pu6-08df43` (post-`d029de4`) on leaf `relampa-search-v2-jk2ih.10` blocked inside the nested `agile-focus` flow with work already ready (manual merge `2faacec`, epic gates green: analyze 0, flutter test 1166/1166), yet `.pi/taskflows/results` holds NO `jk2ih.10` entries at all (`.8` and `.9` are present) even though cleanup ran (worktree released). The fail-closed BLOCK on unparsed work-review output leaves the run undiagnosable: the global `gateBlocked` latch skips `persist-verdict` (optional, `dependsOn: ["work-review"]`) and no other phase writes `.taskflow-mvp/gate-verdict.json`, so no verdict, no raw gate output and no nested-run traces survive.

## What Changes

- **Artifact-first blocked-verdict persistence**: the `work-review` agent itself writes `<issueCwd>/.taskflow-mvp/gate-verdict.json` (`verdict`/`blockers`/`minors`) during its turn, so a blocked or unparsed-output verdict lands on disk before the latch can skip downstream phases; `persist-verdict.mjs` stays as the pass-path binder (fail-open unchanged). Chosen over extending the engine's export path because it needs no fork change (the `gateBlocked` latch lives in vendored `taskflow-core`, and a fork edit would force rebuild + `npm run vendor`).
- **Cleanup evidence export covers blocked leaves**: add `gate-verdict.json` to the evidence-artifact loop in `cleanup.mjs` (exports `<taskId>.<runId>.gate-verdict.json`, byte-verified, non-fatal when absent), so a blocked leaf's verdict is always exported even though no `result.json` exists.
- **Diagnose and fix the missing nested-run export** for run `mxo52pu6`: the runs-dir export exists (commit `106520a`, lines 90-95 of `cleanup.mjs`) but produced nothing for `jk2ih.10`; diagnose with the actual run trace (journal under the relampa repo's `.pi/taskflows/runs/mxo52pu6-08df43`, cleanup console lines, freshness of the installed engine copy vs commit `106520a`) instead of assuming which branch fired.
- **Regression test**: a new test reproducing blocked-leaf cleanup export — fixture worktree carrying `.taskflow-mvp/gate-verdict.json` and `.pi/taskflows/runs/`, cleanup run with a bound run id, asserting the results directory gains both artifacts.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `isolated-focus-runs`: cleanup export requirement extended — blocked leaves MUST leave verdict + nested-run diagnostics in `.pi/taskflows/results`; pinned by a regression test.
- `agile-focus-spec-cycle`: work-review verdict becomes an agent-written artifact independent of output parsing; `persist-verdict` remains the pass-path binder.

## Impact

- `docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs` — evidence-artifact list gains `gate-verdict.json`; runs-dir export path verified against the trace diagnosis.
- `docs/plans/taskflow-pilot/agile-focus.json` — `work-review` prompt adds the artifact write (phase ids, `dependsOn` and schema unchanged; pinned by `tests/agile-focus-contract.test.mjs`).
- `tests/` — one new test file for blocked-leaf cleanup export.
- No fork (`taskflow`) change expected; if the trace diagnosis proves the latch itself must change, that is a **BREAKING** engine change requiring `npm run vendor` + `npm install` and gets escalated in the worker report, not decided silently.