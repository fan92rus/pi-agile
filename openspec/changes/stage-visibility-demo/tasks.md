# Tasks: stage-visibility-demo

Verification-only change: no product code is written; the planner writes no product code, and the worker touches exactly one repository file.

## 1. Author the note

- [ ] 1.1 Create `docs/plans/taskflow-pilot/stage-visibility-demo.md` (new file, the only touched repository file) stating that the detached agile-focus-worktree TUI keeps each flow's stages visible while running, naming the six nested focus stages `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `final` and citing `tests/agile-focus-worktree-contract.test.mjs` (`BASE_IDS`) plus the taskflow fork's detached view (`packages/pi-taskflow/src/detached-view.ts`, `render.ts` nested child rows) as the source of the claim.
- [ ] 1.2 Touch no other file: no edits to `agile-focus-worktree.ts`, `agile-focus.json`, `phase-runner.mjs`, `INDEX.md`, or any test (owner decision: "Do not touch any other file").

## 2. Verify

- [ ] 2.1 Run the full gate `node --test tests/agile-focus-worktree-contract.test.mjs` (timeout 60 s) and require exit 0.
- [ ] 2.2 Confirm scope: `git status --porcelain` shows only `docs/plans/taskflow-pilot/stage-visibility-demo.md` (added) plus files under `openspec/changes/stage-visibility-demo/` (planning layer).
- [ ] 2.3 Confirm the note's six stage ids match `BASE_IDS` in `tests/agile-focus-worktree-contract.test.mjs` byte-for-byte, in order.

## 3. Hand off

- [ ] 3.1 Do not commit, push, or close (owner decision; parent handles them). Report files changed, gate output, and scope check to the parent.