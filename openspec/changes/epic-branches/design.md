# Design

Minimal working epic-branch: the epic gets its own branch and lock, leaves accumulate there, and the epic lands on master once at the end. Fine-grained hardening is deliberately deferred to follow-ups after a first real run.

## Decisions

### D1: Epic branch + dedicated worktree

Each `epic` campaign launch creates branch `tf-epic/<epic-id>` checked out in a dedicated worktree; the base repo stays on master. Leaf worktrees (`tf-focus/<issue>`) are created from the epic branch HEAD, so a leaf's diff is relative to the epic branch. A `tasks`-mode launch (no epic id) and a direct focus run keep today's master path, unchanged.

An already-existing `tf-epic/<epic-id>` ref or worktree not owned by a live campaign for that epic is **refused without mutation** (no force-delete, no reset to a new base) — this closes the destructive reuse paths in `acquireWorkspace` (`preflight.mjs:443–454`) and `reuseExistingWorktree` (`preflight.mjs:371–374`) for the first implementation. Full recovery/resume is deferred.

### D2: Leaves merge into the epic branch

`focus-merge.mjs` merges the leaf branch into the **epic branch** (not master) under `TF_MVP_EPIC_LOCK`. When the epic branch moved between prepare and merge, the leaf fails with a named `epic-moved` diagnostic, mirroring today's `base-moved` against master.

### D3: base-sha records the epic branch HEAD

`prepareWorkspace` / `preflight.mjs` stamp the epic branch HEAD into `base-sha.txt`, so moved-target detection compares against the epic branch for campaign leaves.

### D4: Dedicated epic lock

`TF_MVP_EPIC_LOCK` serializes leaf merges within one epic, separate from `TF_MVP_MERGE_LOCK` (master). Two different epics never contend on either lock for their leaf merges.

### D5: Final epic→master merge

A final campaign phase merges the epic branch into master under `TF_MVP_MERGE_LOCK`. The landing **refuses to proceed when any landed commit lacks acceptable leaf-gate evidence** (a red leaf is not carried to master). The campaign is reported complete only after that merge lands. After landing, the existing close checks run outside the merge lock, and the final report reflects the resulting closes. `campaign-report` stays reachable on failure (guard preserved); a failed landing still reports without closing issues.

The existing non-blocking `campaign-integration` check runs in the base repo; in epic mode it runs **after a successful landing** and is skipped when landing fails, so it tests the integrated result rather than pre-landing master.

### D6: Scheduling rule is policy

The orchestrator (launching session) decides which epics overlap by feature and serializes them; file overlap alone is fine. Not engine-enforced.

## Deferred to follow-up (explicitly out of scope for this change)

These are known gaps, deferred until a first real run shows they bite:

- **Epic-branch lifecycle on retry / duplicate launch** — the first implementation refuses an existing epic ref/worktree without mutation (D1); full recovery/resume is deferred.
- **Mixed-case leaf exclusion** — a post-merge-red leaf can sit in epic ancestry and be carried to master by the final merge; selective integration is not specified.
- **Final gate on the master SHA** — the leaf gate is bound to the handoff SHA, but the final epic→master merge is not yet gated on the combined master SHA.
- **Phase-graph pinning** — the dependency order for all-green / mixed / all-failed / conflict outcomes is not pinned.
- **Shared `info/exclude` serialization** — concurrent cleanups across epics can still clobber each other's markers.
- **Close-boundary evidence refinement** — the close requirement names the post-merge gate but not the final master-gate proof.

## Risks

- **Rework breadth**: the merge-target change ripples into base-sha, post-merge-gate, br-owner and br-export; each consumer must be re-pointed correctly.
- **Semantic conflicts across epics**: git auto-merges non-overlapping hunks, but incompatible edits to the same function slip past git.
- **Long-lived epic branches**: an epic branch that lives long drifts from master; the final merge may conflict.