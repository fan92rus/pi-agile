# Proposal

## Why

The taskflow fork carries a known baseline-fail family (~63–64 tests: approval rpc, journal/mutex/cwd-bridge flake family), so every campaign's post-merge gate dies with `new_fail=0` — the gate treats ANY red test as failure (tf-worker report 2026-12-14; observed leaf b4a-vsd.3). Owner decision 2026-12-14, verbatim: «все задачи с проблеммами решай» — resolve all problematic tasks. The fix: compare the gate run's failing-test NAME set against a committed baseline and fail only on names absent from it.

## What Changes

- **Baseline-diff verdict in `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs`:** when the gate command exits non-zero, parse the failing test names from its output (TAP `not ok` lines); if `<repo>/.taskflow/gate-baseline.json` exists and lists known-failing test names, pass when every current failure name is in the baseline, fail only on new names (reported by name). Missing/absent baseline keeps the strict old behavior: any failure fails the phase. Success path (exit 0) and the skipped main-not-moved path are unchanged.
- **Documented refresh/update command** next to the repo baseline: a line in `docs/CAMPAIGN.md` stating how to regenerate `.taskflow/gate-baseline.json` after known failures change.
- **Pins in `tests/agile-focus-worktree-apply.test.mjs`:** (a) known-failures-present case — gate command emits only baseline-listed failing names → phase passes; (b) new-failure counter-case — one failure name absent from the baseline → phase fails naming that test. Existing gate pins stay green.

## Capabilities

### New Capabilities

None — this modifies an existing capability's requirement.

### Modified Capabilities

- `isolated-focus-runs`: ADDED requirement "Post-merge gate diffs failures against a recorded baseline" (baseline-name-set comparison, fail-only-on-new-names, missing-baseline strict fallback, documented refresh command), extending the SHA-bound gate contract without changing its skip/retry/lock behavior.

## Impact

- Allowed file set: `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` (verdict logic; it already parses `not ok` lines at L125), `tests/agile-focus-worktree-apply.test.mjs` (two new pins next to the existing post-merge gate tests at L112/L166), `docs/CAMPAIGN.md` (refresh-command line). The baseline file itself is per-repo data, not committed by this repo's own change. No other product file may change: gates.mjs/merge.mjs legacy test paths keep any-red behavior; the engine keeps performing merge and issue-close — the leaf runs no tracker or merge command.
- Gate: `npm run test:unit` (excludes `tests/pi-rpc-*`) must pass with 0 failures. Conventional commit, push and `br close` remain engine/owner steps, not flow steps.