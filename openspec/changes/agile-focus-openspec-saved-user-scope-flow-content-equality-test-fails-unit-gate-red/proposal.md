# Proposal

## Why

The unit gate (`npm run test:unit`, the leaf + merge gate) went red on 2026-12-17 at
`tests/agile-focus-openspec.test.mjs:338` ("saved user-scope flow is content-equal to the
source and verifies cleanly") with a deep-equal mismatch centred on the `scriptCwd` argument
field. Root cause is **environmental, not code**: commit `e32ddcb` (2026-12-17 02:22) added the
required `scriptCwd` arg to the source flow `docs/plans/taskflow-pilot/agile-focus.json`
(D1 external-repo campaigns: script phases resolve pipeline scripts through
`{args.scriptCwd}` instead of `{args.issueCwd}`), but the saved user-scope copy
(`~/.pi/agent/taskflows/agile-focus.json`) was not re-synced, so it stayed stale and the
content-equality pin failed. The saved copy was re-synced from source on 2026-12-17 12:58 —
recorded in the saved-flow metadata purpose ("the saved copy was stale and failed strict
interpolation") — and the gate is green again (17 pass / 0 fail in isolation; the test also
passes inside the full suite run). What the spec lacks is the remedy itself: no requirement
states that a stale saved copy is fixed by an owner-run re-sync from source, and that the
gate must go green without weakening the assertion or skipping the test.

## What Changes

- No product-code change; this is a verification-only change. The remedy is applied (re-sync)
  and proven by the existing gate, not by new code.
- Add one normative requirement to `agile-focus-spec-cycle`: when the source flow changes, the
  saved user-scope copy MUST be re-synced from source (owner-run re-save or `release.ps1 -Sync`)
  before the unit gate can be green; re-sync is the only remedy, it MUST NOT be achieved by
  weakening the content-equality assertion or skipping the test, and the completed re-sync MUST
  be recorded in the saved-flow metadata naming the source change that forced it.
- The existing content-equality requirement ("Owner boundaries and portable saved flow") is
  unchanged: the test keeps asserting deep equality plus clean `verifyTaskflow` on both copies.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `agile-focus-spec-cycle`: ADDED requirement "Saved-flow staleness remedy" — defines the only
  permitted remedy for a content-equality gate failure (owner-run re-sync from source, recorded
  in the saved-flow metadata) and the no-masking constraint (no weakened assertion, no skipped
  test). The existing requirement at `openspec/specs/agile-focus-spec-cycle/spec.md:109` is not
  modified.

## Impact

- Test (proof, unchanged): `tests/agile-focus-openspec.test.mjs:338` content-equality test;
  gate command `node --test tests/agile-focus-openspec.test.mjs` exits 0.
- Saved user-scope copy `~/.pi/agent/taskflows/agile-focus.json` and its
  `agile-focus.meta.json`: re-synced 2026-12-17 12:58 (already applied; the meta purpose records
  the remedy). The resolution order in the test's `savedFlowPath()` (PI_TASKFLOW_USER_FLOW →
  TASKFLOW_AGENT_DIR → PI_CODING_AGENT_DIR → `~/.pi/agent`) means the suite (which strips
  TASKFLOW_*/PI_TASKFLOW_* env) always pins the home-directory copy.
- Source flow `docs/plans/taskflow-pilot/agile-focus.json`: unchanged by this change; its
  `scriptCwd` arg contract (required, type `path`, no default) stays pinned by the
  "taskText is required and no phase reads an issue tracker" test.
- Out of scope: the three `tests/release-check.test.mjs` failures observed in the full unit run
  (`--sync` convergence tests, separate area); sibling gate tickets pi-agile-39cr and pi-agile-70si;
  the pre-existing spec wording "six-phase" vs the flow's current seven phases (`persist-verdict`).