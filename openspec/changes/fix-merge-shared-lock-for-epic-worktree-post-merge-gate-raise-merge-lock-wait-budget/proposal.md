# Proposal

## Why

Audit r10 (A-F2 + A-F3, br `pi-agile-ljvj`) found two merge-lock defects in epic campaigns.
(1) The epic-mode post-merge gate reads the epic worktree while a sibling leaf merge writes into
it: the gate's phase binding takes only the base-repo master merge lock
(`tf-agile-focus-worktree.lock`), while the epic leaf merges (`focus-merge` into the epic
worktree) hold the per-epic lock (`tf-epic-<epic>.lock`) — no shared lock serializes gate-read
against merge-write, so the gate can test a tree that changes underneath it (false red/green).
(2) The merge-lock wait budget (default 5 min, `merge-lock.mjs` `WAIT_MS`) is 6-15x smaller than
the hold time it must cover: in run `mxpar9ze` leaf `.5` died with `timed out waiting for merge
lock` while leaf `.2` held the lock for its gate — a `post-merge-gate` hold reaches the 30-minute
phase cap (gate-spawn timeout alone is 25 min x up to 3 attempts). The defects interact:
serializing the gate read under the epic lock (fix 1) extends the epic-lock hold to the gate
duration, so without a raised wait budget (fix 2) the same timeout would kill sibling merges on
the newly shared lock.

## What Changes

- The epic-mode post-merge gate acquires the same merge lock as the epic leaf merges (the
  per-epic lock) around the epic-worktree gate read — from handoff resolution through the
  gate-command spawn.
- A gate run that fails to acquire the merge lock is refused loudly: non-zero exit, error naming
  the lock directory, and no green (`status: "ok"`) gate artifact — never a silent green.
- The campaign-launched merge-lock wait budget is raised per call to cover the worst observed
  hold: at least the 20-minute floor (1,200,000 ms, acceptance), recommended 30 minutes
  (1,800,000 ms = the `post-merge-gate` phase cap = the reachable worst hold; measured: the
  20-minute floor alone does NOT cover the 30-minute phase cap, so 1,800,000 ms is the value
  that satisfies "cover the worst observed hold"). The raise goes through the existing per-call
  budget mechanism (`TF_MVP_TEST_LOCK_WAIT_MS` / explicit `waitMs`); the shared merge-lock
  defaults (`merge-lock.mjs` `WAIT_MS = 5 * 60 * 1000`, `DEFAULT_LOCK_WAIT_MS = 600000`) stay
  unchanged, keeping the existing requirement "Shared lock defaults stay unchanged for the
  other callers" intact.
- Pins for both fixes: def-shape and behavioral pins proving the epic-mode gate holds the epic
  merge lock and that a failed acquisition is refused loudly (no green artifact), plus a pin
  proving the effective wait budget is >= the floor and >= the hold of a simulated long gate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `isolated-focus-runs`: adds two requirements — the epic-mode post-merge gate serializes on the
  epic merge lock (with loud refusal on acquisition failure), and the campaign merge-lock wait
  budget covers the worst gate hold. No existing requirement changes: "Post-merge gate is
  SHA-bound" and "Shared lock defaults stay unchanged for the other callers" stay in force.

## Impact

- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` — epic-mode `post-merge-gate` lock binding
  (the def builder already carries `epicLock`; `focus-merge` shows the binding pattern).
- `extensions/pi-agile/campaign.ts` — per-call wait-budget binding on the campaign's locked
  phases (the acceptance names this call site).
- `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` — its internal gate-lock
  acquisition (`tf-agile-focus-worktree-gate.lock`, currently default-budget) takes the raised
  budget; loud failure is already its contract — pin it.
- Tests: `tests/agile-focus-worktree-contract.test.mjs` (def shape; epic pin at :452-458),
  `tests/agile-focus-worktree-apply.test.mjs` (epic behavioral fixture exists at :132-162),
  `tests/campaign-timeouts.test.mjs` / `tests/campaign-builder.test.mjs` (budget pins).
- Unchanged: taskflow fork/vendor, `tests/pi-rpc-*` (integration suite, not in `test:unit`),
  the lock algorithm (stale eviction, re-entrancy), `epic-land.mjs` landing lock (master lock by
  design), the suite-lock budget in `gates.mjs`/`merge.mjs` (separate lock), `br-owner` lock
  exemption, the gate lock name and `GATE_TIMEOUT_MS`/`GATE_MAX_ATTEMPTS` values.
- `docs/plans/taskflow-pilot/agile-focus-worktree.md` may need a one-line lock-description
  update only if a docs pin requires it (the pinned arg table is unchanged).