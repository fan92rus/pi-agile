# Spec Delta

## ADDED Requirements

### Requirement: Epic-mode post-merge gate serializes on the epic merge lock

An epic campaign's post-merge gate MUST hold the same merge lock as the epic leaf merges that
write the epic worktree — the per-epic merge lock — across the epic-worktree gate read, from
handoff resolution through the gate-command spawn, so that no sibling leaf merge can write the
epic worktree while the gate reads it.

#### Scenario: Gate read serialized against a sibling epic merge

- **WHEN** an epic campaign leaf's post-merge gate reads the epic worktree while a sibling leaf
  merge targets the same epic worktree
- **THEN** the gate holds the per-epic merge lock for the duration of the read and the sibling
  merge waits on that lock instead of writing concurrently

#### Scenario: Epic-mode gate acquires the epic lock

- **WHEN** an epic-mode worktree def is built and its post-merge-gate phase runs
- **THEN** the gate phase acquires the same per-epic merge lock that the epic focus-merge phase
  binds, so the epic-worktree read and the epic leaf merges serialize on one lock

### Requirement: A gate run that fails to acquire the merge lock is refused loudly

A post-merge gate run that cannot acquire its merge lock within the wait budget MUST fail the
phase: non-zero exit, an error naming the lock directory, and no gate artifact with a green
status. The `status: "skipped"` artifact belongs only to the main-not-moved skip path; a lock
acquisition failure MUST NOT produce any success artifact.

#### Scenario: Merge lock held past the wait budget

- **WHEN** the merge lock is held by another process for longer than the gate phase's wait
  budget and the post-merge gate runs
- **THEN** the gate phase exits non-zero with an error naming the lock directory and no
  `post-merge-gate.json` with status "ok" is written

### Requirement: Campaign merge-lock wait budget covers the worst gate hold

The effective merge-lock wait budget for campaign-launched phases that acquire a merge lock, and
for the post-merge gate's own gate-lock acquisition, SHALL cover the worst observed gate hold: at
least 1,200,000 ms (20 minutes). The raise is per call; the shared merge-lock defaults in
`merge-lock.mjs` (`WAIT_MS`, `DEFAULT_LOCK_WAIT_MS`) MUST remain unchanged.

#### Scenario: Campaign lock phases carry the raised budget

- **WHEN** an epic campaign launches its phases that acquire a merge lock
- **THEN** each launched phase's merge-lock wait budget is at least 1,200,000 ms (20 minutes)

#### Scenario: A simulated long gate hold does not time out a waiter

- **WHEN** a lock holder holds a lock for a simulated long gate hold no longer than the
  configured budget and a sibling phase waits for that lock
- **THEN** the waiter acquires the lock without throwing `timed out waiting for merge lock`

#### Scenario: Shared lock defaults stay unchanged

- **WHEN** `merge-lock.mjs` is inspected after this change
- **THEN** `WAIT_MS` remains `5 * 60 * 1000` ms and `DEFAULT_LOCK_WAIT_MS` remains `600000` ms