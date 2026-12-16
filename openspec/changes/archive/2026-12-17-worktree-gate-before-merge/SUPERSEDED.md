# SUPERSEDED (2026-12-17)

Owner decision 2026-12-16 (pi-agile, wave after y0gz/6bax): the `worktree-gate`
pre-merge phase and the `post-merge-gate` phase are REMOVED from the leaf
pipeline (commit 3df2914). The ADDED requirements below ("non-optional
pre-merge gate blocks the merge path", SHA-bound post-merge gate before br
close) no longer describe the pipeline: the single full gate run lives in-round
inside the nested focus flow (work-review owns it); after the merge the tree is
assumed good; the phase-runner worktree-gate/post-merge-gate modes survive for
manual runs only.

Do NOT re-implement these requirements. Current contract:
openspec/specs/isolated-focus-runs/spec.md (Requirement: Post-merge gate is a
manual mode, not a leaf pipeline phase) and docs/CAMPAIGN.md (eight-phase order).
