# Proposal

## Why

The SHA-bound post-merge gate reruns the full gate suite on every `agile-focus-worktree` run, even when the locked merge did not move master (a leaf with no new commits makes `git merge --no-ff` a no-op, leaving the tree exactly at the already-gated base SHA), and `br-owner`'s br close rides the repository merge lock even though br's own storage write-lock already serializes br writes. The gate contract becomes: **full gate on the merged master SHA, once per moved-main** — run it exactly when main moved, skip it when it did not, serialize moved-main gate runs under a gate lock separate from the merge lock with a bounded retry cap, and take br close out of the merge lock.

## Owner decisions (verbatim, authoritative)

- "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close"
- "task-specific path and preservation decisions come only from" the caller-supplied task text (the planning seed supplied for this run is empty; the prior-review handoff is the blocker record `verdict: "pass", blockers: []`, slug `merge-queue-gates`).
- Preservation rules from the task text: do NOT touch the taskflow fork (`D:/Documents/Repositories/taskflow`), the `vendor/` tarballs, or the saved def (`~/.pi/agent/taskflows/agile-focus-worktree.json`); do not hardcode any toolchain (npm/node) in the pipeline.
- "br-owner out of the lock relies on br's own storage write-lock; keep its read-only git checks."

## What Changes

- `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs`: remove `br-owner` from `BASE_REPO_PHASES` so the br-owner phase no longer acquires the repository merge lock; br writes serialize on br's own storage write-lock, and the phase's read-only git shape checks stay unchanged (`br-owner.mjs` itself is not edited).
- `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs`: skip the full gate when the merge did not move main (merge handoff SHA equals the prepare-time base SHA) — write a `status: "skipped"` artifact and exit 0 without running the gate command; for moved-main runs, acquire a gate lock separate from the merge lock and run the full gate on the merged master SHA with a bounded retry cap (3 attempts total), keeping the existing success/failure output and artifact shapes.
- `tests/agile-focus-worktree-contract.test.mjs`: update the phase-order and gate-contract assertions to the new invariant — pin that `BASE_REPO_PHASES` excludes `br-owner`, and pin the skip/run/retry behavior with a counting gate command against a throwaway git fixture, plus the toolchain-agnostic source pin.
- `tests/agile-focus-worktree-apply.test.mjs` (widened, call-graph required): its `BASE_REPO_PHASES` pin literally lists `br-owner` among the locked phases, so the mandated phase-runner change turns that assertion red; update it to the new lock set. This is the only parser of the literal outside the script itself.
- `docs/plans/taskflow-pilot/agile-focus-worktree.md`: document that the launcher selects the fast gate subset for the repository's ecosystem and that the pipeline is toolchain-agnostic (`TF_MVP_GATE_COMMAND` is the only gate-command source; no pipeline script hardcodes a runner), plus one sentence stating the new gate invariant. Every string pinned by `tests/agile-focus-worktree-docs.test.mjs` is preserved.

Unchanged by design: the def builder (`agile-focus-worktree.ts`), the saved def, `br-owner.mjs`, `focus-merge.mjs`, `merge-lock.mjs` (reused, not modified), the taskflow fork, `vendor/`. The def's br-owner phase keeps its now-inert `TF_MVP_MERGE_LOCK` binding so the saved def stays byte-stable with the builder.

## Capabilities

### New Capabilities

_None — this change modifies existing capabilities only._

### Modified Capabilities

- `isolated-focus-runs`: the post-merge gate requirement changes from "always rerun the full gate under the merge lock" to "full gate on the merged master SHA, once per moved-main" (skip when main did not move, separate gate lock, bounded retries); the issue-close requirement's "full gate has passed" becomes "post-merge gate phase succeeded (gated or explicitly skipped)"; a new requirement puts br close outside the repository merge lock on br's own storage write-lock.
- `worktree-launch-recipe`: a new requirement documents the launcher-selected fast gate subset and the toolchain-agnostic pipeline; the pinned-documentation-contract requirement's contract-suite scenario is updated from a fixed 13-test baseline to the suite passing in full with the updated invariant assertions.

## Impact

- Code: `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs`, `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs`.
- Tests: `tests/agile-focus-worktree-contract.test.mjs` (the named full gate), `tests/agile-focus-worktree-apply.test.mjs` (widened by call graph), with `tests/agile-focus-worktree-docs.test.mjs`, `tests/agile-focus-worktree-merge.test.mjs` and `tests/agile-focus-worktree-worktree.test.mjs` as regression neighbors that must stay green.
- Docs: `docs/plans/taskflow-pilot/agile-focus-worktree.md` (launch recipe + gate invariant sentence).
- No dependency, schema or saved-def changes; no new environment variable is added to the def (the gate lock path is derived from `TF_MVP_REPO`).
- Scope note: the planner session authors only the OpenSpec artifacts; no product code is written here. Implementation happens downstream per `tasks.md`. No commit, no push, no br close inside this change — the parent/orchestrator handles those.