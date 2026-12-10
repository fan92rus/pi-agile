# Stage visibility in the detached agile-focus-worktree TUI

The `agile-focus-worktree` pilot launches its run detached (taskflow
`action=run` with `detach:true`). While it runs, the detached TUI keeps each
flow's stages visible: it renders one row per top-level phase, and for the
nested `focus` phase (`type: "flow"`, `use: "agile-focus"`) it renders
display-only nested child rows built from `childSnapshot` — including the
active nested stage in the footer line. So every stage of every flow stays
visible while running, including the six nested focus stages.

The six nested focus stages, in pinned order:

1. `plan-author`
2. `plan-review`
3. `work-author`
4. `work-gates`
5. `work-review`
6. `final`

## Sources

- `tests/agile-focus-worktree-contract.test.mjs` — pins `BASE_IDS` (the six
  nested focus stage ids listed above, in this order) and `EXPECTED_IDS` (the
  nine top-level worktree ids). Any phase-list change must update both the
  test and this note in the same change.
- Taskflow fork (`D:/Documents/Repositories/taskflow`):
  `packages/pi-taskflow/src/detached-view.ts` builds the `childSnapshot`
  nested rows; `packages/pi-taskflow/src/render.ts` renders them as nested
  child rows for flow phases.
- Flow definitions: `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (nine
  phases; the `focus` phase composes the saved base flow) and
  `docs/plans/taskflow-pilot/agile-focus.json` (the six-phase base flow).