# isolated-focus-runs Specification

## Purpose

Runs one caller-supplied task text through the existing text-only agile-focus reviews in a dedicated worktree, then applies an agent-decided merge into master under the existing merge lock, with explicit publication control and a durable leaf result.

Owner decision for this leaf, verbatim: "Owner approved a focus-only worktree launch mode now so remaining groups can be developed in parallel. Implement only this leaf. Do not start groups 3-7. Keep the full nine-phase def and the base agile-focus flow unchanged. Use taskflow action=run with detach:true for the wrapper. Parent handles commit, push and br close."

## Requirements

### Requirement: Focus-only worktree run is launchable now

The system MUST expose a focus-only worktree definition with exactly `worktree-prepare → focus → cleanup`. It MUST reuse the group 1/group 2 prepare and nested focus contracts, run cleanup in the repository cwd, and MUST NOT include merge, br, report, commit, push or issue-close behavior while groups 3–7 are absent.

#### Scenario: Focus-only definition shape

- **WHEN** a caller requests the focus-only definition
- **THEN** it contains exactly three chained phases in that order and no `merge-agent`, `focus-merge`, `post-merge-gate`, `br-owner`, `br-export` or `report` phase
- **AND** its serialized form contains no commit, push, issue-close, merge-lock or merge-model command

#### Scenario: Detached launch from exported JSON

- **WHEN** the caller emits the definition as JSON and starts a detached Taskflow run with it
- **THEN** no phase is copied by hand and the nested focus stage binds exactly `taskText`, `issueCwd` from `worktreeCwd`, `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed` with strict interpolation
- **AND** prepare binds `TF_MVP_REPO`, `TF_MVP_WORKTREE_CWD`, `TF_MVP_BRANCH`, `TF_MVP_TASK_ID` and `TF_MVP_BLOCKER_DIR` while cleanup runs in the repository cwd

#### Scenario: Focus-only failure retains diagnostics

- **WHEN** the focus-only run fails
- **THEN** its failure hook runs cleanup within 60 seconds with `TF_MVP_KEEP_WORKTREE=1` and binds no hardcoded run id; the run id comes from the phase-runner derivation of `TASKFLOW_DETACHED_CONTROL_RUN_ID`, and non-detached calls keep the documented fallback
- **AND** no merge, issue close or push is attempted

### Requirement: Base focus flow stays unchanged

The system MUST keep the saved `agile-focus` definition and its six-phase, text-only contract unchanged; the isolated path composes it as a nested stage by reference rather than copying or editing its phases.

#### Scenario: Isolated path launches

- **WHEN** an isolated focus run is started
- **THEN** the saved `agile-focus` definition is unchanged by this path and is invoked by reference

#### Scenario: Direct focus run remains available

- **WHEN** a direct `agile-focus` run is started without the worktree option
- **THEN** it behaves as before: text-only input, no worktree, no commit, no push and no issue close, including its inherited log example

### Requirement: Nested plan authorization stays text-only

The system MUST treat the base flow's planner/reviewer PASS agreement on the OpenSpec change, including its informational `specFiles` list, as the only plan authorization for the nested focus stage. The isolated path MUST NOT add a human approval phase, pass an issue id as a requirements source to the nested flow, or require a hash-based spec-identity check.

#### Scenario: Nested review passes

- **WHEN** the nested adversarial plan-review returns PASS with empty blockers
- **THEN** that agreement authorizes the nested worker and the isolated path adds no approval phase or hash gate

#### Scenario: Issue body becomes text before launch

- **WHEN** the caller reads a br issue and launches the isolated run
- **THEN** the nested flow receives only the resulting `taskText` and never an issue id as a live argument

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

### Requirement: Focus stage is one composing unit

The system MUST invoke the unchanged saved `agile-focus` flow as one nested stage binding exactly the seven arguments declared by the current base flow: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed`.

#### Scenario: Stage arguments bound

- **WHEN** the outer flow starts its focus stage
- **THEN** the inner focus run reads the caller-supplied `taskText` as its only requirements source and sees the diff from the worktree as `issueCwd`, not from the invoking session's cwd
- **AND** `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed` are bound to the same values as the outer run, with no other nested contract argument

#### Scenario: Gate execution location

- **WHEN** the focus stage runs its launch-bound gate command
- **THEN** the command executes with the worktree as its working directory and inherited log examples remain unchanged

#### Scenario: Stage verdict consumed

- **WHEN** the inner focus run finishes
- **THEN** its final report is available to the merge phase as the authoritative plan/work review evidence

### Requirement: Worktree bookkeeping never enters the merge

The system MUST exclude blocker mirrors and Taskflow bookkeeping from the worktree diff regardless of linked-worktree layout or the target repository's `.gitignore`, and MUST remove those exclusions when the workspace is released.

#### Scenario: Blocker artifacts written

- **WHEN** a focus stage writes blockers or Taskflow metadata inside the worktree
- **THEN** exclusion is written to the path resolved by `git rev-parse --git-path info/exclude` from that worktree, with marker-bounded entries that identify only this prepare invocation
- **AND** `git status --porcelain` in the worktree shows no blocker mirror or `.taskflow-mvp/*` bookkeeping and a sibling worktree is unaffected

#### Scenario: Workspace released

- **WHEN** success cleanup releases the worktree, or `TF_MVP_KEEP_WORKTREE=1` failure cleanup retains it
- **THEN** only this run's prepare-added exclusion block is removed before the durable pointer is written, operator entries and other runs' blocks are preserved, the retained worktree is not removed by failure cleanup, and no exclusion leaks into other worktrees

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

### Requirement: Run-scoped artifacts are bound to the detached run id

The system MUST derive `TF_MVP_RUN_ID` from `TASKFLOW_DETACHED_CONTROL_RUN_ID` in `phase-runner.mjs` when no explicit `TF_MVP_RUN_ID` was passed, MUST NOT add a run-id argument to the def arg table, and MUST keep the existing unknown-run/legacy fallback for non-detached calls.

#### Scenario: Detached run derives the run id

- **WHEN** a script phase runs inside a detached control session whose environment carries `TASKFLOW_DETACHED_CONTROL_RUN_ID` and no explicit `TF_MVP_RUN_ID` is passed
- **THEN** the phase sees `TF_MVP_RUN_ID` equal to the detached control run id and its artifacts are run-scoped

#### Scenario: Explicit binding wins

- **WHEN** the def or the caller passes `TF_MVP_RUN_ID` explicitly
- **THEN** the derivation is skipped and the explicit value is used unchanged

#### Scenario: Non-detached call keeps the fallback

- **WHEN** neither a detached control run id nor an explicit `TF_MVP_RUN_ID` is present
- **THEN** the phase keeps the existing unknown-run/legacy fallback and no new error is introduced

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

### Requirement: Leaf result and decision artifacts survive cleanup

The system MUST write `result.json` and `result.<runId>.json` with `status`, `merged`, `brClosed` and `commit`, bind `freshTokens` and `cacheReadTokens` from the outer leaf run state when usage exists, copy the run-scoped result to the shared results directory and export `focus-merge-decisions.json`, `merge-conflict.json` and `merge-resolution.json` before releasing the worktree, verifying byte equality of every copy.

#### Scenario: Successful cleanup

- **WHEN** a leaf completes and success cleanup runs
- **THEN** both result files are written, the run-scoped result and named decision/conflict artifacts are in the shared results directory byte-identical to their worktree sources, and the worktree and branch are removed only afterwards

#### Scenario: Conflicted success

- **WHEN** a leaf succeeds after conflicts
- **THEN** the exported decision and conflict artifacts still name every resolution and its evidence after cleanup

#### Scenario: Token fields come from the outer leaf run state

- **WHEN** a green leaf's report phase runs with a real run id bound and the outer leaf run state carries phase usage
- **THEN** the result reports all four required fields (`status`, `merged`, `brClosed`, `commit`) and non-zero `freshTokens`/`cacheReadTokens` bound from that run state, keyed by the real run id and never by a hardcoded run id
- **AND** explicit `TF_MVP_FRESH_TOKENS`/`TF_MVP_CACHE_READ_TOKENS` bindings keep priority over the run-state usage

#### Scenario: Campaign report reads the exported artifact

- **WHEN** the campaign report reads the exported leaf artifact from the shared results directory
- **THEN** the campaign row carries the leaf's `status`, `merged`, `brClosed`, `commit` and token fields instead of a `missing` row

### Requirement: Publication is opt-in

The system MUST control push through `TF_MVP_PUSH`: the new path sets `0` by default and `1` only when invoked with `push: true`; absence of the variable preserves legacy behavior for direct script callers that do not use the new path.

#### Scenario: Default isolated run

- **WHEN** an isolated run finishes successfully without `push`
- **THEN** master has the local merge commit and br is closed, while the remote is unchanged by this run

#### Scenario: Push requested

- **WHEN** an isolated run finishes successfully with `push: true`
- **THEN** the verified master commit is pushed after the post-merge gate and br close

#### Scenario: Migrated campaign default

- **WHEN** a campaign runs through the migrated leaves without `push`
- **THEN** its leaves also leave the remote unchanged, implementing the owner's opt-in decision

#### Scenario: Env absent

- **WHEN** `br-export.mjs` is called without `TF_MVP_PUSH`
- **THEN** its push behavior remains the same as before this change

#### Scenario: Invalid gate value is refused

- **WHEN** `br-export.mjs` is called with a `TF_MVP_PUSH` value other than `0`, `1` or absent
- **THEN** the phase fails with an error naming `TF_MVP_PUSH` and no push is attempted

#### Scenario: Push is a real behavior against a throwaway remote

- **WHEN** `br-export.mjs` runs against a repository with a throwaway remote and a local commit ahead of it, once per gate value
- **THEN** with the variable absent the remote advances (legacy behavior), with `0` the remote ref is unchanged, and with `1` the remote advances to the local commit, each verified by reading the remote's own ref, never by a mocked assertion

### Requirement: Failed runs retain diagnostics

The system MUST NOT merge, close or push when the focus stage is blocked or failed, when the full gate is red, or when the merge cannot produce a verified commit; diagnostics and the worktree path MUST remain available for inspection.

#### Scenario: Focus blocked

- **WHEN** a review gate in the focus stage blocks and failure cleanup runs with `TF_MVP_KEEP_WORKTREE=1`
- **THEN** no merge is attempted, master is untouched, cleanup owns the durable pointer write, and the pointer, worktree and blocker artifacts are retained without releasing the workspace

#### Scenario: Post-merge gate red

- **WHEN** the full gate fails on master after merging
- **THEN** the run fails before br close and before push, the gate log is retained, and success cleanup is not run

### Requirement: Concurrent worktree prepares are serialized

The system MUST serialize concurrent workspace acquisitions of one base repository through a cross-process lock derived from the repository path, so no two prepares run `git worktree add` at the same time, and MUST release that lock on both success and fatal failure.

#### Scenario: Four concurrent prepares

- **WHEN** four workspace-prepare phases run concurrently against one base repository
- **THEN** the recorded `git worktree add` intervals never overlap, all four prepares succeed, and all four worktrees are registered

#### Scenario: Lock released on success

- **WHEN** a prepare completes successfully
- **THEN** the prepare lock directory does not exist afterwards

#### Scenario: Lock released on fatal failure

- **WHEN** a prepare fails and exits with `process.exit(1)`
- **THEN** the prepare lock directory does not exist afterwards and the next prepare succeeds

### Requirement: Worktree add timeout is 120 s with an env override

The system MUST default the `git worktree add` timeout to 120000 ms, MUST keep every other git call at the historical 30000 ms deadline, and MUST let `TF_MVP_WORKTREE_TIMEOUT_MS` override only the worktree-add timeout.

#### Scenario: Default when unset or empty

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is unset or empty
- **THEN** the worktree-add timeout is 120000 ms

#### Scenario: Explicit override applies to the add call only

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is a positive integer
- **THEN** the `git worktree add` call receives that value as its deadline while ordinary git calls keep 30000 ms

#### Scenario: Invalid override is refused

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is not a positive integer
- **THEN** the prepare fails with an error naming the variable

### Requirement: Prepare exclusions are removed run-scoped

The system MUST remove only the exact `taskId`/`runId` marker block from the shared `info/exclude` by default. Removal of older blocks of the same task MUST be an explicit named option that logs each removed block as evidence, never the default.

#### Scenario: Two retained runs clean independently

- **WHEN** two retained runs of one task each hold a marker block and keep-mode cleanup runs for one of them
- **THEN** only that run's block is removed, the other run's block and operator lines remain, and `git status --porcelain` in the worktree stays clean

#### Scenario: Legacy removal is an explicit named option

- **WHEN** a caller passes the named legacy option
- **THEN** older blocks of the same task are removed too and each removed block is logged as evidence; without the option the default removes only the exact block

#### Scenario: Non-detached fallback preserved

- **WHEN** cleanup runs without any bound run id in a non-detached call
- **THEN** the documented unknown-run/legacy fallback behavior is preserved and no new error is introduced

### Requirement: Focus-only success retains the worktree for parent integration

The system MUST keep the worktree after a successful focus-only run: its success cleanup phase binds `TF_MVP_KEEP_WORKTREE=1` with reason `focus-success-pending-integration`, reusing the keep mode that skips workspace release; the retained-worktree pointer names the real run id and the leaf's uncommitted diff stays readable until the parent integrates.

#### Scenario: Successful focus-only run retains the worktree

- **WHEN** a code-changing focus-only run succeeds and its success cleanup runs
- **THEN** the worktree and its branch still exist, no workspace release ran, and the retained-worktree pointer names the worktree, branch, task id, the real run id and reason `focus-success-pending-integration`

#### Scenario: Uncommitted diff survives and stays readable

- **WHEN** the nested text-only focus stage leaves uncommitted changes in the worktree
- **THEN** the retained worktree still shows those changes through git status and git diff, and the flow performed no commit, push or issue close

#### Scenario: The merge path keeps releasing on success

- **WHEN** the nine-phase definition is built
- **THEN** its success cleanup phase binds neither retention variable, because its merge phases commit the leaf work to master before cleanup runs

#### Scenario: Run id comes from the detached derivation

- **WHEN** the success cleanup phase runs inside a detached control session carrying `TASKFLOW_DETACHED_CONTROL_RUN_ID` with no explicit run id bound
- **THEN** the pointer's run id equals that detached control run id, and a non-detached call keeps the documented fallback

### Requirement: Detached worktree launch attaches to the live session and notices terminal failures

The system MUST launch a detached `agile-focus-worktree` run through the existing `agile_taskflow` → `taskflowLaunchTool` → `launchTaskflow` host adapter without adding a second launch path, MUST attach the launched run to the live session, and MUST deliver a terminal failure notice that names the failed phase of a direct (non-campaign) run; the campaign leaf-failure notice MUST stay byte-identical.

#### Scenario: Detached worktree launch attaches

- **WHEN** a caller starts the saved `agile-focus-worktree` flow with detached ownership through `agile_taskflow`
- **THEN** the launch carries the live UI so the host attaches the view to the live session, and the session records the run so restart restore never stacks a second view

#### Scenario: Direct-run failure names the failed phase

- **WHEN** a direct worktree run reaches a terminal failed state
- **THEN** the notice names its first failed phase by its own id instead of an unknown `leaf-*` phase, and a campaign leaf-failure notice remains byte-identical to the previous text

#### Scenario: Restart restore does not stack a second view

- **WHEN** a live detached worktree run is still running when Pi restarts
- **THEN** the existing flow-name-agnostic restore re-attaches exactly one view per (session, run) and records the dedupe key, exactly as `tests/detached-run-restore.test.mjs` pins

#### Scenario: Direct saved agile-focus launch stays unchanged

- **WHEN** a direct saved `agile-focus` launch is started without the worktree option
- **THEN** it runs with no worktree, no commit, no push and no issue close, including its inherited log example, and the launch forwards only the saved flow name, the caller args and the live UI

### Requirement: Worktree contract documentation is pinned to the tested def builder

The system MUST document the worktree argument contract, the nine-phase order, the `TF_MVP_PUSH` default, the base-moved policy and failure retention in `skills/agile-solve/SKILL.md`, `docs/CAMPAIGN.md` and `docs/plans/taskflow-pilot/agile-focus-worktree.md`, and the documented examples MUST match the tested def builder.

#### Scenario: Documentation matches the builder

- **WHEN** the docs test builds the def from representative input
- **THEN** the documented phase order equals the builder's phase ids, the documented argument names equal the builder's arg keys, and the documented push default equals the builder's bake (absent or false → `TF_MVP_PUSH=0`, true → `1`)

#### Scenario: No stale scope and no new hardcoded temp path

- **WHEN** the three documentation files are scanned
- **THEN** the stale statement that the full nine-phase def must not be touched is gone, and no document contains a new hardcoded `D:/tmp` example; the inherited base-flow log example lives in `agile-focus.json` and is untouched

### Requirement: Prepare lock wait budget covers the owner's worst case

The workspace-prepare lock wait budget SHALL be derived from the worktree-add timeout as three add attempts plus the 7500 ms retry-backoff margin (`3 * worktreeAddTimeoutMs() + 7500`), so a prepare queued behind a maximally slow owner never times out before that owner releases the lock.

#### Scenario: Default budget covers the default worst case

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is unset or empty and a prepare queues behind an owner running its worst-case critical section
- **THEN** the waiter's budget is `3 * 120000 + 7500 = 367500` ms, which is greater than or equal to the owner's worst case of 367500 ms, and the waiter does not throw `timed out waiting for merge lock` before the owner gives up

#### Scenario: Override scales the budget with the add timeout

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is a positive integer other than the default
- **THEN** the wait budget equals three times that value plus 7500 ms

### Requirement: Invalid worktree timeout fails before lock acquisition

An invalid `TF_MVP_WORKTREE_TIMEOUT_MS` SHALL fail before the prepare lock is acquired, because the wait budget is computed from `worktreeAddTimeoutMs` before the lock call and that function throws on a non-positive-integer value.

#### Scenario: Non-positive-integer override creates no lock

- **WHEN** a workspace-prepare phase runs with `TF_MVP_WORKTREE_TIMEOUT_MS` set to a non-integer or non-positive value
- **THEN** the phase fails with an error naming the variable and the prepare lock directory under the base repository's `.git` directory is never created

### Requirement: Shared lock defaults stay unchanged for the other callers

The system MUST NOT change the default wait budget or the lock-wait constants of the shared merge lock (`merge-lock.mjs`), so callers that do not pass `waitMs` — notably `phase-runner.mjs` on `TF_MVP_MERGE_LOCK` — keep their existing wait behavior.

#### Scenario: Merge-lock default untouched

- **WHEN** the repository tree is inspected after this change
- **THEN** `merge-lock.mjs` still defines its default wait as `5 * 60 * 1000` ms and `DEFAULT_LOCK_WAIT_MS` as `600000` ms, unchanged from before this change

### Requirement: br close runs outside the repository merge lock

The system MUST run the br-owner phase without acquiring the repository merge lock: the phase-runner locked-phase set MUST NOT include `br-owner`, br writes MUST rely on br's own storage write-lock for serialization, and the phase's read-only git shape checks MUST remain unchanged.

#### Scenario: br-owner is not a locked phase

- **WHEN** the phase-runner locked-phase set is inspected
- **THEN** `br-owner` is absent while `focus-merge`, `post-merge-gate`, `br-export` and `cleanup` remain locked phases

#### Scenario: br writes serialize on br's own lock

- **WHEN** two br-owner phases run concurrently against one repository
- **THEN** their close writes serialize through br's own storage write-lock, not the repository merge lock

#### Scenario: Read-only checks still gate close

- **WHEN** the handoff is not a valid two-parent merged commit that is an ancestor of master
- **THEN** br-owner refuses to close with the same error as before, without acquiring any lock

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
