# Proposal

## Why

The taskflow fork registers its four blackboard tools as `board_read` / `board_write` / `board_report`
/ `board_spawn` (change `rename-board-tools-taskflow-fork`, S1, vendored:
`node_modules/pi-taskflow/dist/index.js` carries the `board_*` names and the four `ctx_*` names 0
times). S2.1 (br `pi-agile-4hm4.4`, commit 8efc291) moved the flow JSON and three pin files; S2.2
(br `pi-agile-4hm4.5`, commit 258f1ca) moved the merge-agent def and two more pin files. One pin
still asserts the old name: `tests/agile-focus-worktree-gate.test.mjs:203`
`assert.doesNotMatch(mergeAgent.task, /ctx_read instead of read/, …)` — the wording it guarded
("read file contents with ctx_read instead of read", introduced in d9e51a2) died with the tool-choice
rewrite, so the guard is now vacuous AND names an unregistered tool. The S2.3 acceptance
(`pi-agile-4hm4.6`) requires: `npm run test:gate` green and no test asserting old board-tool `ctx_*`
names.

## What Changes

- `tests/agile-focus-worktree-gate.test.mjs` line 203 — replace the dead guard with a pair that
  names the registered tool and pins the real def sentence:
  `assert.doesNotMatch(mergeAgent.task, /read file contents with board_read/, 'no instruction to
  read file contents with the blackboard-only board_read')` plus
  `assert.match(mergeAgent.task, /read file contents with read/, 'file contents are read with the
  native read tool')`. The old `/ctx_read instead of read/` pattern matches no natural phrasing of
  the regression (the def tool-choice sentence contains no "instead of read" — plan blocker), so
  the negative pattern anchors the regression shape the sentence would actually take, and the
  positive assertion pins the real sentence at
  `docs/plans/taskflow-pilot/agile-focus-worktree.ts:148`. Teeth are proven by mutation: rewriting
  the sentence to route file reads through `board_read` in a throwaway copy must turn
  `node --test tests/agile-focus-worktree-gate.test.mjs` red. Line 204's
  `read it with the read tool as evidence` guard stays; no other assertion in the file changes.
- Sweep verification, no edits: the four other enumerated files already carry `board_*` assertions —
  `tests/agile-focus-openspec.test.mjs` and `tests/agile-focus-retry-feedback.test.mjs` (moved by
  S2.1), `tests/agile-focus-worktree-contract.test.mjs:148` and `tests/agile-focus-worktree-merge.test.mjs:61`
  (moved by S2.2) — and `tests/agile-focus-work-review-artifact.test.mjs` carries zero `ctx_` hits
  (the S2.1 delta requirement obliges the sweep to confirm it). The worker verifies with grep and
  SHALL NOT rewrite the already-moved pins.
- Historical comments naming `ctx_*` as the pre-rename form (`worktree-contract:145`,
  `worktree-merge:58`, "renamed from ctx_*") are not assertions and stay unchanged; the unregistered
  lean-ctx names (`ctx_shell`, `ctx_grep`, `ctx_edit`, …) are not board tools and stay unchanged.

## Capabilities

### New Capabilities
- `board-tool-test-pins`: the test-pin surface that keeps the `agile-focus` / `agile-focus-worktree`
  defs and their tests in agreement with the child tool registry — which board-tool names the pin
  assertions may use, the worktree-gate negative regression guard, and the sweep-verification
  contract over the enumerated pin files.

### Modified Capabilities
- None. No spec under `openspec/specs/` covers the test-pin surface (`openspec list --specs`
  inventory checked: 11 specs, none board-tool/pin related). The sibling capabilities
  `agile-focus-board-tool-surface` (S2.1) and `merge-agent-tool-surface` (S2.2) exist only as delta
  specs of active, unarchived changes — they are not under `openspec/specs/`, so no MODIFIED delta
  can target them.

## Impact

- Consumer (verified at planning time): the pin asserts against `mergeAgent.task` built by
  `buildAgileFocusWorktreeDef` (`docs/plans/taskflow-pilot/agile-focus-worktree.ts`; tools array
  line 133, tool-choice sentence line 148). The def currently carries `board_read` ×3 and `ctx_read`
  ×0; `node --test tests/agile-focus-worktree-gate.test.mjs` passes 9/9 on the baseline tree (the
  old guard passes vacuously — nothing in the def matches `/ctx_read instead of read/`).
- Gate selection (empirical `select()` run): changing `tests/agile-focus-worktree-gate.test.mjs`
  selects exactly `tests/agile-focus-worktree-gate.test.mjs` (seed) + `tests/gate-select.test.mjs`
  (reverse edge), intersected with the gate set — so `npm run test:gate` covers the edited pin and
  the selector regression.
- Runtime effect: none — test-only change; no def, flow JSON, whitelist, phase order, `expect`
  schema or timeout changes.
- Out of scope (recorded, not changed here): the saved user-scope copy
  `~/.pi/agent/taskflows/agile-focus-worktree.json` still carries 2 stale `ctx_read` occurrences —
  the S2.2 proposal flagged it as a post-merge re-save follow-up (recipe verify+save step), no epic
  task covers it; the flow JSON (S2.1), the merge-agent def (S2.2), fork registration (S1),
  lean-ctx enablement and the file-read tool switch (S4.1, `pi-agile-4hm4.8`), `taskflow-core` ctx
  names (S1.1 follow-up), and `skills/agile-solve/SKILL.md` `ctx_*` mentions (S2.1 recorded it as a
  follow-up candidate for S2.3/S5.1; the S2.3 task text enumerates test files only and its
  acceptance is test-scoped, so the doc sweep stays out unless the owner widens it).