# Proposal

## Why

External-repo campaigns carry two live defects, observed 2026-12-16 in relampa campaign `mxq5n4a1` (leaf `relampa-rnskm.2`). (D1) The nested `agile-focus` flow's script phases (`persist-verdict`, `final`) resolve `phase-runner.mjs` under `{args.issueCwd}` — the target worktree — a path that exists only when the target repo IS pi-agile; for a fresh flutter/dotnet checkout, leaf children 5/6 died with `Cannot find module 'D:\Temp\pi-agile-worktrees-...'`, so `gate-verdict.json` is never persisted (work-author re-dispatch loses its blocker list) and the final summary never lands. (D2) The merge-lock wait budget starves under long gates: the 5-minute shared default — and even the current 30-minute campaign bake, which has no margin — is shorter than the observed 30-60+ min gate holds (holder pid 39284 alive since 21:17 local), so a sibling leaf's `focus-merge` dies with `timed out waiting for merge lock`. This is the audit r10 A-F2/F3 class, alive for any gate longer than the budget.

## What Changes

- The base flow `docs/plans/taskflow-pilot/agile-focus.json` declares a new `scriptCwd` argument — the flow-owning repo root (the pi-agile install path, known at campaign-build time). Its script phases (`persist-verdict`, `final`) resolve `phase-runner.mjs` through `{args.scriptCwd}` instead of `{args.issueCwd}`. Agent/gate phases keep the worktree (`issueCwd`) as cwd, and script-phase artifacts (`gate-verdict.json`, final summary) stay written under the worktree. A launch whose `scriptCwd` cannot resolve fails at argument validation — not deep inside a phase.
- The outer worktree defs (`docs/plans/taskflow-pilot/agile-focus-worktree.ts`, both builders) declare `scriptCwd` and bind it into the focus stage; the campaign builder (`extensions/pi-agile/campaign.ts`) bakes its default from the extension's own install path (`pilotDir`).
- Campaign lock-wait budget becomes hold-relative: every launch bakes `TF_MVP_TEST_LOCK_WAIT_MS` >= the longest timeout among phases that can hold the merge lock (including the gate-holding `post-merge-gate` mode's phase cap) + at least 300,000 ms margin, and every waiting lock-holding phase timeout >= the baked budget so the wait is observable within the phase cap. The shared merge-lock defaults (`merge-lock.mjs` `WAIT_MS`, `DEFAULT_LOCK_WAIT_MS`) stay unchanged.
- Contract doc (`docs/plans/taskflow-pilot/agile-focus-worktree.md`) and the affected pins (arg table, `with` binding, budget relation tests) update with the change.

Supersession note: the un-archived change `fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget` (implemented in c1d44fe) set a fixed 1,800,000 ms floor. Its epic-gate serialization requirement is stale — `post-merge-gate` was dropped from the leaf pipeline (owner decision 2026-12-16, commit 3df2914; the main spec already carries "Post-merge gate is a manual mode, not a leaf pipeline phase"). This change replaces the fixed floor with the timeout-relative rule above; the old change is left untouched for the owner to archive or retire.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `isolated-focus-runs`: new requirement — script phases resolve pipeline scripts from the flow-owning repo root (`scriptCwd`), never from the target worktree; new requirements — campaign merge-lock wait budget covers the longest lock hold plus margin and stays observable within the waiter's phase cap; "Base focus flow stays unchanged" and "Focus stage is one composing unit" adjusted for the `scriptCwd` argument (seven → eight nested bindings).
- `agile-run-orchestration`: "Epic leaves use isolated focus runs" — the campaign-start scenario binds `scriptCwd` from the flow-owning repo root in addition to the seven task-text-derived args.

## Impact

- `docs/plans/taskflow-pilot/agile-focus.json` — `scriptCwd` arg; `persist-verdict`/`final` script path. The saved user-scope flow copy must be re-saved after the source change (the source/saved comparison is reviewed in-flow).
- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` — `scriptCwd` arg + focus-stage binding in both builders; lock-phase timeouts if the budget relation requires raising them.
- `extensions/pi-agile/campaign.ts` — bake the `scriptCwd` default from the install path; adjust `CAMPAIGN_LOCK_WAIT_MS` and lock-phase caps to satisfy the budget relation.
- `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs` — only if a resolution adjustment is needed here; the env plumbing (`TF_MVP_TEST_LOCK_WAIT_MS` → `parseLockWaitMs`) already exists.
- Tests: `tests/agile-focus-worktree-contract.test.mjs` (arg table, `with` binding), `tests/agile-focus-worktree-launch.test.mjs` (base-flow arg comparison), `tests/campaign-builder.test.mjs` (budget relation), `tests/agile-focus-worktree-apply-locking.test.mjs` (synthetic holder), plus a new/extended external-repo fixture pin for D1.
- `docs/plans/taskflow-pilot/agile-focus-worktree.md` — arg table and binding count (pinned doc, "Worktree contract documentation is pinned to the tested def builder").
- Unchanged: `merge-lock.mjs` defaults, `merge.mjs` (y0gz owns it), preflight/epic-prepare (7pmj owns those), the taskflow fork (unless the script-timeout-ceiling verification forces a fork change — record the resolution), `tests/pi-rpc-*` integration suite (not in `test:unit`).