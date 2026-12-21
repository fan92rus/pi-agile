# Proposal

## Why

The taskflow fork renamed its four blackboard tools from `ctx_*` to `board_*` (change
`rename-board-tools-taskflow-fork`, S1.1/S1.2) and the rebuilt dist is vendored (S1.3, closed
2026-12-21): `node_modules/pi-taskflow/dist/index.js` registers `board_read` (3 occurrences,
including the `board_read failed:` error string) and contains `ctx_read` 0 times. The fork runner
passes phase tools verbatim as `pi --tools` and silently drops names the child session does not
register (beads pi-agile-6bcq), so the merge-agent whitelist entry `ctx_read` in
`docs/plans/taskflow-pilot/agile-focus-worktree.ts:133` is now a dead name: the merge-agent would
silently lose blackboard read access, and its prompt sentence "the child ctx_read only resolves
blackboard keys" (line 148) instructs a tool that no longer exists.

## What Changes

- `docs/plans/taskflow-pilot/agile-focus-worktree.ts`, merge-agent phase (S2.2, br pi-agile-4hm4.5):
  - tools whitelist: `"ctx_read"` -> `"board_read"` (line 133);
  - prompt wording: the tool-choice sentence names `board_read` for blackboard keys and keeps the
    native `read` tool for file contents (line 148);
  - the audit-r10-F1 comment above `tools:` (lines 127-132) is reworded to the fork's `board_*`
    tool names, so the file holds no stale board-tool `ctx_*` name.
- Test pins that bind the same surface move with the def — the change-based gate
  (`tests/gate-select.mjs` reverse-import edges from this file) selects the importing tests on the
  leaf tree, and the old pins would go red without the matching edit:
  - `tests/agile-focus-worktree-contract.test.mjs:148` deepEqual -> `board_read` list (plus the
    stale registry sentence in the comment at :145);
  - `tests/agile-focus-worktree-merge.test.mjs:61` deepEqual -> `board_read` list (plus comment
    at :58).

## Capabilities

### New Capabilities
- `merge-agent-tool-surface`: the tool surface of the `agile-focus-worktree` def's merge-agent
  phase — the child-registry-resolvable names it offers, the blackboard/file-content role split in
  its prompt, and the pin assertions that keep the def and its tests in agreement.

### Modified Capabilities
- None. The fork-side capability `taskflow-board-tools` (in the active, unarchived change
  `rename-board-tools-taskflow-fork`) governs the fork's registration, not pi-agile's consumption
  of it; it is not under `openspec/specs/` yet, so no MODIFIED delta can target it.

## Impact

- Consumer (verified at planning time): `extensions/pi-agile/campaign.ts:10` imports
  `buildAgileFocusWorktreeDef`; the built def's merge-agent tools flow into the fork's agent phase
  -> `pi --tools` -> child registry, which registers `board_read` and not `ctx_read`
  (`node_modules/pi-taskflow/dist/index.js`).
- Runtime effect: the merge-agent regains blackboard read (blocker mirror) under the registered
  name. No phase order, `expect` schema, retry, cwd template or other phase changes.
- Out of scope (other epic tasks): the four phase tools arrays of
  `docs/plans/taskflow-pilot/agile-focus.json` (S2.1, pi-agile-4hm4.4); the remaining pins
  `tests/agile-focus-openspec.test.mjs`, `tests/agile-focus-retry-feedback.test.mjs` and
  `tests/agile-focus-worktree-gate.test.mjs:203` (S2.3, pi-agile-4hm4.6); lean-ctx enablement
  (S4.1, pi-agile-4hm4.8).
- Follow-up finding, no epic task covers it: the saved user-scope copy
  `~/.pi/agent/taskflows/agile-focus-worktree.json` still carries the old `ctx_read` (2
  occurrences). After merge, re-save it via the recipe's verify+save step
  (`docs/plans/taskflow-pilot/agile-focus-worktree.md` step 2), otherwise detached launches from
  the saved flow keep the dead name.