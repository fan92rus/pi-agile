# Accepted focus run summary: `agile-focus-worktree` (leaf `pi-agile-worktree-impl-k2eg.7`)

This run implemented focus-success worktree retention under slug
`agile-focus-worktree`: a code-changing focus-only success run now keeps its
worktree with the uncommitted diff intact until the parent integrates. It is
distinct from the earlier runs summarized in `FOCUS-RUN-SUMMARY.md` (k2eg.5-era
builder run) and `FOCUS-RUN-SUMMARY-k2eg.6.md` (serialized prepares).

## Agreement (planner ⇄ reviewer)

- OpenSpec slug: `agile-focus-worktree`.
- Plan review verdict: `pass`, blockers: none. Work review verdict: `pass`,
  blockers: none. Both reviews passed with zero blockers.
- Both agreed on the same slug and the same 9 spec files:
  `.openspec.yaml`, `FOCUS-RUN-SUMMARY-k2eg.4.md`, `FOCUS-RUN-SUMMARY-k2eg.6.md`,
  `FOCUS-RUN-SUMMARY.md`, `design.md`, `proposal.md`,
  `specs/agile-run-orchestration/spec.md`, `specs/isolated-focus-runs/spec.md`,
  `tasks.md`.
- Fresh review confirmed: `ctx_read('plan-blockers')` → null and the pre-existing
  `plan.json` → ENOENT (not a fix-review); `work-blockers`/`work.json` were absent
  before the work review.

## Strict validation (both reviews, identical result)

```bash
openspec validate --all --strict --no-interactive --json
```

Both the plan review and the work review ran it independently from the worktree
cwd: exit 0, 2/2 changes valid, 0 issues.

Additional planner-side checks: `openspec status --change agile-focus-worktree
--json` → exit 0, `isPlanningComplete=true`, all four artifacts `done`.

## Taskflow save/verify

- Saved user-scope `C:/Users/user/.pi/agent/taskflows/agile-focus.json` vs source
  `docs/plans/taskflow-pilot/agile-focus.json`: raw bytes differ (hand-formatted
  CRLF, 17195 bytes vs tool-written pretty-printed LF, 18517 bytes), but parsed
  JSON is identical (semantic-equal true; budget `{maxUSD:5, maxTokens:2000000}`
  on both). Formatting-only difference; no differing key paths.
- `verifyTaskflow` returned `ok=true`, `issues=[]` on both copies.

## Review verdicts

### Plan review — PASS, 0 blockers

Minors (all non-blocking):

1. Plan cites the `cleanup.mjs` keep branch as `:78-87`; the
   `TF_MVP_KEEP_WORKTREE` check is at line 76 (body ~76–87). Off-by-two citation,
   no impact on the fix.
2. Regression-assertion detail: after keep cleanup removes the prepare exclusion
   block, `.taskflow-mvp/` and blocker mirrors become untracked `??` entries in
   the retained worktree, so `git status --porcelain` must be asserted with
   includes/match (`' M README.md'`), not full-array equality. Already covered
   by the plan's Risks section.
3. New env tokens checked against `BANNED_FOCUS_TOKENS`: neither
   `TF_MVP_KEEP_WORKTREE=1` nor `focus-success-pending-integration` contains a
   banned substring, so the banned-token pin stays green.

### Work review — PASS, 0 blockers

Minors (all non-blocking):

1. Saved vs source taskflow JSON differ in raw bytes only (formatting, see above);
   parsed JSON identical, `verifyTaskflow` ok on both.
2. `tests/agile-focus-worktree-worktree.test.mjs` line 4 header still describes A3
   as 'unlink-before-release on success'; accurate for the unchanged non-keep A3
   test at line 120. No stale identifiers in changed hunks.
3. `openspec instructions apply` reports progress 2/43 complete; Group 11
   checkboxes intentionally unticked; task 11.5 (id 43) is parent-owned after
   reviewer PASS — owner-run, not a blocker.

## Implemented diff

Seven modified files, 134 insertions, 0 deletions (`git diff --stat` on this
worktree; no untracked files):

- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (+7) — in
  `buildWorktreeFocusDef`'s cleanup phase only: adds
  `TF_MVP_KEEP_WORKTREE=1` and `TF_MVP_KEEP_REASON=focus-success-pending-integration`
  env bindings (plus a comment). No run-id binding — detached runs take
  `TF_MVP_RUN_ID` from the phase-runner derivation
  (`TASKFLOW_DETACHED_CONTROL_RUN_ID`, explicit-wins, `phase-runner.mjs:24-25`).
- `tests/agile-focus-worktree-contract.test.mjs` (+9) — extends the cleanup
  `deepEqual` pin to the 6-entry env array (11.2), and adds a negative pin that
  the nine-phase def's cleanup binds neither retention variable.
- `tests/agile-focus-worktree-worktree.test.mjs` (+54) — new Group 11 test: real-git
  fixture with an uncommitted change, real phase-runner cleanup with
  `TASKFLOW_DETACHED_CONTROL_RUN_ID=run-7`; asserts retention log, worktree and
  branch exist, readable diff, untouched master, exact pointer `deepEqual`
  (`{worktree, branch, taskId, runId: 'run-7', reason}`, A3), and exclusion-block
  cleanup. Non-vacuous: the reviewer's strip-retention probe exited 1.
- OpenSpec artifacts (+64 total): `design.md` (+16), `proposal.md` (+12),
  `specs/isolated-focus-runs/spec.md` (+24, ADDED requirement 'Focus-only success
  retains the worktree for parent integration' with 4 scenarios matching A1–A5),
  `tasks.md` (+12, Group 11 tasks 11.1–11.5).

Base `docs/plans/taskflow-pilot/agile-focus.json` untouched; single diff hunk
inside `buildWorktreeFocusDef`; flow stays text-only (no commit/push/br added).
`.4`/ReLampa out of scope (`.4` lives on separate commit `404be75`, untouched).

## Verification commands and results

Targeted gate (both worker and reviewer ran independently; reviewer's numbers
matched the worker's):

```bash
node --test tests/agile-focus-worktree-contract.test.mjs tests/agile-focus-worktree-worktree.test.mjs tests/preflight-deps.test.mjs tests/cleanup-deps.test.mjs tests/workspace-boundary.test.mjs
```

Result: exit 0; 34 pass / 0 fail / 0 cancelled / 0 skipped.

Full unit gate (both independently):

```bash
npm run test:unit
```

Result: exit 0; 753 pass / 0 fail / 0 cancelled / 0 skipped.

Strict validation (both reviews independently):

```bash
openspec validate --all --strict --no-interactive --json
```

Result: exit 0; 2/2 changes valid, 0 issues.

Apply progress:

```bash
openspec instructions apply --change agile-focus-worktree --json
```

Result: exit 0; ids 39–43 = tasks 11.1–11.5 mapped to evidence (def diff, contract
pin, regression test, independent gate re-runs, parent-owned 11.5); ids 1–38 are
prior closed leaves (`git log` `8f69648`, `fcb80dd`), out of scope.

## Remaining owner steps

The focus flow did **not** commit, push, run `br close`, or obtain human
approval — the parent/orchestrator handles all of those. Remaining:

1. Review the seven-file diff and the PASS verdicts, then commit the leaf changes
   (task 11.5 / id 43 is parent-owned post-PASS).
2. Push the commit.
3. Run release sync (`.\release.ps1 -Sync`) and the required checks.
4. Close the corresponding issue with `br close` once commit and gates are
   recorded.