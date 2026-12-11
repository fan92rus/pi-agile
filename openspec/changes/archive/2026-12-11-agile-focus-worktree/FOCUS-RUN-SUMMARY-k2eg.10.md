# Accepted focus run summary: `agile-focus-worktree` (leaf `pi-agile-worktree-impl-k2eg.10`)

This run extended detached focus-launch observability and pinned the
worktree-focus recipe in docs (OpenSpec tasks 5.1/5.2 of slug
`agile-focus-worktree`): a detached worktree-focus run now attaches to its UI
like a campaign run and announces terminal failure, and the nine-phase
worktree def is documented and test-pinned against the builder. It continues
the change family summarized in `FOCUS-RUN-SUMMARY.md`,
`FOCUS-RUN-SUMMARY-k2eg.4.md`, `FOCUS-RUN-SUMMARY-k2eg.6.md` and
`FOCUS-RUN-SUMMARY-k2eg.7.md`.

## Agreement (planner ⇄ reviewer)

- OpenSpec slug: `agile-focus-worktree`.
- Plan review verdict: `pass`, blockers: none. Work review verdict: `pass`,
  blockers: none. Both reviews passed with zero blockers.
- Both agreed on the same slug and the same 10 spec files: `.openspec.yaml`,
  `FOCUS-RUN-SUMMARY.md`, `FOCUS-RUN-SUMMARY-k2eg.4.md`,
  `FOCUS-RUN-SUMMARY-k2eg.6.md`, `FOCUS-RUN-SUMMARY-k2eg.7.md`, `design.md`,
  `proposal.md`, `specs/agile-run-orchestration/spec.md`,
  `specs/isolated-focus-runs/spec.md`, `tasks.md`.
- The agreement was written by the planner to `ctx_write('plan-agreement', …)`
  and to
  `D:/Documents/Repositories/pi-agile/.pi/agile-focus-blockers/pi-agile-worktree-impl-k2eg.10/plan.json`;
  the work review read it back and confirmed `verdict=pass`, `blockers=[]`,
  10 spec files present.
- Fresh review confirmed: `ctx_read('plan-blockers')` → null and the blockers
  dir `…/pi-agile-worktree-impl-k2eg.10/` absent (fresh full review, not a
  fix-review).
- Planner-side confirmation: `openspec status --change agile-focus-worktree
  --json` → exit 0, `isPlanningComplete=true`, all four artifacts `done`; the
  existing change was continued, no new change created (seed requirement
  satisfied).

## Strict validation (both reviews, identical result)

```bash
openspec validate --all --strict --no-interactive --json
```

Both the plan review and the work review ran it independently from the
worktree cwd: exit 0, 2/2 changes valid (`items=2`, `passed=2`, `failed=0`),
0 issues.

## Taskflow save/verify

- Saved user-scope `C:/Users/user/.pi/agent/taskflows/agile-focus.json` vs
  source `docs/plans/taskflow-pilot/agile-focus.json`: `deepStrictEqual` on the
  parsed JSON — identical.
- `verifyTaskflow` (from `taskflow-core/verify`) returned `ok=true`,
  `issues=[]` for both the source and the saved copy.

## Review verdicts

### Plan review — PASS, 0 blockers

Minors (all non-blocking):

1. Line-number citations drift slightly (`index.ts:170-176` → tool registered
   at :169, call at :182; `taskflow-core store.d.ts:213-222` → interface at
   :212, `flowName` at :214; pi-taskflow `host.js:326-327` matches exactly at
   `node_modules/pi-taskflow/dist/host.js`). Substance verified at all three;
   the worker should jump by symbol, not line.
2. The plan's per-phase cwd enumeration for the new reference doc omits
   `worktree-prepare` (repoCwd); the docs test pins phase order/args/push
   default/retention but not per-phase cwd, so a nine-phase doc missing that
   cwd would still pass the gate — the worker should document all nine
   phases' cwd for completeness.
3. `tests/agile-focus-openspec.test.mjs` scans the skill's focus section
   against banned literals and required pins; new SKILL.md prose must avoid
   them. The plan's gate set (named tests + `npm run test:unit`) catches any
   violation, so the risk is gated, not open.
4. Recipe feasibility: an absolute-path ESM specifier fails with
   `ERR_UNSUPPORTED_ESM_URL_SCHEME` on Windows; the plan's recipe uses the
   repo-root-relative specifier (`./docs/plans/taskflow-pilot/agile-focus-worktree.ts`),
   verified working (exit 0, 9 phases, 11 args). The 'from the pi-agile repo
   root' precondition stays binding.

Reviewer recomputations backing the pass: the worktree def = 9 phases
(`worktree-prepare`, `focus`, `merge-agent`, `focus-merge`, `post-merge-gate`,
`br-owner`, `br-export`, `report`, `cleanup`) and 11 args
(`issue, repoCwd, worktreeCwd, blockerDir, gateCommand, openspecSlug, taskText,
flowSource, planSeed, mergeModel, push`); push false/absent → `TF_MVP_PUSH=0`,
true → `TF_MVP_PUSH=1`; `onFail` `timeoutMs=60000` with
`TF_MVP_KEEP_WORKTREE=1`; focus-only def = 3 phases / 9 args; base flow = 6
phases. Call sites verified: `index.ts:37-64` `bindFailureWatcher`
(campaign-only leaf filter at :50, notice string at :53 byte-matches plan A2),
`taskflow-launch.ts:259-260` start forwards `{flow, args, ownership,
attachUi: ctx.ui}`, `node_modules/pi-taskflow/dist/host.js:326-327` attaches
when `attachUi` is set. Baseline gate probe: the plan's six named test files
plus the contract test → 73 pass / 0 fail, exit 0 (timeout 300 s).

### Work review — PASS, 0 blockers

Minors (all non-blocking):

1. When `host.status(runId)` returns no state for a campaign run, the notice
   degrades from `Campaign <id>: leaf phase failed` to the generic
   `Run <id>: unknown phase failed` branch; byte-identity holds only when
   `state.flowName` starts with `agile-campaign-`. Intentional consequence of
   routing the listener through `formatTerminalFailureNotice`; the
   campaign-notice test pins the byte-identical text when `flowName` is
   present.
2. The worker's 'SKILL.md scanners 214/0' claim is not reproducible as a test
   count (`tests/skill-dependency-gate.test.mjs` has 4 tests, 4/0, exit 0);
   informational, not a named gate.
3. `tasks.md` checkboxes for 5.1/5.2 remain unticked, consistent with 'no
   commit inside the flow'; the parent toggles them at integration.

## Implemented diff

Nine modified files plus two new files, all uncommitted (`git status
--porcelain`; HEAD is the pre-existing claim commit `538ea95`; `.beads`
clean). `git diff --stat` on the tracked files: 293 insertions, 8 deletions.

Task 5.1 — detached launch attaches + terminal-failure notice:

- `extensions/pi-agile/taskflow-launch.ts` (+42) — adds
  `FOCUS_WORKTREE_FLOW_PREFIX`, `isFocusWorktreeFlow`,
  `formatTerminalFailureNotice`.
- `extensions/pi-agile/index.ts` (+18/−8) — failure watcher bound before the
  byte-identical `agile_taskflow` dedupe record; single launch path
  (`taskflowLaunchTool` built once at :181), `attachUi=ctx.ui` forwarded and
  test-pinned.
- `tests/agile-focus-worktree-launch.test.mjs` (+118) — 13 tests total: 6
  existing + 7 new, including the direct `agile-focus` assertion with the
  inherited log example.

Task 5.2 — docs pinned to the tested def builder:

- `skills/agile-solve/SKILL.md` (+29/−x, net 29 changed lines) — stale scope
  phrase 'полный 9-фазный def пока не трогать' removed (grep-confirmed absent);
  no banned literals.
- `docs/CAMPAIGN.md` (+20).
- New `docs/plans/taskflow-pilot/agile-focus-worktree.md` — nine-phase order,
  11-arg list, `TF_MVP_PUSH=0/1`, base-moved policy, 60000 ms retention hook,
  no `D:/tmp` references; builder-matched examples.
- New `tests/agile-focus-worktree-docs.test.mjs` (5 tests).

OpenSpec artifacts: `design.md` (+18), `proposal.md` (+12),
`specs/isolated-focus-runs/spec.md` (+38, the two new requirements: detached
launch attaches + terminal-failure notice; docs pinned to the tested def
builder), `tasks.md` (+6, tasks 5.1–5.3). All four artifacts carry the
identical verbatim k2eg.10 owner decision.

Untouched (verified by empty `git diff --stat`):
`docs/plans/taskflow-pilot/agile-focus.json` (base flow),
`docs/plans/taskflow-pilot/agile-focus-worktree.ts` (builder) and
`tests/agile-focus-worktree-contract.test.mjs` (contract pin). No path outside
the agreed scope was edited; no new `D:/tmp` in the docs.

## Verification commands and results

Targeted gate (worker and reviewer ran independently):

```bash
node --test tests/agile-focus-worktree-launch.test.mjs tests/agile-focus-worktree-docs.test.mjs tests/detached-run-restore.test.mjs
```

Result: exit 0; 30 pass / 0 fail (launch 13, docs 5, restore 12).

Full unit gate:

```bash
npm run test:unit
```

Result: exit 0; 784 pass / 0 fail, ~170 s; docs and launch tests confirmed
executed in-suite.

Strict validation (both reviews independently):

```bash
openspec validate --all --strict --no-interactive --json
```

Result: exit 0; 2/2 changes valid, 0 issues.

Task-to-evidence mapping:

```bash
openspec instructions apply --change agile-focus-worktree --json
```

Result: exit 0; 44 tasks, 2 complete. Task 5.1 evidenced by the `taskflow-launch.ts`
and `index.ts` diffs plus the extended launch test; 5.2 by the three docs plus
the new docs test; 5.3 is owner-run per its task text — not a blocker; no
uncovered task in scope.

Taskflow save/verify: parsed-JSON `deepStrictEqual` and `verifyTaskflow`
(`ok=true`, `issues=[]`) on both the source and the saved copy (see section
above).

## Remaining owner steps

The focus flow did **not** commit, push, run `br close`, or obtain human
approval — the parent/orchestrator handles all of those. Remaining:

1. Review the diff and the two PASS verdicts, then commit the leaf changes
   (task 5.3 is owner-run).
2. Tick the `tasks.md` checkboxes for 5.1/5.2 at integration (left unticked
   deliberately).
3. Push the commit.
4. Run release sync (`.\release.ps1 -Sync`) and the required checks.
5. Close the corresponding issue with `br close` once commit and gates are
   recorded, and obtain human approval if the release protocol requires it.