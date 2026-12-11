# Focus run summary: `pi-agile-hspo`

Issue: `pi-agile-hspo` — document the isolated-worktree launch recipe for the `agile-focus` flow.
Status at handoff: `OPEN`. The flow performed **no commit, no push, no `br close`, and no human
approval** — those steps belong to the parent/orchestrator and the owner.

## Accepted plan and OpenSpec change

- OpenSpec slug: `agile-focus-worktree-docs`
- Change directory: `openspec/changes/agile-focus-worktree-docs/` — `.openspec.yaml` (CLI-created),
  `proposal.md`, `design.md`, `tasks.md`, `specs/worktree-launch-recipe/spec.md`
- Planner/reviewer agreement: **valid** — `verdict: pass`, `blockers: []`, slug
  `agile-focus-worktree-docs`, 5 spec files; blackboard and `plan.json` agree on the file set.

Both strict-validation runs passed (plan review and work review each ran them independently):

- `openspec validate --all --strict --no-interactive --json` → `exit=0`; changes: 5 items,
  5 passed, 0 failed (plan's 5/5 claim confirmed).
- `openspec status --change agile-focus-worktree-docs --json` → `exit=0`, `isPlanningComplete=true`;
  proposal/specs/design/tasks all `done`.
- `openspec instructions apply --change agile-focus-worktree-docs --json` → `exit=0`,
  `state=ready`, 7 tasks; the work review mapped all 7 to evidence.

`openspec/specs/` is empty (only `.gitkeep`), so there is no MODIFIED baseline; the in-progress
change owns `isolated-focus-runs` + `agile-run-orchestration` deltas, keeping the new
`worktree-launch-recipe` capability disjoint.

## Taskflow save/verify results

The worker performed **no save/verify call** — the `taskflow` tool was absent from its session and
the user-scope store is read-only per plan D1; the work doc therefore carries the
`blocked-on-taskflow-r0p` marking. The saved store at `~/.pi/agent/taskflows/agile-focus-worktree.json`
predates this run. The work review reconstructed the input from baked fields (issue `pi-agile-hspo`,
`repoCwd` = pi-agile checkout, `worktreeCwd` = hspo-docs worktree, `mergeModel` =
`vllm-router/qwen4-35b-a3b`, `push: false`) and verified:

- Deep compare, saved store vs builder output built from the checkout that built it:
  **0 differing key paths**.
- `verifyTaskflow(saved)` → `{"ok": true, "issues": []}`; `verifyTaskflow(both rebuilds)` →
  `{"ok": true, "issues": []}`.
- Builder file byte-identical across both checkouts (`diff` empty); base `agile-focus.json`
  identical modulo EOL (CRLF vs LF), content equal.
- `~/.pi/agent/taskflows/agile-focus-worktree.bak-hspo.json` is byte-identical to the current store
  (previous round's backup snapshotted already-up-to-date content); harmless, recovery trivial.

Minor (work review): the saved store bakes the phase-runner path from the pi-agile checkout
(`phases[*].run[1]`, `hooks.onFail[0].run[1]`) — a checkout-path artifact of the earlier saving
round, not content drift.

## Implemented diff

Working tree scope, exactly as pinned by the issue (`Files: docs/plans/taskflow-pilot/agile-focus-worktree.md only`):

- `docs/plans/taskflow-pilot/agile-focus-worktree.md` — **30 insertions, 7 deletions**
  (confirmed locally via `git diff --stat`).
- `git diff --cached` empty. `git status --porcelain` additionally shows the untracked change
  directory `openspec/changes/agile-focus-worktree-docs/` (informational).

The doc edits implement tasks 1.1–1.4: the literal-absolute-cwd contract (exact validator string
`Phase '<id>': cwd argument '<arg>' must be declared with type 'relative-path'`, verbatim from
taskflow-core `dist/schema.js:1005`), the `blocked-on-taskflow-r0p` marking with `.bak` + atomic
rename + `action:list` + launch smoke guidance, the replaced `mergeModel` check (433-entry
truncation, `models.json`, `model-filter`, `vllm-router/qwen4-35b-a3b`), and preserved pins
(chain string, one plain-text arg-list block of 11 keys, `TF_MVP_PUSH=0/1`,
`TF_MVP_KEEP_WORKTREE=1`, `60000`, no `D:/tmp`, no stale RU scope statement).

## Verification commands and results

| Command | Result |
|---|---|
| `node --test tests/agile-focus-worktree-contract.test.mjs` | `exit=0`, tests 13 / pass 13 / fail 0 (both reviewers) |
| `node --test tests/agile-focus-worktree-docs.test.mjs` | `exit=0`, tests 5 / pass 5 / fail 0 (reads the live doc, pins against builder output; both reviewers) |
| `openspec validate --all --strict --no-interactive --json` | `exit=0`, changes 5 items / 5 passed / 0 failed (both reviewers) |
| `openspec status --change agile-focus-worktree-docs --json` | `exit=0`, `isPlanningComplete=true`, all artifacts `done` |
| `openspec instructions apply --change agile-focus-worktree-docs --json` | `exit=0`, `state=ready`, 7 tasks, all mapped to evidence |
| Saved-vs-source deep compare + `verifyTaskflow` | 0 differing key paths; `{"ok":true,"issues":[]}` on saved store and both rebuilds |
| `git diff --name-only` / `git diff --stat` | Only `docs/plans/taskflow-pilot/agile-focus-worktree.md`, +30/−7; staged diff empty |
| `wc -l docs/plans/taskflow-pilot/agile-focus-worktree.md` | 123 lines, matches plan; contains the step-2 verify+save block and the `subagent({action:models})` prerequisite line |
| `br show pi-agile-hspo` | `OPEN`; single-file scope matches; 9× rejections, incident `pi-agile-2nqh` cited |

## Review verdicts

### Plan review: PASS

`verdict: pass`, `blockers: []`. Review was run from scratch (no prior `plan-blockers` state).

Minors:

- Error-string fidelity: the pinned wording is the unquoted paraphrase; the verbatim validator
  message quotes `'relative-path'` and interpolates names (`taskflow-core dist/schema.js:1005`,
  fork `src/schema.ts:1317`). Task 1.1 mandates the exact pinned string so the acceptance grep
  passes; recommend the implementer also quote the verbatim output for searchability. (Implemented:
  the doc carries the verbatim message.)
- Wording fidelity: no literal `model-filter` key exists in the installed pi build; pi settings
  docs document `enabledModels` (`settings.md:18`) as the model-pattern allowlist. Requirement
  mandated the wording, plan pins it by grep — fidelity note, not a gate risk.
- The `subagent({action:models})` truncation claim (433+ entries, misses custom providers) comes
  from incident `pi-agile-2nqh` and was not independently re-verified against the live registry;
  documented as required.

### Work review: PASS

`verdict: pass`, `blockers: []`. Review was run from scratch (no prior `work-blockers` state);
independently reran tests, strict validation, status, apply readiness, saved-vs-source compare,
`verifyTaskflow`, and diff/status checks.

Minors:

- Saved store bakes the pi-agile checkout paths (checkout-path artifact, see above).
- The `settings.json model-filter allowlist` wording is not a literal pi config key; the doc adds
  the `enabledModels` fidelity note. Carried minor from the plan review; requirement mandated the
  wording, so no gate risk.
- `agile-focus-worktree.bak-hspo.json` is byte-identical to the current store — harmless.

## Remaining owner steps

1. Review the focused diff and the change directory.
2. Commit the planned files with a conventional commit message.
3. Push the commit (and sync/push `.beads/` per the session protocol).
4. Run the release sync (`.\release.ps1 -Sync` check-only first if desired) per `docs/RELEASE.md`.
5. Close `pi-agile-hspo` with a verdict summary after the above succeed.

The flow itself performed none of these actions: no commit, no push, no `br close`, and no human
approval. The parent/orchestrator handles those steps.