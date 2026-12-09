# Focus run summary: `pi-agile-openspec-focus-l0is`

Issue: `pi-agile-openspec-focus-l0is` — “Make agile-focus run the OpenSpec cycle”.
Status at handoff: `OPEN`. No commit, push, or `br close` was performed by the flow.

## Approved plan

The accepted plan makes the OpenSpec cycle (`agile-focus-openspec-cycle`) the contract for the existing six-phase `agile-focus` flow. It follows the owner decisions recorded in the issue: change `agile-focus` itself, do not create a separate flow, do not add a human approval phase, and treat the agent freeze as authoritative. The backup at `D:/tmp/agile-focus-backup-20261209_141917/`, `openspec/changes/agile-focus-worktree/`, and other issues’ artifacts are read-only.

Plan steps:

1. Author the OpenSpec change (`proposal.md`, delta spec, `design.md`, `tasks.md`), verify planning is complete and strict validation is green, then record the slug and content SHA.
2. Rewrite the flow prompts: `plan-author` authors and fingerprints the change; `plan-review` validates and freezes it on PASS; `work-author` consumes the frozen spec and may save/verify the flow; `work-review` checks freeze integrity and gates; `final` reports the outcome and owner follow-up.
3. Add the read-only deterministic freeze helper with `sha` and `check` commands.
4. Document the cycle and absolute-path rules in the source skill.
5. Add regression coverage for phase shape, strict validation, freeze handoff, worker edit ban, helper drift detection, source-skill contract, saved/source equality, and the save/verify call site; run targeted tests and `npm run test:unit`.
6. Save and verify the flow, run integration tests, and leave release sync, commit/push, and issue close to the owner.

OpenSpec planning artifacts were created under `openspec/changes/agile-focus-openspec-cycle/`. Their frozen fingerprint is:

- slug: `agile-focus-openspec-cycle`
- SHA-256: `6bd9bcc896823666f51c5e8208a06957d3a92d2b0e63fd90ac3262fabd04a6d9`
- files: `.openspec.yaml`, `design.md`, `proposal.md`, `specs/agile-focus-spec-cycle/spec.md`, `tasks.md`

`openspec status` reported `isPlanningComplete=true`; `openspec validate --all --strict --no-interactive --json` exited 0 with 2 passed and 0 failed. `openspec instructions apply --change agile-focus-openspec-cycle --json` exited 0 with `state: ready` and mapped 15 tasks to worker evidence; task 6.3 is owner-run.

## Implemented diff

The working tree contains the following planned changes:

- Modified: `docs/plans/taskflow-pilot/agile-focus.json` (8 insertions, 7 deletions). Added `args.freezeScript`; rewrote `plan-author`, `plan-review`, `work-author`, `work-review`, and `final`; added `edit` to `plan-author.tools` and `taskflow` to `work-author.tools`.
- Modified: `skills/agile-solve/SKILL.md` (41 insertions, 3 deletions). Documented the OpenSpec author/reviewer/freeze/apply cycle, artifact id `specs`, agent-only freeze, no human approval, `freezeScript`, in-flow save/verify, absolute `issueCwd`/`blockerDir`/`gateCommand`, and owner-run release sync; removed the stale `D:/tmp/agile-focus-blockers/...` wording.
- New: `docs/plans/taskflow-pilot/openspec-freeze.mjs` — read-only SHA-256 fingerprint helper for all files in a change, with sorted raw-byte hashing, symlink and unsafe-slug rejection, and `check --expected`/`check --freeze` drift reporting.
- New: `tests/agile-focus-openspec.test.mjs` — 10 tests pinning phase shape, OpenSpec authoring, strict validation in both reviews, freeze handoff, worker edit ban, reviewer SHA checks, helper determinism/drift, source-skill contract, saved/source equality, and save/verify call sites.
- New OpenSpec artifacts: `openspec/changes/agile-focus-openspec-cycle/.openspec.yaml`, `design.md`, `proposal.md`, `specs/agile-focus-spec-cycle/spec.md`, `tasks.md`.

`git diff --check` exited 0. `git status --porcelain --untracked-files=all` showed only files in the planned scope.

## Verification commands and results

| Command | Result |
|---|---|
| `node docs/plans/taskflow-pilot/openspec-freeze.mjs sha --repo D:/Documents/Repositories/pi-agile --slug agile-focus-openspec-cycle` | `sha256=6bd9bcc896823666f51c5e8208a06957d3a92d2b0e63fd90ac3262fabd04a6d9` |
| `node docs/plans/taskflow-pilot/openspec-freeze.mjs check --repo D:/Documents/Repositories/pi-agile --slug agile-focus-openspec-cycle --expected 6bd9bcc896823666f51c5e8208a06957d3a92d2b0e63fd90ac3262fabd04a6d9` | `exit=0`, `ok=true`, `drift=[]` |
| targeted contract tests | `exit=0`, 15 pass, 0 fail |
| `npm run test:unit` | `exit=0`, 705 pass, 0 fail, `duration_ms=150679.7456` |
| `npm run test:integration` | `exit=0`, 4 pass, 0 fail |
| `openspec validate --all --strict --no-interactive --json` | `exit=0`, 2 passed, 0 failed |
| `openspec status --change agile-focus-openspec-cycle --json` | `isPlanningComplete=true` |
| `openspec instructions apply --change agile-focus-openspec-cycle --json` | `exit=0`, `state=ready`, 15 tasks mapped to evidence; 6.3 owner-run |
| `git -C D:/Documents/Repositories/pi-agile diff --name-only -- openspec/changes/agile-focus-openspec-cycle/` plus `git -C D:/Documents/Repositories/pi-agile status --porcelain --untracked-files=all -- openspec/changes/agile-focus-openspec-cycle/` | No modified or added path outside `freeze.files`; `agile-focus-worktree` status empty |
| `git diff --check` | `exit=0` |
| saved/source flow comparison and `verifyTaskflow` | Saved flow deep-equal to source; 0 issues for both source and saved flow |

The flow SHA was recomputed after implementation and matched the pre-work value. The review also confirmed no pre-existing blockers: `ctx_read('work-blockers')` was `null` and `work.json` did not exist.

## Review verdicts

### Plan review: PASS

`verdict: pass`, `blockers: []`.

Minors:

- Plan §2 Step 1.4 / Step 8 test 2 did not pin artifact id `specs` for `openspec instructions <artifact>`; a prior measured run showed `spec` exits 1 with valid artifacts `proposal`, `specs`, `design`, `tasks`. The implemented flow now specifies `specs`.
- Plan §2 Step 9 did not explicitly list the stale blocker-path wording at source-skill line 67 in cleanup scope. The implemented skill edit removes that wording.
- Plan §2 Step 5.3 said “plus untracked check” without naming the command; the flow now names `git -C {args.issueCwd} status --porcelain --untracked-files=all -- openspec/changes/<slug>/`.
- No taskflow `ctx_write` tool was exposed in the review harness; the finding was cleared by writing `.pi/taskflows/runs/ctx/agile-focus-mxftkazz-8a6d57/findings/plan-review.json` with `plan-blockers: []`.

### Work review: PASS

`verdict: pass`, `blockers: []`.

Minors:

- The installed skill copy is stale by design; the owner must run release sync after commit.
- Task 6.1 used taskflow-core `saveFlow`/`verifyTaskflow` because no `taskflow` tool existed in that session; saved/source equality and zero verify issues were independently confirmed.
- The interpolated work-review prompt predates the source-flow rewrite; freeze checks were run independently.

Both reviews also recorded `checks` covering pre-existing blocker state, freeze SHA equality, strict validation, targeted/full tests, integration tests, apply readiness, saved/source equality, `verifyTaskflow`, gate-clean diff/status, and the absence of commit/push/issue close.

## Remaining integration steps (owner-run)

1. Review the focused diff.
2. Commit the planned files with a conventional commit message.
3. Push the commit.
4. Run `release.ps1 -Sync -SkipTests`; layer 4 proves installed/source skill equality (6/6 for pi-agile is the expected release check outcome).
5. Close `pi-agile-openspec-focus-l0is` after the above steps succeed.

The flow itself performed none of these actions: no commit, no push, and no issue close.
