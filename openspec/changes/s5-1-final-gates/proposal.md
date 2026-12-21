# Proposal

## Why

Campaign epic `pi-agile-4hm4` (board_* tool rename in the taskflow fork + lean-ctx enabled in
child sessions) reached S5.1: before the milestone can be accepted, the tree must be proven
green end-to-end after those two changes landed. The acceptance set is fixed by the task:
`npm run test:gate` (leaf gate), `npm run test:integration` (serial pi-rpc suite), and the
vendor freshness check (`node scripts/vendor-taskflow.mjs --check`). The gate mechanism itself
already exists (`change-based-test-gate`); what is missing is the recorded acceptance contract
that binds those three commands — and the evidence that makes a green trustworthy — to this
milestone.

## What Changes

- Verification-only: no product-code change is planned. The three acceptance commands run on
  the leaf tree; if any is red, the failure is recorded (blocker) and only the minimal fix
  (e.g. fork rebuild + re-vendor) is applied under this change before re-running.
- Baseline probed at plan time (2026-12-22, this worktree): `npm run test:gate -- --dry-run`
  reports `mode=full reason=fail-open` (change set touches `vendor/*.tgz` +
  `package-lock.json`) with `files=107 skip=0` — the leaf gate is non-vacuous here;
  `node scripts/vendor-taskflow.mjs --check` exits 0 (`vendor-check OK`) — the vendor bundle
  is fresh against the fork as of plan time.
- No edits to gate scripts, tests, or vendor tooling are in scope; the change consumes them
  as-is and records their verdicts.

## Capabilities

### New Capabilities
- `milestone-gate-acceptance`: the acceptance contract for a campaign milestone — which gate
  commands must be green on the acceptance tree, the non-vacuous-green evidence rule for the
  change-based gate, the serial integration requirement, vendor freshness proof, and the
  recorded-evidence requirement.

### Modified Capabilities
- None. `change-based-test-gate` (gate mechanism: selection closure, fail-open, end-gate) is
  unchanged; this capability defines the milestone acceptance contract that consumes it.

## Impact

- Files: none in the repository (verification-only). Acceptance evidence lives in the change
  report / blackboard, not as repo edits.
- Consumers (read at plan time): `scripts/run-gate.mjs` (leaf gate; fail-open and
  empty-selection-exit-0 paths), `scripts/vendor-taskflow.mjs --check` (content comparison
  against a fresh fork pack; exit 0/1/2), `package.json` scripts `test:gate` /
  `test:integration`, and the fork at `D:/Documents/Repositories/taskflow` (built `dist`
  required; build stamp range must be bookkeeping-only or match fork HEAD).
- Runtime binding: `extensions/pi-agile` imports `pi-taskflow/host` from `node_modules`, which
  `package.json` fills from `file:vendor/*.tgz` — the gates prove the renamed board_* tools
  (consumed via the vendored tarball) work end-to-end after the rename.