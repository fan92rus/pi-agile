# Focus-run summary: `merge-queue-gates` (agile-focus)

Date of reviews: 2026-12-11. Worktree: `.tf-worktrees/pi-agile-6ij9`.

## Run identity

- **OpenSpec slug:** `merge-queue-gates` (artifacts in `openspec/changes/merge-queue-gates/`:
  `proposal.md`, `design.md`, `tasks.md`, two delta specs under `specs/`, plus CLI-generated
  `.openspec.yaml` — 6 files total).
- **Planner/reviewer agreement:** `verdict=pass`, `blockers=[]`, `specFiles=5`, no pre-existing
  work-blockers (`ctx_read('plan-blockers')` → null; fallback `plan.json` had `verdict:pass`,
  `blockers:[]` → fresh review, no fix-scope restriction).
- **`openspec status --change merge-queue-gates --json`:** exit 0; `isPlanningComplete:true`,
  all four artifacts done; `.openspec.yaml` present.

## Strict validation (ran twice, independently, same result)

`openspec validate --all --strict --no-interactive --json` → **exit 0, 8/8 items valid,
0 issues**; `merge-queue-gates` reports `valid:true`. Run once by the plan reviewer and
re-run independently by the work reviewer.

`openspec instructions apply --change merge-queue-gates --json` → `state=ready`, 6 tasks,
all mapped to concrete changes (T1→contract test, T2→post-merge-gate skip/gate-lock/retry,
T3→apply pin, T4→phase-runner `BASE_REPO_PHASES`, T5→`agile-focus-worktree.md:60,105`,
T6→independent gate runs); no uncovered task.

## Taskflow save/verify

- Saved def `~/.pi/agent/taskflows/agile-focus-worktree.json` exists with **5 bindings**
  (`TF_MVP_MERGE_LOCK` on focus-merge/post-merge-gate/br-owner/br-export/cleanup, def lines
  121–160); br-owner's binding stays inert per Decision 6.
- **0 differing key paths** vs a main-repo builder rebuild with save-time inputs
  (`mergeModel=vllm-router/qwen4-35b-a3b`, `push=true`).
- `verifyTaskflow(saved)` → `{ok:true, issues:[]}`. Saved def mtime pre-dates the work (untouched).

## Verdicts

### Plan review — **PASS**

- **Blockers:** none.
- **Minors (4):**
  1. Plan §1 cites `phase-runner.mjs` withLock at "lines 33–35"; actual wrap is lines 33–36 —
     symbol anchor exact, line citation off by one; cosmetic only.
  2. Timeout figures differ across sections (tasks.md header 60 s/test file; tasks 1.1/1.2/2.1/2.2
     and plan §4 say 120 s contract / 300 s batch). All commands carry explicit timeouts (§3.2a
     satisfied); worker should follow per-step values.
  3. Design Decision 5's justification (distinct `--no-ff` merge commits carry distinct committer
     timestamps) is not strictly guaranteed; worst case is a redundant re-gate of an identical
     SHA — safe, and the plan flags the per-run interpretation for refutation.
  4. The claim that br serializes writes on its own storage write-lock is owner-supplied (br is an
     external CLI, not verifiable in-repo); accepted as an owner decision.

### Work review — **PASS**

- **Blockers:** none.
- **Minors (4):**
  1. `.openspec.yaml` absent from the agreement's `specFiles` — CLI-generated metadata committed
     in all 7 archived change dirs; informational, repo convention.
  2. Skip-case test proves zero gate runs via the counter but does not assert the gate lock file
     stays absent; invariant holds (lock only taken in the moved-main branch).
  3. taskflow fork has pre-existing untracked dirs (`.pi/`, `openspec/`, a `.tmp-*` test dir);
     zero tracked-file modifications — fork code untouched.
  4. Deterministic red gates now cost 3 attempts instead of 1 — documented accepted trade-off,
     bounded by `GATE_MAX_ATTEMPTS=3` with per-attempt log headers.

## Implemented diff

`git status --porcelain` / `git diff --stat` (verified at summary time):

| File | Change |
|---|---|
| `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` | +55/-18 net; skip path when base SHA moved past the gate stamp, gate-lock via `merge-lock.mjs`, bounded retries (`GATE_MAX_ATTEMPTS=3`) |
| `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs` | widen `BASE_REPO_PHASES` so `post-merge-gate` is lockable |
| `docs/plans/taskflow-pilot/agile-focus-worktree.md` | invariant sentence (:60) + launcher/toolchain-agnostic text (:105) |
| `tests/agile-focus-worktree-contract.test.mjs` | new skip-case tests (+84 lines) |
| `tests/agile-focus-worktree-apply.test.mjs` | BASE_REPO_PHASES assertion widened (:62–67 loop) |
| `openspec/changes/merge-queue-gates/` | untracked change dir, 6 files |

Total: **5 tracked files modified, 146 insertions, 28 deletions**, plus the change directory.
Untouched (verified by the work reviewer): `vendor/`, saved def, `br-owner.mjs`,
`focus-merge.mjs`, `merge-lock.mjs`, the taskflow builder, the fork's tracked tree.

## Verification commands and results (work review, independently re-run)

| Command / check | Result |
|---|---|
| `node --test tests/agile-focus-worktree-contract.test.mjs` | 14 tests, **14 pass, 0 fail, exit 0** |
| Regression neighbors: apply + docs + merge + worktree | **34/34 pass, exit 0** (docs alone 6/6) |
| Extra neighbors: campaign-builder + br-boundary | **35/35 pass, exit 0** |
| `openspec validate --all --strict --no-interactive --json` | exit 0, 8/8 valid, 0 issues |
| Mutation testing (throwaway mirror): A) skip disabled, B) cap 3→2, C) br-owner re-locked, E) npm literal | **all four mutants killed** (A RED, B RED, C RED via apply pin, E RED via toolchain pin) |
| Toolchain-agnostic pin: `grep '\b(npm\|yarn\|pnpm)\b'` over `phase-runner.mjs` + `post-merge-gate.mjs` | no matches (exit 1) |
| Baseline runs (plan review): contract 13/13, apply 14/14, docs 6/6 | all pass, exit 0 — contract moved 13→14 as planned (A1) |

## Remaining owner steps (NOT done by the flow)

**The focus run performed no commit, no push, no `br close`, and no human approval.** All of
these belong to the parent/orchestrator:

1. Review this diff, then **commit** the 5 field files + `openspec/changes/merge-queue-gates/`
   (targeted `git add`, Conventional Commit).
2. **Push** to the remote (mandatory before session end).
3. **Release sync** — the taskflow fork was not touched, so `npm run vendor` is not required by
   this change; run `.\release.ps1` (check-only) to confirm the tree is release-clean, and
   `.\release.ps1 -Sync` only if live copies must be repaired.
4. **Close the br issue** with a verdict comment (`br close <id>`), after the commit lands.
5. Owner **human approval** of the merged result, if required by the campaign pipeline
   (`merge` gate runs `npm run test:unit`; `campaign-integration` runs `npm run test:integration`
   and never fails the campaign).