# Proposal

## Why

`agile-focus` currently takes a br issue id, reads the issue inside the flow, and freezes the authored OpenSpec change with a SHA-256 fingerprint. The owner decided to remove br and all freeze machinery from this flow while keeping the adversarial plan/review cycle, because a reviewed plan can still be wrong or incomplete. This change continues the existing `agile-focus-openspec-cycle` change for `pi-agile-no-approval-focus-5my5`; it is the last br-launched run of `agile-focus`.

## Owner decisions (verbatim)

> Owner decision: `issue` is removed from `agile-focus` entirely. If a caller needs br/bd, the wrapper
> converts it to text before launching. `br close` stays with the parent/orchestrator. Freeze
> machinery is removed: planner and reviewer agree on the OpenSpec change, and that is enough. There
> is no human approval and no content hash. The plan/review cycle stays because a plan can be wrong or
> incomplete.

> change `agile-focus` itself; no separate flow; no human approval phase; agent freeze is authoritative; preserve the six phases; no commit, push or close; issue-specific path and preservation decisions come only from `# Remove issue and freeze from agile-focus, keep plan-review ...`

The older phrase "agent freeze is authoritative" is preserved verbatim as provenance. In this change it means the authoritative decision is the agent planner/reviewer agreement on the OpenSpec change; there is no human approval gate and no content hash to freeze.

## What Changes

- **BREAKING**: `args.issue` is removed. Required `args.taskText` becomes the sole source of requirements; `args.issueCwd` becomes the absolute target-repository cwd used for OpenSpec commands and git checks. No phase reads `br show`, checks br status, or performs `br close`; the flow itself never touches br/bd.
- All six phases are retained verbatim: `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `final`. `plan-review` remains an adversarial gate with structured blockers, blackboard plus file mirror and `onBlock: retry`. No human approval phase is added.
- All freeze machinery is removed: `openspec-freeze.mjs` is deleted; `freezeScript`, `freeze.json`, `ctx_write/ctx_read('openspec-freeze')`, `FROZEN SPEC`, SHA checks and the `valid`/`recordedBy` fields disappear. No file hash or staged snapshot proves spec identity.
- `plan-author` creates or updates the OpenSpec change from `taskText`, uses the `proposal`/`specs`/`design`/`tasks` templates, runs `openspec validate --all --strict`, reports concrete files and checks, writes no product code, and fixes only reported blockers on retry.
- `plan-review` independently validates the change and checks correctness/completeness against `taskText`. On failure it writes structured blockers; on PASS it emits an agreement record with `verdict`, `blockers: []`, `slug` and an informational `specFiles` list (no hash). That agreement is the only plan authorization.
- `work-author` consumes `openspec instructions apply --change <slug> --json`, implements the tasks, is forbidden to write under `openspec/changes/<slug>/` or tick `tasks.md` checkboxes, and reports spec defects as blockers instead of editing the spec.
- `work-review` reads `taskText` and the change directly, maps every task to evidence, reruns the project gate and strict validation, and uses the planner's `specFiles` list as a path-level baseline with `git diff/status`; it does not compare hashes.
- `final` explicitly reports that no commit, push, `br close` or human approval was performed by the flow and that the parent/orchestrator handles them.
- The source skill documents the text-only contract and wrapper responsibility; contract tests assert the new phase/blockers/agreement rules and the absence of br/freeze literals. The saved user-scope flow is re-saved to equal the source. Release sync and issue close stay owner-run.
- Consequential, minimal updates to the already-committed `agile-focus-worktree` builder and its contract test keep the full unit gate green when the base flow's argument table changes. The active worktree/run and `openspec/changes/agile-focus-worktree/` are not touched.

## Capabilities

### New Capabilities

- `agile-focus-spec-cycle`: Text-only, reviewed OpenSpec authoring and implementation contract of `agile-focus`, with planner/reviewer agreement replacing freeze and br reads.

### Modified Capabilities

- None.

## Impact

- `docs/plans/taskflow-pilot/agile-focus.json`: arguments, all six prompts, final summary; the `work-gates` command, phase order, retry/session/shareContext and reviewer output contract stay unchanged.
- `docs/plans/taskflow-pilot/openspec-freeze.mjs`: deleted.
- `tests/agile-focus-openspec.test.mjs`: rewritten contract coverage; `tests/agile-focus-worktree-contract.test.mjs` and `docs/plans/taskflow-pilot/agile-focus-worktree.ts`: nested-argument adaptation required by the full gate.
- `skills/agile-solve/SKILL.md`: source documentation only; installed copies remain derived through owner-run release sync.
- `openspec/changes/agile-focus-openspec-cycle/*`: this change's planning artifacts.
- Derived saved flow `~/.pi/agent/taskflows/agile-focus.json`: re-saved from source, content-equal; never hand-edited.
- Read-only: the current worktree/implementation run, `D:/tmp/agile-focus-no-approval-backup-20261209_162217/`, `openspec/changes/agile-focus-worktree/`, prior issue summaries and all run artifacts.

The `FROZEN SPEC` line in the launching planner's report is provenance for this br-launched run only; the target flow and its tests do not implement a fingerprint. Planner writes no product code.
