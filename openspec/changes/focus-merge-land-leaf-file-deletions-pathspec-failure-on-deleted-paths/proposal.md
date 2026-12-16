# Proposal

## Why

The merge landing pipeline stages a leaf's changes by explicit path (`git add -- <path>`), but the
changed list is built from `git diff --name-only <baseSha>`, which also lists files the leaf
deleted. A deletion the leaf already committed exists in neither the worktree nor the index, so
`git add -- <path>` dies with `fatal: pathspec '<path>' did not match any files` and the whole
leaf fails at FOCUS MERGE after the worker already committed. Observed live 2026-12-16
(pi-agile-ontq split `tests/agile-focus-worktree-apply.test.mjs` into five files and deleted the
original; campaign mxpsdso3; manual rescue via `git merge --no-ff` under the merge lock, merge
2f40e8a). Git behavior verified on this machine: `git add -- <committed-deleted path>` exits 128
with that pathspec error, `git add -A -- <same path>` fails identically, while
`git add -- <index-tracked but worktree-missing path>` succeeds and stages the deletion — so the
fix is a deletion-aware staging list, not a flag change.

Second defect (scope extension se8c-F7, same file family, one writer): the legacy suite spawn in
`merge.mjs` (`test()`) has no spawn timeout. A hung suite relies on the phase template kill
(1800000 ms budget), which skips the script's `finally` block and loses the operator-stash restore
silently (audit 2026-12-03, documented in merge.mjs's own budget comment). An explicit spawn
timeout makes the script reach its own restore path instead of being killed mid-window.

## What Changes

- Deletion-aware staging in the merge pipeline: the per-file staging list is filtered to paths
  that exist in the worktree or the index; paths already deleted on the leaf branch are skipped at
  the staging site (the `git merge --no-ff` of the branch ref lands them from the branch tree).
  One shared deletion-aware staging helper exported from `merge.mjs`, consumed by both the legacy
  merge body and `focus-merge.mjs` (which already imports named helpers from it).
- Change-set classification keeps seeing deletions: the scope classification input
  (`classifyChanges`/`describeChangeSetProblem` in the legacy body) still receives the full
  tracked list including deleted paths; filtering applies only at the staging site.
- Explicit, environment-overridable timeout on the legacy suite spawn in `merge.mjs`; a timeout
  failure names the suite command and the timeout, exits nonzero through `MERGE FAIL`, and runs
  the existing `restoreOperatorWip` path (WIP restored, or the retained-stash artifact written)
  instead of letting a template kill swallow it.
- Fixture pins (new `tests/*.test.mjs` files, real-git fixtures on the existing
  `tests/fixtures/agile-focus-worktree` harness): (a) a leaf that deletes a tracked file merges
  cleanly under the merge lock via focus-merge and via the legacy direct run, with the deletion
  present in the landed tree; (b) a hanging suite command with a short timeout override and
  operator WIP in the base repo fails loudly and restores the WIP.
- Update the two export-surface pins that enumerate merge.mjs's named exports
  (`tests/agile-focus-worktree-merge.test.mjs` EXPECTED_EXPORTS, `tests/merge-imports.test.mjs`)
  and the fixture import pin (`tests/fixtures/agile-focus-worktree/apply-helpers.mjs`
  FOCUS_MERGE_IMPORTS) if the new staging helper changes that surface.

## Capabilities

### New Capabilities
- `merge-landing`: how the merge pipeline stages and lands a leaf's change set onto the base
  branch — including deleted files — and how it protects the operator's uncommitted work when the
  suite run fails or hangs.

### Modified Capabilities

(None. No existing capability covers merge staging/landing behavior; the merge pipeline's
evidence artifacts remain owned by `taskflow-pilot-evidence`, unchanged.)

## Impact

- `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs` — staging site, new helper export, `test()`
  spawn timeout.
- `docs/plans/taskflow-pilot/mvp/scripts/focus-merge.mjs` — staging site consumes the shared helper.
- `tests/` — two new fixture test files; export-surface pin updates in
  `tests/agile-focus-worktree-merge.test.mjs`, `tests/merge-imports.test.mjs`,
  `tests/fixtures/agile-focus-worktree/apply-helpers.mjs`.
- No engine/flow template changes (merge phase timeout stays 1800000, pinned by
  `tests/campaign-timeouts.test.mjs`); no merge-lock, hook-isolation, beads-export or
  union-conflict policy changes; additive named exports only (no breaking API change).
- Gate: `npm run test:unit` must stay green (existing merge pins included).