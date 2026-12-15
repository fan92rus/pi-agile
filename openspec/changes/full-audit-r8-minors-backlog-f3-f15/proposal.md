# Proposal

## Why

Full audits r8/r9 (`.audit-full-r8/final.md`, `.audit-full-r9/final.md`) confirmed a backlog of minor/nit findings that leave the engine's public contracts inconsistent: an undeclared-field interface drift (F3/C2), stale argument-count docs (C1/F4), dead declarations and unreachable paths (`CampaignInput.debug`, `TF_MVP_ACTIVE_WORKTREES`, leftover `filesProblems`), unbounded child-process spawns in merge/gate helpers (F11), a legacy rebase without abort (F13) plus a reviewed normalize window (F12), quote regrouping in the command parser (F14/C5), guardrail negation lexical gaps (A9), unconsumed `mergeLock` fixture keys (A11/F9), and mixed parallelism wording (A12). The owner task scopes this change to exactly those items; the r8/r9 blockers (F1, F2, A1–A3) are tracked separately.

## What Changes

- Declare the five fields `buildAgileFocusWorktreeDef` already reads but leaves undeclared (`epicBranch`, `thinking`, `epicWorktree`, `epicLock`, `allowNoWork`) on `AgileFocusWorktreeDefInput`; runtime def output unchanged (r8-F3 / r9-C2).
- Sync argument-count wording in `docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` to the pinned 15-name table (`EXPECTED_ARGS`), removing "eleven"/"(11)" (r8-F4 / r9-C1).
- Remove dead code: `CampaignInput.debug` declaration and its pass-through in `launch.ts` (the env-scoped `TASKFLOW_DEBUG` window stays, pinned by `tests/agile-taskflow-launch.test.mjs`); the unreachable `TF_MVP_ACTIVE_WORKTREES` sibling-refresh block in `merge.mjs`; leftover `filesProblems` surface from the leaf-fields parser and its readers (r8-F7/F15, r9-A11 half).
- Bound every spawn in `merge-gate.mjs` and the `gates.mjs` helpers with explicit timeouts: 30 s git class, 1500 s gate/test-runner class (r8-F11), pinned campaign-timeouts style.
- Review-then-fix the two merge-path notes: add `git rebase --abort` on failure in the legacy `merge.mjs` rebase path (parity with focus-merge); for the pre-clean normalize window (F12) apply a narrow fix only if a reachable defect is demonstrated, otherwise record the audited no-change decision.
- Fix quote regrouping in `lib/test-command.mjs`: shell-mode parsing must deliver quoted multi-word tokens as one argument to the child (r8-F14 / r9-C5).
- Widen the guardrail `NEGATED` list in `inline-leaf.mjs` with evidence-pinned cases in both directions (prohibitive text no longer read as a requirement; negated controls still pass) (r9-A9).
- Drop `mergeLock` from the four test fixtures that set it unread (incl. `tests/epic-planning.test.mjs:63`, per plan blocker) (decision: drop, not consume — no consumer exists and adding one would widen the public input surface) (r9-A11 / r8-F9 half).
- Align parallelism wording to the public schema term `maxParallel` in user-facing error text (`campaign.ts` concurrency check) and any synced docs; internal identifiers unchanged (r9-A12).

## Capabilities

### New Capabilities
- `leaf-engine-contracts`: integrity invariants of the leaf engine's public contracts — def input interfaces declare every field their builders read, operator docs match the pinned arg table, child spawns are bounded, the command parser round-trips quoted tokens, guardrail negation detection covers common forms, and fixtures carry only consumed keys.

### Modified Capabilities
<!-- none: no existing requirement block changes; this delta adds a new capability -->

## Impact

- Code: `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (interface declarations only), `extensions/pi-agile/campaign.ts`, `extensions/pi-agile/launch.ts` (dead declaration + pass-through), `docs/plans/taskflow-pilot/mvp/scripts/{merge.mjs, merge-gate.mjs, gates.mjs, inline-leaf.mjs, lib/test-command.mjs}`, four test fixtures, and the doc/pin files named above.
- Public surfaces that must NOT change: the 15-name arg table (`EXPECTED_ARGS` pin), `buildWorktreeFocusDef` output shape, tool-schema field names (`maxParallel` in `index.ts`), phase template budgets, and every behavior pinned by existing tests.
- Not touched: `.audit-*` artifact dirs (untracked audit output), `vendor/` tarballs, `.beads` history files, the r8/r9 blockers, and any derived skill copy (`workflows/agile-loop.js` duplicate only if a gate demands it — open question recorded in the plan).