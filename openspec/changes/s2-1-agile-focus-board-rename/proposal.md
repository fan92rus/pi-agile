# Proposal

## Why

The taskflow fork (change `rename-board-tools-taskflow-fork`, S1, vendored) registers its four
blackboard tools as `board_read` / `board_write` / `board_report` / `board_spawn` — verified in
this tree: `node_modules/pi-taskflow/dist/index.js` contains `board_read` ×3, `board_write` ×4,
`board_report` ×3, `board_spawn` ×4 and the four `ctx_*` names 0 times. The fork runner passes
phase tools verbatim as `pi --tools` and silently drops names the child session does not register
(beads `pi-agile-6bcq`), so the flow's `ctx_read`/`ctx_write` whitelist entries and the `ctx_*`
names in its phase-task prompts are dead names: children told to call them lose blackboard access
(the blocker-mirror protocol dies). S2.1 (br `pi-agile-4hm4.4`) aligns the flow with the
registered names; file-read wording stays native `read` until S4.1 (`pi-agile-4hm4.8`) switches
file reads to lean-ctx.

## What Changes

- `docs/plans/taskflow-pilot/agile-focus.json` — all four phase tasks (`plan-author`,
  `plan-review`, `work-author`, `work-review`): rename `ctx_read`→`board_read`,
  `ctx_write`→`board_write`, `ctx_report`→`board_report`, `ctx_spawn`→`board_spawn` in both the
  task strings (31 occurrences) and the four phase `tools` arrays (8 entries: `ctx_read`/
  `ctx_write` → `board_read`/`board_write`) — 39 occurrences across 12 lines. **BREAKING (child
  tool names in the flow's surface)**: prompts and whitelists naming the old names stop matching
  the child registry. File-read wording stays: "read file contents with read (the child
  board_read only resolves blackboard keys, not files)" — `board_read` is blackboard-keys-only;
  the "ctx_shell, ctx_grep, ctx_edit … NOT registered" wording is unchanged (those names are not
  renamed).
- Test pins that bind the same surface move with the def — the change-based gate
  (`tests/gate-select.mjs` `select()`, run at plan time) selects **32 test files** for this
  change, among them three that assert old `ctx_*` names inside the flow; the old pins would go
  red without the matching edit (precedent: `s2-2-merge-agent-board-read` moved its pins for the
  same reason):
  - `tests/agile-focus-openspec.test.mjs` — 6 assertions: `ctx_read('plan-blockers')` ×2
    (lines 134, 165), `ctx_write('plan-blockers'` (166), `ctx_write('plan-agreement'` (168),
    `ctx_read('plan-agreement')` ×2 (188, 215);
  - `tests/agile-focus-retry-feedback.test.mjs` — 2 assertions: `ctx_read('work-blockers')`
    (lines 47, 114);
  - `tests/agile-focus-work-review-artifact.test.mjs` — 1 assertion: `workReview.tools` includes
    `ctx_write` (line 28).
- Sync the saved user-scope copy: `cp` source → `~/.pi/agent/taskflows/agile-focus.json` (acceptance
  requires `cmp` equal). Consumers: `tests/agile-focus-openspec.test.mjs` content-equality test
  (reads the homedir copy at gate time; suite env strips `TASKFLOW_*` so the homedir fallback is
  what the gate checks), work-review's saved/source comparison, live launches resolving the saved
  flow. Precedent: br `pi-agile-jrux` (unit gate red on source/saved divergence).

## Capabilities

### New Capabilities
- `agile-focus-board-tool-surface`: the board-tool name surface of the `agile-focus` flow — the
  blackboard names its phase tasks instruct children to use, the names its phase tools whitelists
  offer, the saved-copy sync contract, and the pin assertions that keep the def and its tests in
  agreement.

### Modified Capabilities
- None. `agile-focus-spec-cycle` covers the cycle structure/agreement contract, not tool names
  (verified: zero `ctx_`/`board_` mentions in `openspec/specs/agile-focus-spec-cycle/spec.md`);
  the fork-side capability `taskflow-board-tools` lives in the active, unarchived change
  `rename-board-tools-taskflow-fork` and governs registration, not pi-agile's consumption of it.

## Impact

- Consumer (verified at planning time): `node_modules/pi-taskflow/dist/index.js` `registerCtxTools`
  registers the four `board_*` names and contains the four `ctx_*` names 0 times; the fork runner's
  `pi --tools` passthrough silently drops unregistered names (`pi-agile-6bcq`), which is why the
  `tools` arrays must move with the task text — a stale `ctx_*` entry strips blackboard access.
- Tests: gate selection for this change = 32 files (empirical `select()` run); the three pin files
  above move with the def. S2.3 (`pi-agile-4hm4.6`, "S2.3 pi-agile pins board_*") sweeps the
  remaining pins (agile-focus-openspec, retry-feedback, worktree-contract, worktree-gate,
  worktree-merge); overlap recorded: S2.1 pre-moves the three files this change's gate selects,
  and `work-review-artifact` is absent from S2.3's enumerated list, so the S2.3 sweep must confirm
  it carries no old board-tool `ctx_*` assertion.
- Runtime effect: children of future launches are instructed and whitelisted under the registered
  `board_*` names; the blocker-mirror (`board_write`) works. No phase order, `expect` schema,
  retry, cwd template, timeout or session-key change.
- Out of scope (other epic tasks / recorded follow-ups): fork registration code (S1, done);
  `agile-focus-worktree.ts` merge-agent (S2.2, merged as 258f1ca); the remaining pin sweep (S2.3,
  `pi-agile-4hm4.6`); lean-ctx enablement and the file-read tool switch (S4.1, `pi-agile-4hm4.8`);
  `skills/agile-solve/SKILL.md` `ctx_*` mentions (lines 96, 135, 146 — stale doc after this
  change, no gate pin: `docs-drift-pin` pins only schema argument names; follow-up candidate for
  S2.3/S5.1); `taskflow-core` ctx names (flagged as S1.1 follow-up); flow structure, args,
  expect schemas, phase ids/order.