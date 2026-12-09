# Accepted focus run summary — `agile-focus-worktree`

Summary of the accepted two-cycle focus run (plan-author → plan-review → work-author → work-review)
in worktree `pi-agile-worktree-impl-k2eg.8`, HEAD at `d76431c` (`chore(br): claim group 3 merge leaf`).
All results below are from the plan-review and work-review verdicts; diff and line counts were
verified with `git status` / `git diff --stat HEAD` / `wc -l` at summary time.

**The flow performed no commit, no push, no `br close` and no human approval.** HEAD is still at
`d76431c`; the entire implementation is uncommitted in the working tree. These steps belong to the
parent/orchestrator (see §6).

## 1. Change and plan artifacts

- OpenSpec slug: **`agile-focus-worktree`** (in-progress, continued not recreated; 2/33 tasks done at plan time).
- Planner/reviewer agreement: verdict **pass**, blockers **[]**, slug confirmed, 5 spec files:
  - `openspec/changes/agile-focus-worktree/design.md`
  - `openspec/changes/agile-focus-worktree/proposal.md`
  - `openspec/changes/agile-focus-worktree/specs/agile-run-orchestration/spec.md`
  - `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md`
  - `openspec/changes/agile-focus-worktree/tasks.md`
- Strict validation (both review rounds ran it independently):
  `openspec validate --all --strict --no-interactive --json` → **2 passed, 0 failed, exit 0**.
- `openspec status --change agile-focus-worktree --json` → all 4 artifacts done, `isPlanningComplete: true`, exit 0.
- `openspec instructions apply --change agile-focus-worktree --json` → `state: ready`, 33 tasks; all
  group-3 task ids (8–13) map to named tests/scripts, 0 uncovered in-scope tasks.

## 2. Taskflow save/verify

- Base flow `docs/plans/taskflow-pilot/agile-focus.json` unchanged in git (6 phases:
  plan-author, plan-review, work-author, work-gates, work-review, final).
- Worktree flow `docs/plans/taskflow-pilot/agile-focus-worktree.ts` — modified (2 lines) as part of the diff.
- Saved user-scope flow `C:/Users/user/.pi/agent/taskflows/agile-focus.json` vs source
  `docs/plans/taskflow-pilot/agile-focus.json`: parsed JSON semantic diff = **0 paths**;
  `verifyTaskflow` → `{ok: true, issues: []}` on **both** source and saved copies.
- Byte-level difference between source and saved copy is indentation/serialization only (5.0-vs-5);
  "content-identical" holds semantically, not byte-wise (work-review minor).

## 3. Review verdicts

### Plan review — VERDICT: **PASS**

- Blockers: **[]**.
- Minors (1):
  1. Line-citation drift: plan cites operator-WIP stash helpers at `merge.mjs` ~L196–215, but that
     range is the dangling-import check; the actual stash/restore code is at L233–261. Symbol names
     and the pinning test `tests/merge-operator-wip.test.mjs` are exact — feasibility unaffected.

### Work review — VERDICT: **PASS**

- Blockers: **[]**.
- Minors (4):
  1. `redGate` fixture is an alias of `clean`; the red command is supplied per-test via
     `TF_MVP_GATE_COMMAND` (documented in `tests/fixtures/agile-focus-worktree/index.mjs`).
     Acceptable, but the fixture name overstates its independence.
  2. The agent verdict's `commit` key is not mechanically validated by `readDecisions`; `focus-merge`
     computes its own SHA after the merge, so the agent commit field is advisory. The "missing commit"
     rejection class is covered by the missing-artifact test (`agile-focus-worktree-merge.test.mjs`)
     and `br-owner`'s missing-handoff refusal (`agile-focus-worktree-apply.test.mjs`).
  3. Saved user-scope flow differs from source byte-wise only (indentation, 5.0-vs-5 serialization);
     parsed JSON identical, `verifyTaskflow` ok on both — see §2.
  4. `br-export` in the new path is pinned by source-scan (boundary-only imports) plus the run-only
     contract test; no direct execution test in the new files. Legacy suite covers `br-export` behavior.

## 4. Implemented diff (uncommitted, on top of `d76431c`)

Tracked, modified — 10 files, **+171 / −48**:

| File | Δ |
|---|---|
| `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs` | 133 (7 named exports + direct-run guard added) |
| `openspec/changes/agile-focus-worktree/design.md` | +18 |
| `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md` | +19 |
| `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs` | 9 (BASE_REPO_PHASES + TF_MVP_RUN_ID derivation) |
| `openspec/changes/agile-focus-worktree/proposal.md` | +8 |
| `openspec/changes/agile-focus-worktree/tasks.md` | 6 |
| `tests/merge-imports.test.mjs` | +10 |
| `tests/merge-hook-tolerance.test.mjs` | +7 |
| `tests/merge-operator-wip.test.mjs` | +7 |
| `docs/plans/taskflow-pilot/agile-focus-worktree.ts` | 2 |

Untracked, new — 620 lines total:

| File | Lines |
|---|---|
| `tests/agile-focus-worktree-apply.test.mjs` | 246 |
| `docs/plans/taskflow-pilot/mvp/scripts/focus-merge.mjs` | 152 |
| `tests/agile-focus-worktree-merge.test.mjs` | 161 |
| `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` | 61 |
| `tests/fixtures/agile-focus-worktree/` | `builder.mjs`, `index.mjs` (6 named fixtures: clean, textConflict, semanticConflict, invalidShape, baseMoved, redGate) |

Scope verified: 0 changes under `campaign/`, `report.mjs`, `cleanup.mjs`, `lib/`; groups 4–7 untouched;
base `agile-focus` flow untouched; ReLampa and peer worktree `.4` untouched.

## 5. Verification — commands and numbers

| Check | Command | Result |
|---|---|---|
| OpenSpec strict validation | `openspec validate --all --strict --no-interactive --json` | 2 passed / 0 failed, exit 0 (run in both review rounds) |
| Plan-phase targeted suites | `node --test tests/merge-imports.test.mjs tests/merge-operator-wip.test.mjs tests/merge-hook-tolerance.test.mjs` | 18 pass / 0 fail, exit 0 |
| Plan-phase contract suites | `node --test tests/agile-focus-worktree-contract.test.mjs tests/merge-lock.test.mjs tests/workspace-prepare-lock.test.mjs` | 23 pass / 0 fail, exit 0 |
| Baseline unit suite | `npm run test:unit` (plan phase) | **729 pass / 0 fail**, exit 0 (194 s, within the plan's 600 s timeout) |
| Post-implementation gate | `npm run test:unit` (work phase) | **750 pass / 0 fail / 0 cancelled**, exit 0 (baseline 729 + 21 new) |
| Work-phase targeted suite | `node --test` over merge-imports, merge-operator-wip, merge-hook-tolerance, afw-merge, afw-apply, afw-contract, merge-lock, dependency-integrity | **70 pass / 0 fail**, exit 0 |

Owner decision 2026-12-09 step 1 verified: `phase-runner` derives `TF_MVP_RUN_ID` from
`TASKFLOW_DETACHED_CONTROL_RUN_ID` only when unset; explicit binding wins; legacy fallback intact;
all three paths tested (`probe-run-1` / `explicit-run` / `legacy`); probe artifact
`D:/tmp/tf-env-probe.json` carries `TASKFLOW_DETACHED_CONTROL_RUN_ID=env-probe-mxgecgiu-6466c8`;
no `runId` arg in pinned `EXPECTED_ARGS`; spec/design/proposal/tasks updated accordingly.

## 6. Remaining owner steps (NOT done by the flow)

The flow deliberately performed **no commit, no push, no `br close` and no human approval** — those
are the parent/orchestrator's job:

1. **Commit** — targeted `git add` of the paths in §4 (10 modified + 5 untracked paths); do not use
   `-A` (tree may hold foreign files). Conventional-commit message reflecting the group-3 merge stage.
2. **Push** — `git pull --rebase` then `git push`; work is not done until push succeeds.
3. **Release sync** — if the flow's changes touch vendored/derived assets, run
   `.\release.ps1 -Sync` to repair live Pi install / skill copy / managed assets, then re-check.
4. **Issue closure** — `br sync --flush-only`, commit `.beads/`, then `br close` the group-3 merge
   leaf with a verdict summary (both reviews PASS, gate numbers from §5).

## 7. Acceptance coverage (groups 3.1–3.6, per work review)

- **3.1** — `merge.mjs`: 7 named exports + direct-run guard; export surface pinned in the three merge
  tests; legacy `dependencyTreeEntries(repo)` kept at `merge.mjs:233`, `phase:'merge'` at `:397`.
- **3.2** — merge-agent phase: tools `[bash, read, write, edit, intercom, contact_supervisor]`,
  `model=input.mergeModel`, task text names `{verdict, decisions, commit, conflicts, gates, pushed}`;
  rejects missing/unparseable/malformed artifacts; source-scans forbid `force-push`, `'--hard'`,
  raw-`br`, `TF_MVP_FILES_HINT`, `resolveUnionConflicts`; base-moved fails before mutation.
- **3.3** — 6 named fixtures; decisions at `.taskflow-mvp/focus-merge-decisions.json`; resolution
  reaches `master` only via `focus-merge`.
- **3.4** — `BASE_REPO_PHASES` = preflight, merge-gate, merge, focus-merge, post-merge-gate, br-owner,
  br-export, cleanup; base-SHA check before any mutation; lock serialization proven by two
  concurrency tests; `rev-list --parents` count 3; single-parent handoff refused by `br-owner`.
- **3.5** — post-merge-gate refuses worktree cwd, requires `cwd == repoCwd` and `HEAD == handoff SHA`,
  pins SHA in `post-merge-gate.json`; red gate fails before `br close` with log retained.
- **3.6** — `def` binds `TF_MVP_TASK_ID` / `TF_MVP_REPO` / `TF_MVP_WORKTREE_CWD` / `TF_MVP_MERGE_LOCK` on
  br-owner/br-export; env `TF_MVP_COMMIT` wins over same-hash and invalid file; `runBr` only via
  `lib/br-boundary.mjs`; no raw `br` in new scripts.