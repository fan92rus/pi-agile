# Tasks

Minimal working epic-branch. Fine-grained hardening is deferred (see design.md "Deferred to follow-up").

## Group 1: Campaign def builder (`extensions/pi-agile/campaign.ts`)

- [x] 1.1 For an `epic` launch: create the epic branch `tf-epic/<epic-id>` + dedicated worktree at campaign start; base repo stays on master. (`tasks`-mode launch keeps the current master path.)
- [x] 1.2 Build each leaf def against the epic branch (leaf worktree based on epic branch HEAD; base-sha = epic branch HEAD).
- [x] 1.3 Bind the epic lock `TF_MVP_EPIC_LOCK` to the leaf merge phases.
- [x] 1.4 Add the final epic→master phase under `TF_MVP_MERGE_LOCK`: refuse landing when any landed commit lacks acceptable leaf-gate evidence; after landing, run the existing close checks outside the merge lock; `campaign-report` stays reachable on failure and reflects the resulting closes.
- [x] 1.5 Run the existing non-blocking `campaign-integration` check after a successful landing in epic mode (skipped when landing fails).
- [x] 1.6 Refuse an existing `tf-epic/<epic-id>` ref/worktree not owned by a live campaign, without mutation (D1).

## Group 2: Merge + prepare scripts

- [x] 2.1 `focus-merge.mjs`: merge target = epic branch; `epic-moved` diagnostic when the epic branch moved.
- [x] 2.2 `preflight.mjs` / `workspace-prepare.mjs`: stamp the epic branch HEAD into `base-sha.txt`.
- [x] 2.3 New final epic→master phase script: merge epic branch → master under `TF_MVP_MERGE_LOCK`.
- [x] 2.4 Re-point `base-sha.txt` consumers (post-merge-gate, br-owner, br-export) for the campaign case.

## Group 3: Tests

- [x] 3.1 Def-builder test: epic branch + worktree + epic lock + final phase present; a task-list-only fixture keeps the master path.
- [x] 3.2 focus-merge test: leaf merges into the epic branch; `epic-moved` fails with targets untouched.

## Group 4: Docs

- [ ] 4.1 Document the scheduling rule (orchestrator serializes feature-overlapping epics; file overlap alone is fine) in the campaign/skill docs.

## Group 5: Verification

- [x] 5.1 `openspec validate --all --strict` green.
- [x] 5.2 Full unit suite green.