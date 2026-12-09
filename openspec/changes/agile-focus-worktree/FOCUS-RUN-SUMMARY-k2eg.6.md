# Accepted focus run summary: `agile-focus-worktree` (leaf `pi-agile-worktree-impl-k2eg.6`)

This run implemented serialized workspace-prepare (worktree-add mutex + timeout
override) under slug `agile-focus-worktree`, commit `b8e631f`
(`fix(worktree): serialize focus prepares and raise add timeout`). It is distinct
from the earlier builder run summarized in `FOCUS-RUN-SUMMARY.md`.

## Agreement (planner ⇄ reviewer)

- OpenSpec slug: `agile-focus-worktree`.
- Plan-agreement verdict: `pass`, blockers: none. Both parties agreed on the same
  slug and spec files: `.openspec.yaml`, `FOCUS-RUN-SUMMARY.md`, `design.md`,
  `proposal.md`, `specs/agile-run-orchestration/spec.md`,
  `specs/isolated-focus-runs/spec.md`, `tasks.md`.
- The agreement was reached before implementation; `work.json` was absent and
  `work-blockers` was null before the work review (plan review started as a full
  review — `ctx_read('plan-blockers')` → null, `plan.json` → ENOENT — not a
  fix-review).

## Strict validation (both reviews, identical result)

```bash
openspec validate --all --strict --no-interactive --json
```

Both the plan reviewer and the work reviewer ran this independently: exit 0,
2/2 changes valid, 0 issues. Additionally
`openspec status --change agile-focus-worktree --json` returned exit 0 with
`isPlanningComplete=true` and all four artifacts `done`.

## Taskflow save/verify results

- Saved user-scope flow `~/.pi/agent/taskflows/agile-focus.json` vs source
  `docs/plans/taskflow-pilot/agile-focus.json`: deep-equal including key order;
  the byte diff is formatting only (264 vs 109 lines); no differing key paths.
- `verifyTaskflow` fallback on both copies → `{"ok":true,"issues":[]}` (twice).

## Verdicts

### Plan review — PASS, blockers: none

Minors:

1. `merge-lock.mjs` `WAIT_MS=300000` (pre-existing, untouched by `b8e631f`) is
   shorter than the worst-case serialized prepare (3 add attempts × 120000 ms +
   7500 ms backoff + other 30 s git calls > 300 s). In that pathological case a
   waiting prepare exits with `timed out waiting for merge lock` instead of
   overlapping. Real adds run ~20–23 s, and no acceptance item requires the
   waiter to survive arbitrarily long prepares.
2. Planner reported the gate at ~175 s; the reviewer's independent run took
   72.8 s — timing variance only, identical result (14 pass, 0 fail, exit 0).
3. The lock path assumes `TF_MVP_REPO/.git` is a directory (base repo). A linked
   worktree passed as `TF_MVP_REPO` would fail loudly with `ENOTDIR` rather than
   silently overlap; not reachable in the current flow.

### Work review — PASS, blockers: none

Minors:

1. `tests/preflight-worktree.test.mjs:175` section comment still says the
   worktree-add timeout default is "30 s"; the actual default is 120 s (tests
   pin it correctly). Pre-existing comment, not touched by `b8e631f`;
   comment-only, no behavior impact.
2. The reviewer's first direct probe mislabeled a correctly-blocked prepare as
   "finished while holder held" because its race window (~14 s) extended past
   the 12 s hold; an instrumented re-probe confirmed the child blocked for the
   full hold and exited 0 only after release. Measurement artifact, not a
   product issue.

## Implemented diff

Commit `b8e631f` — 4 files, 177 insertions, 42 deletions:

- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` — timeout override read
  once at line 407, sole consumer `addWorktreeWithRetry` at line 451.
- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` — serialized
  prepare (pid-suffixed lock directory, released on success and on fatal exit).
- `tests/workspace-prepare-lock.test.mjs` — new gate test: four concurrent
  prepares never overlap; lock released on success and on fatal failure.
- `tests/preflight-worktree.test.mjs` — pins `WORKTREE_ADD_TIMEOUT_DEFAULT_MS=120000`,
  `GIT_CALL_TIMEOUT_MS=30000`, and `TF_MVP_WORKTREE_TIMEOUT_MS` override parsing.

Base flow untouched: `git diff b8e631f^ b8e631f -- docs/plans/taskflow-pilot/agile-focus-worktree.ts
tests/agile-focus-worktree-contract.test.mjs` → 0 bytes. The hardcoded `30_000`
at `preflight.mjs:624` is the main() CLI ordinary-git path — correct per the
owner decision. ReLampa worktrees untouched (absent from `git status` and
`git worktree list`).

## Verification commands and pass/fail numbers

| Check | Command | Result |
|---|---|---|
| Gate (both reviews) | `node --test tests/workspace-prepare-lock.test.mjs tests/preflight-worktree.test.mjs` | 14 pass, 0 fail, exit 0 (work review: 37.3 s; plan review: 72.8 s) |
| Contract | `node --test tests/agile-focus-worktree-contract.test.mjs` | 13 pass, 0 fail, exit 0 |
| Regression | merge-lock tests | 15 pass, 0 fail, exit 0 |
| Taskflow verify | `verifyTaskflow` on saved + source flow | `{ok:true,issues:[]}` ×2 |
| Spec validation | `openspec validate --all --strict --no-interactive --json` | exit 0, 2/2 valid, 0 issues (×2 independent runs) |
| Apply readiness | `openspec instructions apply --change agile-focus-worktree --json` | `state=ready`, 33 tasks; 9.1/9.2 done with evidence; 9.3 = this review; 9.4 = parent commit/push/close |

Falsification (throwaway copies, both deleted after the runs): Mutation A
(pid-suffixed lock) → gate test red, exit 1 — mutex is load-bearing. Mutation B
(`process.on('exit', release)` removed) → fatal-release test red, exit 1 —
exit-path release pinned. Direct probe: live 12 s lock holder blocked a
concurrent prepare for the entire hold (owner pid polled every second); the
prepare exited 0 only after release and the lock directory was gone.
Timeout probe: unset/empty → 120000; `180000` → 180000; `0`/`abc`/`-5`/`1.5`
rejected naming `TF_MVP_WORKTREE_TIMEOUT_MS`.

Acceptance coverage: (1) non-overlap, (2) lock release on success/fatal,
(3) timeout defaults + override parsing, (4) base flow unchanged (0-byte diff +
13 contract tests), (5) green gate — all pinned by named tests.

## Remaining owner steps

The focus flow itself performed **no commit, no push, no `br close`, and no
human approval** — the parent/orchestrator handles those (task 9.4,
plan-deferred, not a blocker). Current state: product code is already in commit
`b8e631f` on branch `tf-focus/pi-agile-worktree-impl-k2eg.6`; the four OpenSpec
artifacts (`design.md`, `proposal.md`, `specs/isolated-focus-runs/spec.md`,
`tasks.md`) are modified but uncommitted.

Remaining:

1. Commit the four OpenSpec artifacts (point-wise `git add`).
2. Merge/push per the campaign contract.
3. Run release sync (`.\release.ps1 -Sync`) and the release checks.
4. `br close` the corresponding issue with a verdict summary once commit and
   gates are recorded.