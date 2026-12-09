# Accepted focus run summary: `agile-focus-worktree` (leaf `pi-agile-worktree-impl-k2eg.4-rerun`)

This round implemented group 10 (tasks 10.1–10.5, issue ids 34–38): run-scoped
prepare-exclusion removal plus removal of the hardcoded `TF_MVP_RUN_ID=unknown-run`
bindings from both worktree-focus flow hooks. Branch
`tf-focus/pi-agile-worktree-impl-k2eg.4-rerun`; nothing committed yet.

## Agreement (planner ⇄ reviewer)

- OpenSpec slug: `agile-focus-worktree`.
- Plan-agreement verdict: `pass`, blockers: none.
- Both parties agreed on the same slug and spec files (8 paths): `.openspec.yaml`,
  `FOCUS-RUN-SUMMARY-k2eg.6.md`, `FOCUS-RUN-SUMMARY.md`, `design.md`, `proposal.md`,
  `specs/agile-run-orchestration/spec.md`, `specs/isolated-focus-runs/spec.md`, `tasks.md`.

## Strict validation (both reviews, identical result)

```bash
openspec validate --all --strict --no-interactive --json
```

Each of the worker, the plan reviewer, and the work reviewer ran this independently:
exit 0, 2/2 changes valid, 0 issues — matching the handoff claim. Additionally
`openspec status --change agile-focus-worktree --json` returned exit 0 with
`isPlanningComplete=true` and all four artifacts `done`.

## Taskflow save/verify results

This round launches no flow, and save/verify were not issued — the worker's
deviation claim was verified true by the work reviewer:

- Source flow `docs/plans/taskflow-pilot/agile-focus.json` is untouched (absent
  from the diff), so no saved/source mismatch is possible.
- `verifyTaskflow` fallback (via bash) on `baseFlow`, `ninePhase`, `focusOnly` —
  all `{ok:true, issues:[]}`.
- User-scope scan of `C:/Users/user/.pi/taskflows` found NO saved `agile-focus`
  copy (only `INSTALL.json`, `campaign`, `mvp`).
- Saved user-scope flows `tf-leaf-mvp` / `mvp-loop` carry only `[effects]`
  advisory warnings with `ok:true` — unrelated to this change, pinned as
  tolerated residue by the contract test.

## Verdicts

### Plan review — PASS, blockers: none

Minors:

1. `phase-runner.mjs:22` comment lists "the failure hook's unknown-run" as an
   explicit-wins source; after task 10.3 removes that binding the phrase is stale.
   Behavior unaffected — `campaign.ts:328` still binds `TF_MVP_RUN_ID=${tailRunId}`
   explicitly. `phase-runner.mjs` is intentionally out of scope per the owner
   decision.
2. No test is explicitly named to assert the `legacyBlocks:true` evidence log
   (spec scenario "Legacy removal is an explicit named option"). Default
   exact-match is pinned by the task 10.4 regression; the no-run-id fallback path
   is exercised by `tests/cleanup-deps.test.mjs:47`. Coverage exists but is
   indirect; the worker added a direct assertion.
3. The saved qwen4 flow was not located under `~/.pi/taskflows`. Informational —
   this round launches no flow; task 10.5 gates are tests + `openspec validate` only.

### Work review — PASS, blockers: none

Minors:

1. `phase-runner.mjs:23` comment still references the removed "failure hook's
   unknown-run" binding. Comment-only drift in an unchanged out-of-scope file
   (group 3); derivation logic itself correct.
2. Worker report says 6 changed files but the diff shows 10; the 4 extra are
   planner-owned OpenSpec edits (`design.md`, `proposal.md`,
   `specs/isolated-focus-runs/spec.md`, `tasks.md`), all listed in the agreement
   specFiles — informational. 0/5 group-10 checkboxes ticked.
3. `removePrepareExclusions` end-marker string does not escape taskId/runId while
   the begin regex escapes both keys — pre-existing pattern, neutralized by
   `assertPrepareKey` and the `cleanup.mjs` key-charset validation.

## Implemented diff

10 files, 181 insertions, 26 deletions (6 worker-owned + 4 planner-owned OpenSpec
artifacts, all 4 in the agreement specFiles):

- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` — both onFail hooks dropped
  `TF_MVP_RUN_ID=unknown-run`; comments now document the phase-runner derivation
  from `TASKFLOW_DETACHED_CONTROL_RUN_ID` (explicit binding wins) and the
  documented non-detached fallback.
- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` — `removePrepareExclusions`
  default is now the literal escaped exact taskId/runId pair (one retained run's
  cleanup never deletes another run's block); named `legacyBlocks` option
  (default `false`) widens to every block of the same task and logs each removed
  block as evidence; unclosed-block error and EOL-preserving rewrite preserved.
- `docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs` — passes
  `legacyBlocks: !runIdBound` (true only when `TF_MVP_RUN_ID` is unset); order
  preserved: exclusions removed → keep-mode pointer → success release.
- `tests/agile-focus-worktree-worktree.test.mjs` — regression "two retained runs
  of one task clean independently" (:209, via the real phase-runner entry;
  non-vacuous — old task-wide removal would fail the run-5b-survives assertion);
  `legacyBlocks` evidence test (:245); sibling/operator preservation test
  (:118–149).
- `tests/agile-focus-worktree-contract.test.mjs`, `tests/agile-focus-worktree-apply.test.mjs` —
  updated to the new bindings/exports.
- `openspec/changes/agile-focus-worktree/{design.md, proposal.md, tasks.md,
  specs/isolated-focus-runs/spec.md}` — planner-owned artifact updates
  (new requirement "Prepare exclusions are removed run-scoped" + 3 scenarios).

Out of scope and untouched: `phase-runner.mjs`, `campaign.ts`, `merge-lock.mjs`,
source flow `agile-focus.json`. No peer-worktree `.4` or ReLampa paths in the diff;
`.beads` untouched.

## Verification commands and pass/fail numbers

| Check | Command | Result |
|---|---|---|
| Targeted gate (worker + work reviewer) | `node --test tests/agile-focus-worktree-worktree.test.mjs tests/agile-focus-worktree-contract.test.mjs tests/agile-focus-worktree-apply.test.mjs` | 30 pass, 0 fail, exit 0 |
| Full unit gate (worker + work reviewer) | `npm run test:unit` | 752 pass, 0 fail, exit 0 |
| Spec validation (×3 independent runs) | `openspec validate --all --strict --no-interactive --json` | exit 0, 2/2 valid, 0 issues |
| Planning status | `openspec status --change agile-focus-worktree --json` | exit 0, all artifacts `done`, `isPlanningComplete=true` |
| Apply readiness | `openspec instructions apply --change agile-focus-worktree --json` | exit 0; total 38 tasks, complete 2 (ids 30/31 = tasks 9.1/9.2 from prior round); group-10 ids 34–38 each mapped to diff/test evidence |
| Taskflow verify fallback | `verifyTaskflow` on baseFlow / ninePhase / focusOnly | `{ok:true, issues:[]}` ×3 |

## Remaining owner steps

This flow performed **no commit, no push, no `br close`, and no human approval** —
`git log main..HEAD` is empty, `.beads` is untouched. The parent/orchestrator
handles those steps.

Remaining:

1. Commit the 10 changed files point-wise (`git add <paths>`, not `-A`). Note: an
   untracked stray `nul` file exists in the worktree root (a `> nul` redirect
   artifact) — do not commit it; the work reviewer's "no untracked files" claim
   predates or misses it.
2. Push per the campaign contract.
3. Run release sync (`.\release.ps1 -Sync`) and the release checks.
4. `br close` the corresponding issue with a verdict summary once commit and
   gates are recorded.