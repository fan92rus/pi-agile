# Design: stage-visibility-demo

## Context

The `agile-focus-worktree` pilot (`docs/plans/taskflow-pilot/agile-focus-worktree.ts`) defines nine chained phases — `worktree-prepare`, `focus`, `merge-agent`, `focus-merge`, `post-merge-gate`, `br-owner`, `br-export`, `report`, `cleanup` — where `focus` is a composition phase (`type: "flow"`, `use: "agile-focus"`) that runs the saved six-phase base flow (`docs/plans/taskflow-pilot/agile-focus.json`: `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `final`). The focus-only variant (`buildWorktreeFocusDef`) is launched detached via taskflow `action=run` with `detach:true`; detached runs derive their run id from `TASKFLOW_DETACHED_CONTROL_RUN_ID` in `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs`. The taskflow fork's detached TUI (`packages/pi-taskflow/src/detached-view.ts`, `packages/pi-taskflow/src/render.ts`) renders one row per phase and, for flow phases, display-only nested child rows from `childSnapshot`, including the active nested stage in the footer line. The contract test `tests/agile-focus-worktree-contract.test.mjs` pins both phase-id lists (`EXPECTED_IDS`, `BASE_IDS`). No note in the pilot docs records this visibility behavior.

## Goals / Non-Goals

**Goals:**

- Add `docs/plans/taskflow-pilot/stage-visibility-demo.md`: a short note that the detached agile-focus-worktree TUI keeps each flow's stages visible while running, including the six nested focus stages.
- Keep the note's claims consistent with the pinned contract (the six `BASE_IDS` stage ids and the nine top-level phases).

**Non-Goals:**

- No product-code change: no flow definition, script, test, or existing document is modified (owner decision: "Do not touch any other file").
- No change to the base `agile-focus` flow itself; no separate flow; no human approval phase; the six phases are preserved.
- No commit, push, or br close inside this change (owner decision; the parent handles them).
- This change is verification-only: the planner writes no product code; the downstream worker writes only the note.

## Decisions

1. **One new documentation file, nothing else.** The task text scopes the change to `docs/plans/taskflow-pilot/stage-visibility-demo.md`; the call graph and the gate (`node --test tests/agile-focus-worktree-contract.test.mjs`) require no other file — the gate reads `agile-focus-worktree.ts`, `agile-focus.json`, `mvp/scripts/phase-runner.mjs`, and `openspec/changes/agile-focus-worktree/design.md`, none of which need modification. Alternative considered: also updating `docs/plans/taskflow-pilot/INDEX.md` — rejected, the task forbids touching any other file.
2. **The note cites the pinned contract as its source of truth.** The six nested stage ids are quoted from `BASE_IDS` in `tests/agile-focus-worktree-contract.test.mjs`, so doc drift is caught by the existing gate rather than by a new test.
3. **Verification-only artifacts.** Because there is no product-code change, tasks.md contains only authoring and verification steps (write the note, run the gate, check the working-tree scope), per the OpenSpec flow.

## Risks / Trade-offs

- **Doc drift:** if the base flow's phases ever change, the note could go stale. Mitigation: the note names the six ids and points at the contract test that pins them; any phase-list change must update both the test and the note in the same change.
- **Scope creep:** the temptation to "also" touch `INDEX.md` or the flow defs. Mitigation: the single-file scope is an explicit acceptance check (`git status --porcelain`).