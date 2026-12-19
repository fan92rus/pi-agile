# isolated-focus-runs — delta

## ADDED Requirements

### Requirement: Epic campaigns merge leaves into the epic branch

For an `epic` campaign launch, the system MUST merge each leaf into the campaign's epic branch (`tf-epic/<epic-id>`) under a dedicated epic lock (`TF_MVP_EPIC_LOCK`), record the epic branch HEAD as the leaf base SHA, and land the epic branch on master in a final campaign phase under the master merge lock (`TF_MVP_MERGE_LOCK`). `tasks`-mode launches and direct focus runs keep the existing master path, unchanged.

#### Scenario: Leaf merges into the epic branch

- **WHEN** a leaf's focus-merge phase runs in an epic campaign
- **THEN** it merges the leaf branch into the epic branch under `TF_MVP_EPIC_LOCK`, not into master
- **AND** the leaf's `base-sha.txt` equals the epic branch HEAD recorded at prepare time

#### Scenario: Final epic→master merge refuses red leaves

- **WHEN** the campaign reaches its final phase and no landed commit carries red leaf-gate evidence
- **THEN** the epic branch is merged into master under `TF_MVP_MERGE_LOCK`
- **AND** the campaign report marks the campaign complete only after that merge lands
- **AND** if any landed commit carries RED leaf-gate evidence, the landing is refused, master stays unchanged, affected issues stay open, and a failure report is emitted; absence of gate evidence (post-merge-gate disabled per owner decision 2026-12-16) warns by name in epic-land but never blocks the landing

#### Scenario: Different epics do not contend on the master lock

- **WHEN** two campaigns for different epics run concurrently
- **THEN** their leaf merges serialize on their own epic locks, never on the master merge lock
- **AND** the master merge lock is acquired only by the final epic→master phase

#### Scenario: Non-epic launches keep the master path

- **WHEN** a `tasks`-mode launch or a direct focus run applies its merge
- **THEN** it merges into master under `TF_MVP_MERGE_LOCK`, unchanged

#### Scenario: Campaign-integration follows a successful landing

- **WHEN** an epic campaign's final epic→master merge lands successfully
- **THEN** the non-blocking `campaign-integration` check runs in the base repo against the integrated result
- **AND** when the landing fails, `campaign-integration` is skipped (it depends on the landing phase)

### Requirement: Epic scheduling serializes feature-overlapping epics

The orchestrator MUST serialize epic campaigns whose leaves overlap on the same feature: two epics that touch the same feature run one after the other, never concurrently. File overlap alone is fine — epics whose leaves touch different features, even when they touch the same files, MAY run concurrently; the epic locks and merge machinery handle the coordination. The rule is documented in `docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` (campaigns/waves sections).

#### Scenario: Feature-overlapping epics run serially

- **WHEN** the orchestrator schedules two epics whose leaves change the same feature
- **THEN** the campaigns are serialized: one completes (merges and lands) before the next launches

#### Scenario: File overlap alone does not serialize

- **WHEN** two epics' leaves touch the same files but different features
- **THEN** the campaigns MAY run concurrently; no serialization is required from file overlap alone

#### Scenario: The rule is documented in both files

- **WHEN** the campaign guidance docs are inspected
- **THEN** both `docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` state the rule: the orchestrator serializes epics with feature-overlapping leaves; file overlap alone is fine

## MODIFIED Requirements

### Requirement: Worktree isolation

The system MUST create a dedicated git worktree through the existing workspace boundary and keep planning, editing, diff checks and the full gate inside it until the merge is applied. For an `epic` campaign launch the worktree is based on the epic branch HEAD; for a `tasks`-mode launch or a direct focus run it stays based on master, unchanged. The base repo stays on master in both cases.

#### Scenario: Successful run starts

- **WHEN** a non-epic isolated focus run (`tasks` mode or direct) is launched for an issue in a repository
- **THEN** a worktree based on the repository's current master is created by the shared workspace owner and the focus stage receives absolute paths into it

#### Scenario: In-worktree gate can resolve dependencies

- **WHEN** the repository declares `.taskflow/setup.sh` in its root and the worktree is fresh
- **THEN** prepare runs that script inside the worktree, installing dependencies there (a fresh per-worktree install reusing the global package cache), then the dependency-tree check runs before the leaf's gate
- **AND** a campaign for a repo that does not declare `.taskflow/setup.sh` fails closed at the campaign-start `repo-setup-check` gate with a pointer to the skill section; the base commit is stamped in `.taskflow-mvp/base-sha.txt` and a second acquisition of the same worktree reuses it without duplicating the prepare-added exclusions

#### Scenario: Base tree during work

- **WHEN** the focus stage is editing and reviewing code
- **THEN** the repository's master working tree contains no changes produced by that run

#### Scenario: Epic campaign worktree base

- **WHEN** an epic campaign leaf worktree is prepared
- **THEN** it is based on the epic branch HEAD, and the base repo remains on master

#### Scenario: Existing epic ref is refused without mutation

- **WHEN** an epic campaign launch finds an already-existing `tf-epic/<epic-id>` ref or worktree that is not owned by a live campaign for that epic
- **THEN** the launch refuses without mutating the ref or the worktree (no force-delete, no reset to a new base)

### Requirement: Locked merge application

The system MUST apply the agent's decisions in a locked merge phase that creates a two-parent merge commit and writes the commit handoff used by the br boundary. For an `epic` campaign launch the locked phase merges into the epic branch under `TF_MVP_EPIC_LOCK`; for a non-campaign launch it merges into master under `TF_MVP_MERGE_LOCK`. When the target branch moved between the decision and the locked merge, the leaf rebases its branch onto the fresh tip once and continues (audit r4 H1: strict refuse-on-move killed every parallel leaf after the first); when the rebase conflicts, the phase refuses with the named `REBASE_CONFLICT` diagnostic, leaving the target untouched and retaining the worktree with its decision artifact and the `rebase-conflict.json` marker.

#### Scenario: Merge phase runs

- **WHEN** the agent has recorded its decisions and the target branch still matches the recorded base
- **THEN** the merge phase runs under the applicable lock (epic lock for an epic-campaign leaf, master lock for a `tasks` or direct run) and never lets two authors mutate the same target concurrently

#### Scenario: Base moved

- **WHEN** the target branch changed between the agent's decision and the locked merge phase and the leaf rebases cleanly onto the fresh tip
- **THEN** the merge proceeds against the fresh tip and the leaf still lands (a sibling move no longer kills it)

#### Scenario: Base moved with a conflicting rebase

- **WHEN** the target branch changed between the agent's decision and the locked merge phase and the rebase onto the fresh tip conflicts
- **THEN** the run fails with the named `REBASE_CONFLICT` diagnostic, the target is untouched, and the worktree with its decision artifact and `rebase-conflict.json` is retained

#### Scenario: Invalid commit shape

- **WHEN** the merge produced a commit that is not a two-parent merge commit (rebase or fast-forward)
- **THEN** the run fails before issue close and the commit hash is retained in the artifacts

#### Scenario: Epic moved

- **WHEN** the epic branch changed between the leaf's decision and its locked merge
- **THEN** the leaf rebases onto the fresh epic tip and merges; only a conflicting rebase fails the leaf with `REBASE_CONFLICT`, the epic branch stays untouched by that leaf, and its decision artifact is retained

### Requirement: Post-merge gate is a manual mode, not a leaf pipeline phase

The leaf pipeline MUST NOT carry a post-merge gate phase (owner decision 2026-12-16): after the merge the tree is assumed good and a broken merge surfaces at the next leaf's in-round gate; the single full gate run lives in-round inside focus. The phase-runner post-merge-gate mode remains for manual runs and keeps its SHA-bound behavior: it runs the full gate on the exact merged target SHA exactly once per moved-target run, before br close. For an `epic` campaign launch the target is the epic branch (the leaf's handoff SHA is the epic-branch merge commit); for a non-campaign launch it is master. When the merge did not move the target (handoff SHA equals the prepare-time base SHA), the gate MUST skip the full gate, record `status: "skipped"` with reason `main-not-moved`, and succeed without running the gate command. When the target moved, the gate MUST run under a gate lock separate from the merge lock, retrying within a bounded attempt cap; per-target locking keeps leaves of different epics from waiting on each other. The final epic→master merge is not separately gated in this change (deferred).

#### Scenario: Manual gate passes

- **WHEN** the full gate passes on the verified merge commit of a moved-target run
- **THEN** the boundary may close the issue and the leaf result records that SHA
- **AND** the gate command ran exactly once against that merged SHA

#### Scenario: Manual gate runs concurrently

- **WHEN** another leaf targeting the same branch attempts to merge while the post-merge gate is running
- **THEN** it waits on that target's merge lock and cannot change the SHA under the running gate
- **AND** a leaf targeting a different branch (a different epic) does not wait on that target's merge lock; repository-wide gate serialization still holds on the separate gate lock

#### Scenario: Manual gate is skipped when the merge did not move main

- **WHEN** the merge handoff SHA equals the prepare-time base SHA stamped at worktree preparation
- **THEN** the gate command runs zero times, the phase succeeds, and the gate artifact records `status: "skipped"` with reason `main-not-moved`

#### Scenario: Missing base evidence fails safe

- **WHEN** the prepare-time base SHA file is missing or empty when the gate phase runs
- **THEN** the gate phase runs the full gate on the merged SHA instead of skipping

#### Scenario: Bounded retries on a red gate

- **WHEN** the gate command exits non-zero on a moved-target run
- **THEN** the phase retries within a bounded attempt cap of 3 attempts total and then fails naming the gate exit status, keeps the gate log, and writes no success artifact

#### Scenario: Campaign leaf gate is bound to the handoff SHA

- **WHEN** an epic campaign leaf's post-merge gate runs
- **THEN** it runs on the leaf's handoff SHA (the epic-branch merge commit), not a later read of the live epic HEAD

### Requirement: Agent-owned conflict decision

The agent MUST decide conflicts in the leaf worktree against the leaf's own target and handoff SHA. For an `epic` campaign launch that target is the epic branch; for a non-campaign launch it is master.

#### Scenario: Clean merge

- **WHEN** the leaf merge is clean against the leaf's target
- **THEN** the leaf proceeds without operator consultation

#### Scenario: Conflicted merge

- **WHEN** the leaf merge conflicts against the leaf's target
- **THEN** the agent resolves it and the gate runs on the resolved target SHA before success

#### Scenario: Operator consultation

- **WHEN** the conflict is not resolvable by the agent
- **THEN** the run escalates to the operator and does not close the issue

### Requirement: Issue close stays behind the boundary

The system MUST close the br issue in a dedicated boundary phase only after the merge commit exists, is a two-parent merge commit, is an ancestor of master and the post-merge gate phase succeeded. In an epic campaign a green leaf on an unlanded epic does not pass the master-ancestry check, so its issue stays open until the final epic→master merge lands; on final-merge failure the affected issues remain open.

#### Scenario: Valid merge commit

- **WHEN** the verified merge commit satisfies the boundary's shape check
- **THEN** the boundary closes the issue and records the commit in the transition comment

#### Scenario: Missing handoff

- **WHEN** the merge phase did not write a commit handoff
- **THEN** the boundary refuses to close and the run fails without pushing

#### Scenario: Skipped gate still requires a real merge commit

- **WHEN** the gate was skipped because the merge did not move the target and the handoff is not a two-parent merge commit
- **THEN** the boundary refuses to close exactly as before, without acquiring the repository merge lock

#### Scenario: Leaf issue stays open until the final merge lands

- **WHEN** a leaf merged into the epic branch but the final epic→master merge has not landed
- **THEN** that leaf's issue is not closed (the master-ancestry check fails)
- **AND** on final-merge failure the affected issues remain open