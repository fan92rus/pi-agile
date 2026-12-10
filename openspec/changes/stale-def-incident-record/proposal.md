# Proposal

## Why

The 2026-12-10 stale-def incident chain (br issue `pi-agile-2nqh`) burned multiple taskflow runs and required manual recovery: a saved user-scope def carried baked values from a prior dogfood run, the sanctioned verify+save gate was blocked by an advisory, a backup file inside the store dir poisoned a later run, a stale `.git/info/exclude` marker and a dead project-scope store had to be cleaned by hand, and a same-day second incident (stale `.git/index.lock`) made `git stash push` fail silently. All facts are already verified; nothing records them. Without a durable incident record, the next operator will re-derive the whole chain.

## What Changes

- Add one documentation file: `docs/plans/taskflow-pilot/stale-def-incident-20261210.md`, citing as verified facts:
  1. the incident — saved user-scope def `~/.pi/agent/taskflows/agile-focus-worktree.json` contained baked values from a prior dogfood run (branch `tf-focus/pi-agile-6rkv`, phase cwd `D:/Documents/Repositories/.tf-worktrees/dogfood-k2eg.10`); a launch for a different issue failed at `worktree-prepare` with `belongs to different repository or branch expected tf-focus/pi-agile-6rkv`;
  2. the sanctioned save/verify gate blocked the rebuilt def solely on an advisory (strict-interpolation: phase `focus` uses saved flow `agile-focus` which cannot be resolved statically) while runtime admission ran the same structure — the documented verify+save recipe was therefore impossible; upstream fork issue `taskflow-r0p` tracks the gate fix;
  3. recovery: builder rebuild (`buildAgileFocusWorktreeDef` from input JSON via `docs/plans/taskflow-pilot/agile-focus-worktree.ts`), then DIRECT store write (temp + atomic rename); the backup `.bak-hspo.json` next to the def in the store dir was resolved by the loader as a second def and poisoned run `mxh8jtwu-211808` (wrong baked branch, nested resource-authority root-binding fail); backups now live outside the store dir at `D:/tmp/taskflow-store-baks/`; fork issue `taskflow-m54` tracks loader robustness;
  4. the stale `.git/info/exclude` marker `runId=unknown-run` from a manual prepare had to be removed by hand;
  5. the dead project-scope store (494 test-debris def files in `pi-agile/.pi/taskflows/*.json`, 21 MB) was archived to `D:/tmp/pi-agile-taskflows-archive-20261210/` (owner-approved, 7-day retention), leaving only 2 live user flows;
  6. second incident same day: stale `.git/index.lock` from a killed merge child made `git stash push` fail silently (exit 1, EMPTY stderr) and focus-merge aborted with `WIP cannot be stashed: <empty>` (run `mxh8xk6a-0308f1`); lock removal + stash live-check fixed it;
  7. full recovery chain verified by three healthy runs `mxh66cix-31576e` (stage-visibility-demo), `mxh7l7m0-746dc6` (hspo), `mxh9qi0k-1a09aa` (phnm), each merged to main (`18e3169`, `ac4aedc`, `28fbaed`).
- Add a Lessons section with L1–L5 (no `*.json` backups inside `~/.pi/agent/taskflows/`; rebuild the per-issue def from the builder before EVERY launch; verify+save stays blocked-on-`taskflow-r0p`, interim = direct store write; check stale lock/index.lock from killed children before diagnosing silent git failures; periodic debris sweeps of the project-scope taskflows dir).
- No product code, no flow changes, no test changes, no store edits, no git-metadata edits.

## Owner decisions (verbatim, from the task assignment)

> change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from ``.

Context note: this change is documentation-only. The flow-structure decisions (change `agile-focus` itself, no separate flow, no human approval phase, preserve the six phases) describe the broader `agile-focus` program that this incident record documents; they impose no modification on any flow file from this change. The binding constraints for this change are: no commit, no push, no close; the only content path is `docs/plans/taskflow-pilot/stale-def-incident-20261210.md`; "Do not touch any other file". The plan seed supplied with the task is empty, so all task-specific path and preservation decisions come only from the task text itself.

## Capabilities

### New Capabilities

- `taskflow-pilot-incident-records`: the taskflow-pilot documentation directory keeps verified incident records — one dated record per incident, with a fixed structure (incident chain of verified facts, recovery procedure, verification runs, numbered lessons) so future operators can diagnose the same failure classes without re-deriving them. This change adds the first record: the 2026-12-10 stale-def incident (`pi-agile-2nqh`).

### Modified Capabilities

- None. `openspec list --specs` reports no specs; the `worktree-launch-recipe` capability exists only as a delta of the in-progress change `agile-focus-worktree-docs` (a different document, `agile-focus-worktree.md`). This change adds a separate capability instead of a near-duplicate.

## Impact

- New file: `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` (the only content file; every other path in this change is an OpenSpec artifact under `openspec/changes/stale-def-incident-record/`).
- No code, tests, taskflow store files (`~/.pi/agent/taskflows/`, `pi-agile/.pi/taskflows/`), or git metadata are touched.
- Upstream fork issues `taskflow-r0p` (gate advisory fix) and `taskflow-m54` (loader robustness) are referenced as trackers; neither is modified here.
- Regression gate `node --test tests/agile-focus-worktree-contract.test.mjs` must stay green: it pins the builder contract (`buildAgileFocusWorktreeDef`) that the incident recovery relied on; this change modifies none of the files it imports, so it is a no-change regression check.