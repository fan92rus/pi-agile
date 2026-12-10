# Tasks

## 1. Planning artifacts (spec-driven schema, slug dogfood-k2eg-10)

- [x] 1.1 Create the OpenSpec change with `openspec new change dogfood-k2eg-10 --schema spec-driven --json` from the worktree root; verify with `openspec list --json` listing the change.
- [x] 1.2 Author `proposal.md`, `specs/taskflow-pilot-evidence/spec.md`, `design.md`, `tasks.md` from the `openspec instructions <artifact> --change dogfood-k2eg-10 --json` templates; verify with `openspec validate --all --strict --no-interactive --json` exiting 0.

## 2. Evidence note (implementation phase)

- [x] 2.1 Create `docs/plans/taskflow-pilot/dogfood-k2eg-10.md` (<= 20 lines) stating the three required facts: disposable br issue `pi-agile-6rkv` processed in the isolated worktree `dogfood-k2eg.10`, full unit gate `npm run test:unit` passed there, result merged by a two-parent commit; verify file exists, `wc -l` <= 20, and all three statements are present.
- [x] 2.2 Run the full gate `npm run test:unit` with a 600 s timeout; verify exit code 0.
- [x] 2.3 Run `openspec validate --all --strict --no-interactive --json`; verify exit code 0.
- [x] 2.4 Verify scope preservation: `git status --porcelain` lists only `docs/plans/taskflow-pilot/dogfood-k2eg-10.md` and `openspec/changes/dogfood-k2eg-10/`; HEAD unchanged; no commit, push, or br close happened inside the nested flow.

## Workflow follow-up

- Review the change with a fresh reviewer per the plan-loop protocol before implementation proceeds.
- The outer phases (not the nested flow) commit the note, land the two-parent merge commit, and close br issue `pi-agile-6rkv`.