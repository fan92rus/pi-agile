# Spec Delta — prepare-self-heal

## Purpose

The residual git-state self-heal contract that `epic-prepare` and `workspace-prepare` MUST apply to their own target repository before creating a worktree: detect and clear locked/prunable worktree registrations and stale interrupted-pack temporaries, retry spawn-timeout failures a bounded number of times with cleanup between attempts, and make a restart after such a failure succeed without manual cleanup — all under a strict single-repo, no-process-kill, no-work-destruction scope guard.

## ADDED Requirements

### Requirement: Residual state is healed before worktree add

Both prepare entry points (`epic-prepare.mjs` and `workspace-prepare.mjs` via the shared `acquireWorkspace` boundary) MUST heal the target repo's own residual state before `git worktree add`: locked worktree registrations at the target path, prunable registrations, and `tmp_pack_*` pack temporaries older than a conservative staleness threshold. In `epic-prepare.mjs` the heal MUST run before the branch/ownership decision tree and MUST NOT delete the epic branch ref.

#### Scenario: epic-prepare self-heals a locked worktree and pack garbage

- **WHEN** a fixture repo holds a worktree locked with reason `initializing` at the epic worktree path and a backdated `tmp_pack_*` file in `.git/objects/pack`, and `epic-prepare.mjs` is run for that branch and path
- **THEN** the run exits 0 with an `EPIC PREPARE` success line (OK or REATTACH), the lock and the `tmp_pack_*` file are gone, and no manual cleanup was performed

#### Scenario: workspace-prepare self-heals the same residuals

- **WHEN** a fixture repo holds a worktree locked with reason `initializing` at the leaf worktree path and a backdated `tmp_pack_*` file, and the `workspace-prepare` phase is run for that branch and path
- **THEN** the phase exits 0 with `WORKSPACE PREPARE OK`, the lock and the `tmp_pack_*` file are gone, and no manual cleanup was performed

#### Scenario: scope guard leaves foreign-path locks and fresh temporaries alone

- **WHEN** a fixture repo holds a locked worktree at ANOTHER path whose directory still exists (a possible live run or operator lock) and a `tmp_pack_*` file whose mtime is not older than the staleness threshold
- **THEN** the heal leaves both untouched, and the prepare run still completes for its own target path

#### Scenario: a healthy unlocked worktree is never removed by the heal

- **WHEN** the target path holds an unlocked worktree with a resolvable HEAD on the target branch
- **THEN** the run takes the existing reuse/RESUME path for it and the heal removes nothing

### Requirement: epic-prepare's heal never deletes the epic branch

The heal applied by `epic-prepare.mjs` before its decision tree MUST NOT delete the epic branch ref: REATTACH re-adds the worktree on the surviving branch, preserving the "re-attaches at the existing tip; never resets" guarantee (pinned by tests/epic-prepare.test.mjs). Dropping a target branch that is checked out nowhere stays a leaf-boundary acquisition step (`acquireWorkspace`), where the `worktree add -b` retry schedule requires it; it is not part of epic-prepare's heal.

#### Scenario: REATTACH keeps the surviving branch tip

- **WHEN** an epic branch carrying commits exists with no worktree registration, or with a locked registration at the target path
- **THEN** the run completes with `EPIC PREPARE REATTACH`, the branch ref still resolves to the pre-run tip, and no branch deletion was issued against the epic branch

### Requirement: Spawn-timeout retry is bounded with cleanup between attempts

A `git worktree add` failing with a spawn timeout (ETIMEDOUT) MUST be retried at most `WORKTREE_ADD_ATTEMPTS` (3) times with the unchanged 500/2000/5000 ms backoff, and the residual heal MUST run between attempts. A failing cleanup step is logged and MUST NOT mask the add failure; after the final attempt the phase MUST fail with the existing named diagnostics. `epic-prepare.mjs`'s FRESH and REATTACH add paths MUST adopt the same bounded schedule. No path MAY loop unboundedly.

#### Scenario: three attempts are the hard cap

- **WHEN** an injected git returns an ETIMEDOUT result for every `worktree add`
- **THEN** exactly 3 add attempts run, the backoff schedule stays [500, 2000, 5000], the thrown error names the command, the timeout value and the stderr, and no further attempt follows

#### Scenario: cleanup runs between attempts

- **WHEN** an injected git spies on calls and returns a failing result for `worktree add`
- **THEN** the residual heal's git calls (worktree list/unlock/remove/prune and the pack-directory scan) are observed between consecutive add attempts, and the backoff sleeps stay exactly [500, 2000, 5000]

### Requirement: Restart after a prepare failure is idempotent without manual cleanup

After a prepare failure leaves residuals (locked or partial worktree at the target path, stale `tmp_pack_*` garbage, an orphaned target branch), re-running the same prepare command MUST resolve the residuals itself and reach its success line — a campaign restart needs no operator cleanup.

#### Scenario: second run on residuals succeeds

- **WHEN** a fixture repo is left with the residuals of a failed prepare (locked `initializing` worktree at the target path, backdated `tmp_pack_*`, branch ref present) and the same prepare command is run twice in a row
- **THEN** both runs exit 0, the residuals are gone after the first completing run, and a third run still succeeds (re-running the heal is idempotent)

### Requirement: The heal never kills processes and never touches another repository

Self-heal scope is the target repository's own residual worktree registrations, locks, branch refs and pack garbage. The heal MUST NOT kill or signal any git process, MUST NOT mutate any repository other than the target repo, and MUST NOT remove a worktree directory holding resolvable work: an unlocked or healthy worktree is never removed; a registration locked mid-add holds no mergeable work.

#### Scenario: no process management is performed

- **WHEN** the heal runs on residuals that include orphaned git processes (fixture-level: any residual set)
- **THEN** the heal performs no kill/signal/taskkill operation; the run's only mutations are git worktree/branch/prune calls and removal of stale `tmp_pack_*` files inside the target repo

#### Scenario: another repository's worktrees are untouched

- **WHEN** two fixture repos exist and only one is the prepare target
- **THEN** after the prepare run, the other repo's worktree registrations, locks and object store are byte-identical to before the run