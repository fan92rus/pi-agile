# Accepted focus run: `agile-focus-worktree` group 2

## Agreement and scope

OpenSpec change slug: `agile-focus-worktree`. Plan review and work review both returned `PASS` with **0 blockers**. The planner/reviewer agreement pins five `specFiles`:

- `openspec/changes/agile-focus-worktree/design.md`
- `openspec/changes/agile-focus-worktree/proposal.md`
- `openspec/changes/agile-focus-worktree/specs/agile-run-orchestration/spec.md`
- `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md`
- `openspec/changes/agile-focus-worktree/tasks.md`

Owner decisions recorded in `proposal.md`, `design.md` and `tasks.md`: implement only group 2 (tasks 2.1–2.4) for worktree ownership and safety; keep the base `agile-focus` flow six-phase and text-only; no human approval phase; planner/reviewer PASS agreement authorizes the work; merge stays local with opt-in push; the merge agent owns conflicts; master mutation happens only in locked script phases; groups 3–7 are out of scope; files widen only with a concrete call site or gate requirement. Parent/orchestrator handles commit, push, release sync and issue closure.

## Validation and taskflow results

`openspec validate --all --strict --no-interactive --json` passed independently in both reviews: exit `0`, 2 items valid, 2 passed / 0 failed each time. `openspec status --change agile-focus-worktree --json` (plan review) reported `isPlanningComplete: true`, `isComplete: true`, all 4 artifacts done. `openspec instructions apply --change agile-focus-worktree --json` reported exit `0`, `state: ready`, 26 tracked tasks, 0 complete at plan review and tasks 2.1–2.4 mapped to the changed scripts and the new test at work review.

Taskflow save/verify: the inline source flow and the saved user-scope flow were both `ok: true` with `issues: []`; the plan-review inline probe passed `validateTaskflow` with only the known saved-flow advisory. Work review confirmed `deepStrictEqual(saved, source) === true` with no differing key paths.

## Review verdicts

### Plan review — PASS, 0 blockers

The fresh reviewer confirmed no prior plan-blocker file and reviewed the full plan. A1–A4 call sites and gates were verified: the `preflight.mjs:520-568` acquisition/check/base-sha block reused by `workspace-prepare.mjs`; marker-bounded `git rev-parse --git-path info/exclude` handling on the cleanup path; an `onFail` command hook with the same `timeoutMs: 60000` cap as `campaign.ts:318-331`; and the exactly seven nested bindings with no approval phase, no new `D:/tmp` literal and no commit/push/br call in the group-2 path. Independent regression runs were green: four boundary/contract tests 22 pass / 0 fail, and `npm run test:unit` 718 pass / 0 fail (184.3 s), matching the planner baseline. A5 was assessed as a named gate rather than an executed test because the planned new test file did not exist yet.

Minors (informational):

1. `tasks.md` still showed all 26 checkboxes unchecked, including 0.1; work review uses the `specFiles` baseline, not checkbox state.
2. `design.md` and `agile-focus-worktree.ts:47` described `blockerDir` as under the worktree, while `agile-focus.json:12` and `tests/agile-focus-worktree-contract.test.mjs:21` use a per-repo path; the new test should pin the resolved worktree-relative exclusion path explicitly.
3. `tests/agile-focus-worktree-worktree.test.mjs` did not exist at plan-review time, so its counts were worker evidence only.

### Work review — PASS, 0 blockers

The fresh reviewer confirmed agreement from `ctx_read('plan-agreement')` (PASS, empty blockers, the same slug and five spec files) and that `work.json` was absent before review. Spec-baseline diff/status listed only allowed files from the change directory. Reviewer-run gates: `npm run test:unit` exit `0`, 722 pass / 0 fail; the new worktree test exit `0`, 4 pass / 0 fail; the four boundary/contract tests exit `0`, 22 pass / 0 fail. `git diff --check` exited `0`; no new `D:/tmp` literal in changed flow files and no commit/push/br command in the flow def. A1–A5 were verified against the implementation, including marker-bounded exclusions resolved before pointer removal, `KEEP_WORKTREE` retention and unlink-before-`releaseWorkspace` success cleanup.

Minors (informational):

1. `prepare` writes the mandated `/.taskflow-mvp/` pattern into common `info/exclude`, hiding a same-named directory in a sibling linked worktree while a leaf is active; the approved plan mandates `git rev-parse --git-path info/exclude`, and tests pin sibling status and marker preservation.
2. `removePrepareExclusions` (`preflight.mjs:552-566`) matches any `runId` for a given `taskId`, so two retained runs of one task share block removal; tests cover distinct `taskId`s.
3. `focus-merge.mjs` and `post-merge-gate.mjs` remain absent, as expected for out-of-scope group 3.

## Implemented diff

Eight tracked files changed plus two new files; `git diff --numstat` (tracked files) totals 213 insertions and 63 deletions.

Product code:

- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` (+143/−40): new `prepareWorkspace`, `writePrepareExclusions`, `removePrepareExclusions`, `blockerExclusionPattern` and marker helpers; invokes `git rev-parse --git-path info/exclude`, stamps `.taskflow-mvp/base-sha.txt`, links dependencies, checks the base dependency tree, and delegates the legacy acquisition block from `main()`.
- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` (new, 38 lines): phase adapter for `phase-runner.mjs` that calls `prepareWorkspace` with the `TF_MVP_*` env contract and releases a worktree created by a failed prepare.
- `docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs` (+29/−12): imports `removePrepareExclusions`, removes marker blocks on both success and `TF_MVP_KEEP_WORKTREE=1` paths; retention writes `<repo>/.pi/taskflows/results/<taskId>.retained-worktree.json` and skips `releaseWorkspace`; success keeps unlink-before-release and `assertDependencyTreeIntact`.
- `extensions/pi-agile/campaign.ts` (+3): adds `TF_MVP_KEEP_WORKTREE=1` to the fatal-path `onFail` cleanup hook.
- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (+18/−1): corrects the stale `issue` description to bookkeeping-only and adds a 60 s `hooks.onFail` cleanup command with `TF_MVP_KEEP_WORKTREE=1`.
- `tests/agile-focus-worktree-worktree.test.mjs` (new, 262 lines): four tests covering fresh/idempotent prepare and base-SHA stamp, marker-bounded exclusion cleanup and sibling clean status, retained worktree/pointer on blocked focus, and hook/flow wiring with commit/push/br absence.

Spec and plan artifacts:

- `openspec/changes/agile-focus-worktree/design.md` (+2): records the group-2 owner decision verbatim.
- `openspec/changes/agile-focus-worktree/proposal.md` (+4): adds the owner-decision section.
- `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md` (+7/−5): pins base SHA, resolved `info/exclude` path, marker-bounded exclusions, sibling-clean proof, retention pointer ownership and `TF_MVP_KEEP_WORKTREE=1`.
- `openspec/changes/agile-focus-worktree/tasks.md` (+7/−5): scopes this round to 2.1–2.4 and names call sites and gates.

## Exact verification commands and results

```text
openspec validate --all --strict --no-interactive --json
  plan review: exit 0, 2 items valid, 2 passed / 0 failed
  work review: exit 0, 2 items valid, 2 passed / 0 failed

openspec instructions apply --change agile-focus-worktree --json
  plan review: exit 0, state ready, total 26, complete 0
  work review: exit 0, state ready, 26 tracked tasks

node --test tests/preflight-deps.test.mjs tests/cleanup-deps.test.mjs \
  tests/workspace-boundary.test.mjs tests/agile-focus-worktree-contract.test.mjs
  plan review: exit 0, 22 pass / 0 fail
  work review: exit 0, 22 pass / 0 fail

npm run test:unit
  plan review: exit 0, 718 pass / 0 fail (184.3 s)
  work review: exit 0, 722 pass / 0 fail

node --test tests/agile-focus-worktree-worktree.test.mjs
  work review: exit 0, 4 pass / 0 fail

git diff --check
  work review: exit 0
```

Taskflow fallback (`verifyTaskflow`): source and saved flow `ok: true`, `issues: []`; `deepStrictEqual(saved, source) === true`.

## Owner steps not performed by the flow

**No commit, push, `br close` or human approval was performed by the flow.** The parent/orchestrator handles those steps. All changes above are uncommitted at `HEAD` `40042e8` (`chore(br): file worktree group 2 task`). The parent must commit the change narrowly, push, run release sync, and close the corresponding issue with a verdict comment after verifying the gates.
