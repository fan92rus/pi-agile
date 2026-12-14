# Proposal

## Why

Leaf worktrees are reused across runs, and a reused branch that carries no commits beyond `origin/main` stays pinned to whatever stale base it was last reset onto (observed 2026-12-14: worktree base two commits behind main, the user-scope flow copy moved mid-flight, unit red in the worktree only, leaf blocked). Separately, a nested `work-review` BLOCK verdict leaves no durable trace inside the worktree, so post-run inspection and the cleanup evidence export have nothing to read. Owner decision 2026-12-14 (items 1+3), verbatim: "Owner decision 2026-12-14 (items 1+3)."

## What Changes

- **Fix 1 (stale-base auto-reset):** in `acquireWorkspace`'s reuse path (`docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`, `reuseExistingWorktree`), when an existing leaf worktree is reused for a NEW run, its branch carries no commits beyond `origin/main`, and the tree is clean, reset it to the fresh main tip. If it has uncommitted changes or real commits, leave the work untouched (never destroy work); reuse cases where `origin/main` cannot be resolved keep today's salvage-and-reset behavior so existing preservation pins stay green.
- **Fix 3 (blocked-verdict persistence):** add a script phase immediately after `work-review` in the nested base flow (`docs/plans/taskflow-pilot/agile-focus.json` — the only place `work-review` exists as a real phase; the task text names `agile-focus-worktree.ts`, but its R1/audit-r6 comment at L170 records that `{steps.*}` never resolves in the outer def) that writes the nested flow's work-review result JSON (`{steps.work-review.json}` — same-flow reference, NOT inert) into the worktree `.taskflow-mvp/gate-verdict.json`, failing open on a missing value. The cleanup evidence export list MAY include it (optional; no cleanup pin may break).
- Pin both behaviors with tests: two new cases in `tests/preflight-worktree.test.mjs` (zero-commits-ahead reset; counterfactual one-real-commit untouched) and a contract-test pin in `tests/agile-focus-worktree-contract.test.mjs` asserting the phase exists and its binding references `steps.work-review.json` (not an unknown phase id), mirroring how that file pins other bindings.

## Capabilities

### New Capabilities

None — both fixes modify existing capabilities.

### Modified Capabilities

- `isolated-focus-runs`: ADDED requirement for the reused-worktree stale-base reset (never destroying work); MODIFIED "Base focus flow stays unchanged" so the base-flow phase-set change is expressed once, with the isolated path still composing by reference and copying no phases.
- `agile-focus-spec-cycle`: RENAMED "Six-phase reviewed cycle" (base spec L23) to the seven-phase cycle and MODIFIED it to include the persist phase after `work-review`; ADDED requirement pinning the persisted verdict binding (`{steps.work-review.json}`) and fail-open behavior.

## Impact

- Allowed file set (task parenthetical resolved per owner review): `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`, `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (named by the task; expect NO change — composition stays by reference and the serialized-def base-id ban must stay green), `docs/plans/taskflow-pilot/agile-focus.json` (actual Fix-3 phase home, work-review at L81), `tests/preflight-worktree.test.mjs`, `tests/agile-focus-worktree-contract.test.mjs`, plus the declared launch-test ripple `tests/agile-focus-worktree-launch.test.mjs` (six-phase deepEqual ~L216-220) and contract BASE_IDS pins (L49/L187). No other product file may change.
- `phase-runner.mjs` dispatches script phases by filename (`${phase}.mjs`, L28): no registry/table edit is required to add a phase; the persist mechanism (inline command vs new script under `mvp/scripts/`) is an implementation choice gated by the contract pin and the unit suite.
- Gate: `npm run test:unit` (excludes `tests/pi-rpc-*`, package.json L62) must pass with 0 failures. Conventional commit, push and `br close` are engine/owner steps, not flow steps.