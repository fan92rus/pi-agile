# Design

## Context

See `proposal.md` for motivation. `agile-focus` is a six-phase taskflow: `plan-author → plan-review → work-author → work-gates → work-review → final`. Author phases retain a session; reviewer phases are fresh and use `onBlock: retry` with a per-run blackboard plus a file mirror. The flow runs no commit, push or issue close. This continuation changes the base flow itself; the repository already provides `openspec validate/instructions`, `taskflow` save/verify and `verifyTaskflow`, so no Taskflow fork change is needed.

## Owner decisions (verbatim)

> Owner decision: `issue` is removed from `agile-focus` entirely. If a caller needs br/bd, the wrapper
> converts it to text before launching. `br close` stays with the parent/orchestrator. Freeze
> machinery is removed: planner and reviewer agree on the OpenSpec change, and that is enough. There
> is no human approval and no content hash. The plan/review cycle stays because a plan can be wrong or
> incomplete.

> change `agile-focus` itself; no separate flow; no human approval phase; agent freeze is authoritative; preserve the six phases; no commit, push or close; issue-specific path and preservation decisions come only from `# Remove issue and freeze from agile-focus, keep plan-review ...`

> Current worktree/implementation run must not be touched. Backup:
> `D:/tmp/agile-focus-no-approval-backup-20261209_162217/` (source flow, saved flow, skill, contract test).

Interpretation fixed by the seed: "agent freeze is authoritative" now means the planner and reviewer agree on the OpenSpec change after a real adversarial review; no human signs off and no SHA is computed. A plan that is incomplete must be blocked and fixed before the worker starts.

## Goals / Non-Goals

**Goals:**

- Make `{args.taskText}` the only requirement input; no prompt calls br/bd or treats a br status/close as a flow step.
- Keep the six phase ids, `work-gates` script, `retry.max`, `session.key`, `shareContext`, reviewer JSON contract and structured blockers.
- Replace freeze state with a simple PASS agreement (`verdict`, `blockers: []`, `slug`, `specFiles`) on the blackboard and in `plan.json`.
- Keep the full gate green: unit tests, integration tests, strict OpenSpec validation, `taskflow verify` and saved/source flow equality.

**Non-Goals:**

- No separate flow, no human approval phase, no content hash, no staged snapshot and no `openspec-freeze.mjs`.
- No commit, push, br close or issue close inside the flow; no hand-edited installed copies.
- No edits to the active worktree/run, the backup directory or `openspec/changes/agile-focus-worktree/`.
- No issue-specific slug, path or preservation rule in the generic flow/skill/tests; such constraints arrive only through `{args.planSeed}`.

## Decisions

1. **Text-only input.** `args.issue` is deleted and `args.taskText` is required. `args.issueCwd` becomes a required argument with no `.` default (absolute target repository cwd for OpenSpec and git commands); `args.blockerDir` and `args.gateCommand` keep their absolute-path rules and pre-launch blocker reset stays outside the flow (caller runs `reset-blockers.mjs` before launch). The caller/wrapper may read br/bd and must pass the body as `taskText`; the flow never touches br. Alternative: keeping an issue id and reading it in phases. Rejected by the owner.
2. **Slug.** `args.openspecSlug` stays optional with default `""`. When empty, the planner derives a kebab-slug from `taskText` (lowercase, each run outside `[a-z0-9]` becomes `-`, trim leading/trailing `-`), continuing an existing change for the same task instead of creating a second one. `agile-focus-openspec-cycle` is only this change's slug, never a generic default.
3. **Six phases, no approval.** Phase ids, order, `onBlock: retry`, reviewer output contract and `plan.json`/`work.json` mirrors are unchanged. `plan-review` stays adversarial: a missing requirement/scenario, a failed command or an incomplete `taskText` mapping is a blocker with `item` plus evidence. On PASS it writes a plain agreement via `ctx_write('plan-agreement', ...)` and `plan.json`; no `valid`, `recordedBy`, `sha256` or freeze file exists.
4. **Agreement is authorization.** `work-author` checks `verdict: "pass"`, empty `blockers` and the slug from `steps.plan-review.json` (blackboard/file fallback) before editing. Missing agreement is a work blocker. No hash is checked anywhere.
5. **Apply without spec edits.** `work-author` runs `openspec instructions apply --change <slug> --json`, reads its `contextFiles`, implements tasks, and never writes under `openspec/changes/<slug>/` or ticks checkboxes. A spec defect becomes a structured work blocker; the planner fixes spec defects on a later cycle, not the worker.
6. **Path-level spec baseline.** `plan-review.specFiles` is an informational sorted file list of the authored change. `work-review` lists the current paths under the change dir and runs `git -C {args.issueCwd} diff --name-only -- openspec/changes/<slug>/` plus `git -C {args.issueCwd} status --porcelain --untracked-files=all -- openspec/changes/<slug>/`. A path outside `specFiles` under that directory is a blocker; status of paths already in `specFiles` is informational because planner edits precede the baseline. This deliberately does not attempt byte-level identity proof: the owner removed hashes/snapshots. Risk accepted: a content-only edit to a baseline file cannot be proven by this check; the worker edit ban, evidence review and independent gates cover it.
7. **Independent gates.** `work-review` reads `{args.taskText}` and the change files directly, maps every apply task to worker evidence, independently runs `{args.gateCommand}` and `openspec validate --all --strict --no-interactive --json`, and checks saved/source flow equality with a `verifyTaskflow` fallback. It does not need the `taskflow` tool; `work-author` keeps it for save/verify.
8. **Consequential worktree adaptation.** `docs/plans/taskflow-pilot/agile-focus-worktree.ts` composes the saved base flow by name and binds every base arg. Removing `issue`/`freezeScript` therefore requires adding `taskText` to that builder's input/args/nested `with`, dropping `freezeScript`, and updating `tests/agile-focus-worktree-contract.test.mjs` expectations (including replacing its source-vs-HEAD equality assertion, which becomes invalid the moment this issue edits the source flow). No file under the other issue's OpenSpec change is edited and no worktree/run is touched.
9. **Tests without self-contradiction.** `tests/agile-focus-openspec.test.mjs` is rewritten. Banned literals are assembled from fragments inside that test so the corpus scanned by the "no br/freeze literals" assertions does not contain them literally. Saved flow equality remains asserted from the source file; installed-copy equality remains owner-run via `release.ps1 -Sync` layer 4.
10. **Final report.** `final` names the slug, agreement record, strict validations, both verdicts, commands and numbers, and states explicitly that the flow performed no commit, push, `br close` or human approval; the parent handles them.

## Exact file set and justification

| Path | Why it must change |
|---|---|
| `openspec/changes/agile-focus-openspec-cycle/proposal.md` | Proposal for this continuation and verbatim owner decisions. |
| `openspec/changes/agile-focus-openspec-cycle/design.md` | Decisions, file set, path rules and risks for the target flow. |
| `openspec/changes/agile-focus-openspec-cycle/specs/agile-focus-spec-cycle/spec.md` | Behavioural requirements/scenarios for A1–A10. |
| `openspec/changes/agile-focus-openspec-cycle/tasks.md` | Apply checklist replacing the old freeze tasks. |
| `docs/plans/taskflow-pilot/agile-focus.json` | Arguments and all six prompts implement the new contract. |
| `docs/plans/taskflow-pilot/openspec-freeze.mjs` | Deleted: freeze machinery removal (A3). |
| `tests/agile-focus-openspec.test.mjs` | Contract assertions for A1–A9, including absence of br/freeze literals. |
| `docs/plans/taskflow-pilot/agile-focus-worktree.ts` | Nested flow `with` must match the new base arg table or `taskflow verify`/unit gate fail. |
| `tests/agile-focus-worktree-contract.test.mjs` | Pins the nested arg table and source equality; both expectations become invalid after the base edit. |
| `skills/agile-solve/SKILL.md` | Source documentation of the text-only wrapper contract and preserved path/reset rules (A9). |
| `~/.pi/agent/taskflows/agile-focus.json` | Derived saved copy must be content-equal to the edited source (A9); re-save, never hand-edit. |

Read-only: `docs/plans/taskflow-pilot/reset-blockers.mjs`, `tests/agile-focus-contract.test.mjs` (its path/retry/contract assertions stay true), all other tests, `openspec/changes/agile-focus-worktree/`, `D:/tmp/agile-focus-no-approval-backup-20261209_162217/`, prior summaries and run artifacts. If a full-gate failure requires another path, widen this list with a concrete call site or gate requirement rather than weakening the gate.

## Acceptance checks (machine-checkable)

1. Six exact phase ids; no approval phase; `plan-review` has `onBlock: "retry"`, `retry.max: 3`, blackboard and file mirror.
2. No `{args.issue}`, `br show`, `br status`, `freezeScript`, `freeze.json`, `openspec-freeze`, `FROZEN SPEC`, SHA checks, `valid`/`recordedBy` keys in source flow, saved flow, skill or tests; required `taskText` present in every prompt that needs requirements.
3. `plan-author` contains the four artifact kinds, template instruction, strict validation and `openspec list/new change`; `plan-review` contains strict validation, `taskText` coverage, blockers on failure and PASS agreement with `specFiles`; `work-author` contains `openspec instructions apply`, edit/checkbox ban and defect-as-blocker; `work-review` contains `git diff/status` path baseline and no hash; `final` contains the explicit no-commit/push/br-close/human-approval statement.
4. `openspec validate --all --strict --no-interactive --json` → `summary.totals.failed === 0`.
5. Targeted tests, `npm run test:unit`, `npm run test:integration`, `taskflow verify` (`action: "verify"` on the saved flow), source/saved deep equality and `git diff --check` all exit 0.

## Risks / Trade-offs

- Path-level baseline cannot detect a content-only edit to a file already in `specFiles` → accepted by owner decision; worker ban plus independent evidence review and gates.
- `taskText` can be long → slug derivation is documented and overridable with `openspecSlug`; the planner reports the slug in the agreement.
- Integration tests spawn real `pi` processes → run serially after other runs are terminal; a scheduling failure is not evidence against this change.
- Saved flow is a derived copy → re-save from source, never hand-edit; installed skill equality stays owner-run after commit.
- The launching planner's `FROZEN SPEC` line is provenance of the old flow; implementers must not carry that literal into the new flow, tests or skill.

## Migration Plan

Delete the helper, re-save `agile-focus` to user scope, run the unit and integration gates, and hand commit/push/release sync/issue close to the owner. Existing runs and other issues' changes remain untouched; no data migration is needed.

## Open Questions

None. The issue's short acceptance line says "five phases", but the authoritative owner plan seed says to keep `plan-review`; this change follows the seed with six phases.
