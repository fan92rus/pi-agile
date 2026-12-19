# Proposal

The pi-agile campaign pipeline runs leaves in isolated worktrees and merges each leaf into master under one global merge lock (`TF_MVP_MERGE_LOCK`). The owner wants independent parallel work on multiple epics: each epic should accumulate its own leaves on its own branch and land on master once at the end.

## What Changes

- An `epic` campaign launch gets a branch `tf-epic/<epic-id>` and a dedicated worktree; the base repo stays on master. A `tasks`-mode launch keeps today's master path.
- Leaves merge into their epic branch under a dedicated epic lock (`TF_MVP_EPIC_LOCK`), not into master.
- `base-sha.txt` records the epic branch HEAD; moved-target detection compares against the epic branch for campaign leaves.
- A final campaign phase merges the epic branch into master under `TF_MVP_MERGE_LOCK`; the campaign is complete only after it lands.
- The non-blocking `campaign-integration` check runs after a successful landing in epic mode and is skipped when landing fails (task 1.5).
- The orchestrator serializes epics that overlap by feature (policy, not engine code); file overlap alone is fine.

Scope is deliberately minimal: fine-grained hardening (epic-branch lifecycle on retry, mixed-case leaf exclusion, final gate on the master SHA, phase-graph pinning, `info/exclude` serialization, close-boundary evidence) is deferred to follow-ups after a first real run (see design.md).

## Impact

- Affected specs: `isolated-focus-runs` (new requirement for epic-branch campaign merges).
- Affected code: `extensions/pi-agile/campaign.ts` (def builder), `docs/plans/taskflow-pilot/mvp/scripts/focus-merge.mjs`, `preflight.mjs` / `workspace-prepare.mjs`, a new final epic→master phase script, campaign tests, and the campaign/skill docs.