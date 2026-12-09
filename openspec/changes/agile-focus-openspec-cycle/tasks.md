# Tasks

## 1. OpenSpec continuation artifacts

- [ ] 1.1 Continue `openspec/changes/agile-focus-openspec-cycle/`: update `proposal.md`, `design.md`, `specs/agile-focus-spec-cycle/spec.md` and `tasks.md` for the text-only, no-freeze six-phase contract; verify with `openspec status --change agile-focus-openspec-cycle --json` and `openspec validate --all --strict --no-interactive --json` (0 failures).

## 2. Base flow arguments and six prompts

- [ ] 2.1 In `docs/plans/taskflow-pilot/agile-focus.json`, delete `args.issue` and `args.freezeScript`, add required `args.taskText`, redefine `args.issueCwd` as the absolute target-repository cwd, and make `args.openspecSlug` derive from `taskText` when empty; verify that no argument definition contains an issue-tracker read and that `validateInvocationArgs` accepts the new table via `tests/agile-focus-worktree-contract.test.mjs`.
- [ ] 2.2 Rewrite `plan-author.task` to author or continue one OpenSpec change from `{args.taskText}`, use `openspec list/new change` and `openspec instructions proposal|specs|design|tasks`, run strict validation, report files/checks, fix only `plan-blockers`, and write no product code; verify that the prompt contains all four artifact kinds, `openspec validate --all --strict` and `{args.blockerDir}/plan.json`.
- [ ] 2.3 Rewrite `plan-review.task` as the retained adversarial gate: strict validation, coverage against `{args.taskText}`, structured blockers on the blackboard and in `plan.json` on BLOCK, PASS agreement via `ctx_write('plan-agreement', ...)` with `verdict`, `blockers: []`, `slug` and `specFiles` only; verify that `onBlock: "retry"`, `retry.max: 3`, the reviewer `expect` contract and `minors`/`checks` wording are unchanged and no hash is mentioned.
- [ ] 2.4 Rewrite `work-author.task` to require the PASS agreement, run `openspec instructions apply --change <slug> --json`, implement tasks without writing under `openspec/changes/<slug>/` or ticking `tasks.md` checkboxes, and report spec defects as blockers; verify that the prompt names the edit ban, defect-as-blocker rule, `{args.gateCommand}` and the exact `taskflow` save/verify calls with `{args.flowSource}`.
- [ ] 2.5 Rewrite `work-review.task` to read `{args.taskText}` and the change directly, map every task to evidence, independently run `{args.gateCommand}` and strict validation, use `git -C {args.issueCwd} diff --name-only -- openspec/changes/<slug>/` plus `git -C {args.issueCwd} status --porcelain --untracked-files=all -- openspec/changes/<slug>/` against the `specFiles` baseline, and block on an unexpected path; verify that no SHA, freeze key or `openspec-freeze` literal remains.
- [ ] 2.6 Rewrite `final.task` to report slug, agreement, both validations, both verdicts and exact commands/numbers, and state explicitly that no commit, push, `br close` or human approval was performed and that the parent handles them; verify with the contract test that all six phase ids and the no-approval statement hold.
- [ ] 2.7 Keep `work-gates` (`git -C {args.issueCwd} diff --check`), phase order, sessions, `shareContext`, tools whitelist, timeout and budget unchanged; verify with `node --test "tests/agile-focus-contract.test.mjs"` that the path and output contracts stay green.

## 3. Remove freeze machinery

- [ ] 3.1 Delete `docs/plans/taskflow-pilot/openspec-freeze.mjs`; verify it is absent and that no source flow, saved flow, skill or test references it, `FROZEN SPEC`, `sha256` checks, `valid`/`recordedBy` fields or freeze blackboard keys.

## 4. Contract tests and worktree argument adaptation

- [ ] 4.1 Rewrite `tests/agile-focus-openspec.test.mjs` with named tests for six phases, no approval phase, absent `args.issue`/`br show`/br-status flow steps, required `taskText`, strict validation in both review phases, plan-review blockers plus PASS agreement with `specFiles`, work-author apply/edit-ban/defect-as-blocker, work-review git path baseline without hashes, final no-commit/push/br-close/human-approval statement, skill text-only wrapper docs, and saved/source equality; assemble banned literals from fragments so the scan corpus stays self-consistent; verify with `node --test "tests/agile-focus-openspec.test.mjs"`.
- [ ] 4.2 Update `docs/plans/taskflow-pilot/agile-focus-worktree.ts` so its nested `agile-focus` `with` passes `taskText` from its own wrapper arg, drops `issue` and `freezeScript` from the base binding, and keeps its outer br/worktree phases unchanged; verify with `taskflow verify` and `verifyTaskflow` that all nested refs bind.
- [ ] 4.3 Update `tests/agile-focus-worktree-contract.test.mjs` argument tables and sample input to the new base table, and replace the source-vs-HEAD equality assertion with one that checks the edited source flow parses and verifies; verify with `node --test "tests/agile-focus-worktree-contract.test.mjs"` that nested strict interpolation and all nine worktree phases still hold.

## 5. Source skill

- [ ] 5.1 Update `skills/agile-solve/SKILL.md` focus section to document the text-only contract (caller/wrapper converts br/bd to `taskText`; flow never touches br; `br close` stays with parent), planner/reviewer agreement replacing freeze, six phases, `plan-review` blockers and agreement, work-author apply rules, work-review git path baseline, preserved absolute `issueCwd`/`blockerDir`/`gateCommand` and caller-side pre-launch blocker reset, `taskflow` save/verify and owner-run release sync; verify with the source-skill assertions in `tests/agile-focus-openspec.test.mjs`.

## 6. Saved flow and full gates

- [ ] 6.1 Re-save `agile-focus` from `docs/plans/taskflow-pilot/agile-focus.json` to user scope with `taskflow({ action: "save", name: "agile-focus", defineFile: "{args.flowSource}", scope: "user" })` and run `taskflow({ action: "verify", name: "agile-focus" })`; verify deep equality of saved/source JSON and zero verify issues.
- [ ] 6.2 Run `cd /d/Documents/Repositories/pi-agile && npm run test:unit`, then `cd /d/Documents/Repositories/pi-agile && npm run test:integration` serially, `openspec validate --all --strict --no-interactive --json`, `taskflow verify`, and `git -C D:/Documents/Repositories/pi-agile diff --check`; verify all exit 0 and record pass/fail numbers.
- [ ] 6.3 Confirm `git status --short` contains only the planned source, test, skill, saved-flow and OpenSpec changes, with no commit, push or issue close and with the backup and active worktree run untouched.

## Workflow follow-up

- Owner reviews, commits, pushes, runs `release.ps1 -Sync`, verifies layer 4 and closes the issue; the flow performs none of these actions.
