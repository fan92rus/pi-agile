# Proposal: stage-visibility-demo

## Why

The detached `agile-focus-worktree` launch (taskflow `action=run` with `detach:true`) runs a nine-phase definition whose `focus` phase composes the saved `agile-focus` flow, and operators watching the detached TUI need one durable note confirming that each flow's stages stay visible while running, including the six nested focus stages. No such note exists yet.

## What Changes

- Add one documentation note: `docs/plans/taskflow-pilot/stage-visibility-demo.md` — a short note that the detached agile-focus-worktree TUI keeps each flow's stages visible while running, including the six nested focus stages (`plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `final`, pinned as `BASE_IDS` in `tests/agile-focus-worktree-contract.test.mjs`).
- No product-code change: no flow, script, test, or existing document is modified. This change is verification-only.

## Owner decisions

Owner decisions carried into this change, verbatim: "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from ``."

Task-specific preservation rule supplied by the task text: "Do not touch any other file." The only repository file this change may add is `docs/plans/taskflow-pilot/stage-visibility-demo.md`; the OpenSpec artifacts under `openspec/changes/stage-visibility-demo/` are the planning layer and are not product files.

## Capabilities

### New Capabilities

- `pilot-stage-visibility`: the taskflow-pilot documentation contract that the detached agile-focus-worktree TUI keeps each flow's stages visible while running, recorded as a durable note in the pilot docs directory. No existing capability covers this (`openspec list --specs` reports no specs).

### Modified Capabilities

None — no existing spec changes.

## Impact

- Files: `docs/plans/taskflow-pilot/stage-visibility-demo.md` (new, the only touched repository file besides the OpenSpec artifacts of this change).
- Grounding the note's claims: `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (nine-phase def with the nested `focus` phase, `use: "agile-focus"`), `docs/plans/taskflow-pilot/agile-focus.json` (six-phase base flow), `tests/agile-focus-worktree-contract.test.mjs` (pins `EXPECTED_IDS` and `BASE_IDS`), and the taskflow fork's detached view (`packages/pi-taskflow/src/detached-view.ts`, `packages/pi-taskflow/src/render.ts` render nested child rows from `childSnapshot`).
- No APIs, dependencies, or runtime behavior change. The gate `node --test tests/agile-focus-worktree-contract.test.mjs` is re-run as a regression check only.