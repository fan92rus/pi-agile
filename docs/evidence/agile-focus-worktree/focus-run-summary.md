# Accepted focus run: `agile-focus-worktree`

## Scope and agreement

OpenSpec change slug: `agile-focus-worktree`.

The owner decision constrained this run to a text-only OpenSpec amendment: the base `agile-focus` flow stays unchanged with six phases and adversarial plan review; there is no human approval phase, no freeze script, no spec hash or fingerprint gate, no commit/push/issue close inside the flow, and worktree task groups 2–7 are not started. The builder and contract test are read-only references unless a gate fails.

Plan review and work review both returned `pass` with no blockers. Planner and reviewer agreed on the same slug and the same six authoritative spec files:

- `openspec/changes/agile-focus-worktree/.openspec.yaml`
- `openspec/changes/agile-focus-worktree/design.md`
- `openspec/changes/agile-focus-worktree/proposal.md`
- `openspec/changes/agile-focus-worktree/specs/agile-run-orchestration/spec.md`
- `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md`
- `openspec/changes/agile-focus-worktree/tasks.md`

The reviewers treated the planner/reviewer PASS agreement and its informational `specFiles` list as plan authorization. The outer `issue` is bookkeeping-only for merge/br/report; the nested flow receives caller-supplied `taskText` as its only requirements source. The nested binding is exactly seven arguments: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed`. Every remaining SHA reference denotes a git commit identity for the locked merge and post-merge gate, not a spec fingerprint.

## Implemented diff

Only four files were modified, all in the change directory:

- `openspec/changes/agile-focus-worktree/design.md` — records the owner decision verbatim; adds the outer-argument table with `issue` marked bookkeeping-only; replaces the old `freezeScript` argument with `taskText`; states the seven-argument nested contract, planner/reviewer authorization, text-only base flow, opt-in push, agent-owned conflicts and locked master mutation; restates the open decisions in `Open Questions`.
- `openspec/changes/agile-focus-worktree/specs/agile-run-orchestration/spec.md` — the campaign-start scenario now requires the saved text-only `agile-focus` flow and names the seven bound arguments.
- `openspec/changes/agile-focus-worktree/specs/isolated-focus-runs/spec.md` — changes the purpose and base-flow requirement to text-only; adds `Requirement: Nested plan authorization stays text-only` with PASS-with-empty-blockers authorization, no approval phase, no issue id as a requirements source and no hash-based identity gate; replaces the old eight-argument focus-stage requirement and pins the seven-argument binding.
- `openspec/changes/agile-focus-worktree/tasks.md` — adds task group `0. Text-only base-flow alignment amendment` as item 0.1, marks groups 2–7 as future work, and updates tasks 1.1, 1.2 and 2.4 to the seven-argument contract.

`git diff --stat` reported 43 insertions and 18 deletions across those four files. `docs/plans/taskflow-pilot/agile-focus-worktree.ts` and `tests/agile-focus-worktree-contract.test.mjs` remained unchanged, as required.

## Verification

Strict validation was executed twice, once per review:

```
openspec validate --all --strict --no-interactive --json
```

Both runs exited `0`: 2 items valid, 2 passed, 0 failed.

The unit gate was also run independently by both reviews:

```
npm run test:unit
```

Plan review: exit `0`; 717 tests, 717 passed, 0 failed, 714 subtests. Work review had an initial exit `1` (716 passed, 1 failed in the fast-check property at `tests/mvp-lib.pbt.test.mjs:39`, seed `-475415431`, value `['.', './']`); that flake was already filed in commit `972fc23` and is unrelated to this spec-only diff. An immediate rerun exited `0`: 717 passed, 0 failed, 714 subtests.

Additional checks in the work review:

```
git diff --check
openspec instructions apply --change agile-focus-worktree --json
```

`git diff --check` exited `0`. `openspec instructions apply` exited `0` with `state: ready` and 26 tasks; task 0.1 has artifact and gate evidence, and tasks 1.1–7.2 are explicitly out of scope under `tasks.md:7` and the owner decision.

Taskflow save/verify results:

- The saved source flow and the saved flow were deeply equal; differing key paths: `[]`.
- `verifyTaskflow` fallback reported `{ok:true,issues:[]}` for both the source and the saved flow.

Path baseline checks confirmed exactly the four modified spec files under the change directory, no untracked paths there, and no changes to the builder or contract test.

## Review minors

Plan review minors:

1. The plan's `Exact commands` section contains a literal `cd /d/D:/Documents/Repositories/pi-agile` that fails in MSYS bash (`cd: /d/D:/Documents/Repositories/pi-agile: No such file or directory`). The substantive commands pass from the session cwd `D:/Documents/Repositories/pi-agile`, and task A5 names them without that prefix, so this was not an acceptance violation.
2. `docs/plans/taskflow-pilot/agile-focus-worktree.ts:44` still describes the outer `issue` as passed verbatim to the focus sub-flow, while `design.md:32` says it is bookkeeping-only. A4 keeps that file read-only, all gates are green, and the nested binding table pinned by the contract test (`EXPECTED_WITH`) remains authoritative.

Work review minors:

1. The same stale comment at `docs/plans/taskflow-pilot/agile-focus-worktree.ts:44`; the actual nested `with` at lines 68–74 binds the seven current arguments. The file is read-only under A4 and the gates are green.
2. The first independent `npm run test:unit` failure in `tests/mvp-lib.pbt.test.mjs:39` (seed `-475415431`, `['.', './']`); the immediate rerun was 717/717 green, and the flake was already filed in commit `972fc23`.

No blockers were reported in either verdict.

## Owner steps not performed by the flow

**No commit, push, `br close` or human approval was performed by the flow.** The parent/orchestrator handles those steps. The four amended spec files remain uncommitted in the working tree; `HEAD` is still `69a23ed` (`chore(br): file worktree spec text-only amendment`), unchanged by the flow.
