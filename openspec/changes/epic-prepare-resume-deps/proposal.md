# Proposal

## Why

The epic-prepare RESUME branch (adopting an existing epic branch + worktree) skips dependency setup entirely. When an epic worktree's `node_modules` is missing — removed, never created, or cut before the junction-skip fix — post-merge gates fail with `ERR_MODULE_NOT_FOUND` (observed: nine file-level failures in `tests/import-specifiers.test.mjs` while the same test passes in the base repo). The fix is narrow: the resume path must verify `node_modules` exists and, when missing, run the repo's `.taskflow/setup.sh` (which handles the junction-skip optimization) before returning.

## What Changes

- Modify `docs/plans/taskflow-pilot/mvp/scripts/epic-prepare.mjs`: in the RESUME branch, after confirming the worktree is valid, check whether `node_modules` exists (as a junction or real directory); if missing, execute `.taskflow/setup.sh` inside the epic worktree.
- Add pin tests in `tests/epic-prepare.test.mjs` (or a new `tests/epic-prepare-resume-deps.test.mjs`) covering both the missing-node_modules resume case and the intact-node_modules resume case.

## Capabilities

### New Capabilities
- `epic-prepare-resume-deps`: The epic-prepare RESUME path verifies and repairs dependency state (node_modules) in the adopted epic worktree before returning.

### Modified Capabilities

(none)

## Impact

- `docs/plans/taskflow-pilot/mvp/scripts/epic-prepare.mjs` — the resume path gains a dependency-check step.
- `tests/epic-prepare.test.mjs` or new test file — new test coverage for the resume-deps contract.
- No public API change; the script's CLI interface and exit codes are unchanged.
- No change to the fresh-prepare or reattach paths.