# Proposal

## Why

The deterministic pre-merge gate of the isolated worktree run only executes `git diff --check` (whitespace), so a red full suite is discovered first by the post-merge gate — after the merge has already landed — forcing an expensive re-dispatch. The full gate command must run in the leaf worktree before the merge path, and a red result must block the merge.

## State (re-dispatch, 2026-12-15)

The implementation of this change already landed on this branch's history: commit `8cd6dbb` (feat(flow): add worktree-gate pre-merge phase to worktree focus flow), merged via `0007945` into `tf-epic/pi-agile-awxt`. The two gate reds at that integration (`tests/agile-focus-openspec.test.mjs` saved==source and `tests/agile-focus-work-review-artifact.test.mjs` ctx pin) were proven pre-existing at the time and were fixed by sibling leaves afterwards — both are green now. Measured on the current tree (planner): `npm run test:unit` → 889 tests / 887 pass / 0 fail / 2 skipped, exit 0; `node --test tests/agile-focus-worktree-gate.test.mjs` → 9/9 pass, exit 0. This dispatch is therefore verification-only: re-run the acceptance commands, prove each acceptance item on the current tree, and repair any discovered gap minimally — no new product code is expected. Remaining owner-run item (outside leaf scope): the saved user-scope copy `~/.pi/agent/taskflows/agile-focus-worktree.json` still holds the nine-phase def — it is a derived copy, regenerated via `release.ps1 -Sync` / the launch-recipe step, never hand-edited.

## What Changes

- Add a deterministic `worktree-gate` script phase to the outer `agile-focus-worktree` definition, between `focus` and `merge-agent`, that runs the launch-bound full gate command in the worktree under an explicit timeout, writes the full command output to a log file in the worktree, and records status plus pass/fail counts in a run artifact. The phase is non-optional: a red gate aborts the run before `merge-agent` and `focus-merge`, and the existing failure hook keeps the worktree and gate log for diagnosis.
- Bind the gate output (pass/fail numbers) into the pre-merge decision input (the merge-agent task) and adjust the merge-agent prompt sentence that says the gate command runs later, so the decision is made with the worktree gate result in view.
- Add pins: definition-shape pins (gate phase between `focus` and `merge-agent`, worktree cwd, explicit timeout, gate-command binding, non-optional) and script-behavior pins (red fixture gate command exits non-zero with log + failure artifact; green fixture exits 0 with parsed counts). Update the existing phase-order/cwd/chain pins and the phase-chain lines in the three documents pinned against the builder.
- Keep the merge-time gate unchanged: `post-merge-gate` remains the authoritative post-merge check with its existing SHA-bound skip/retry/lock contract. The nested `agile-focus` base flow stays untouched.

## Constraints and placement (recorded deviation)

The task text names the nested flow's `work-gates` phase, but that phase is defined only in `docs/plans/taskflow-pilot/agile-focus.json`, which this change is forbidden to touch (owned by another leaf of the pipeline-hardening wave). Its `run` is a literal `git diff --check` with no phase-runner indirection that could be rewired from an editable file. The blocking pre-merge gate is therefore realized in the editable surface — the outer worktree def builder plus a new phase-runner script — and the nested `work-gates`/`work-review` phases (including the work-review `DIFF GATE` input) stay owned by the `agile-focus.json` leaf, unchanged. The acceptance criterion (a pin proving a failing worktree gate blocks the merge path before `focus-merge`) is fully satisfied by the outer-flow placement.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `isolated-focus-runs`: adds the pre-merge worktree-gate requirements — the full gate command runs in the worktree after focus and before the merge decision; a red gate blocks the merge path before `focus-merge`; gate numbers reach the decision input and run artifacts; the merge-time gate and the nested base flow remain unchanged.

## Call-site bindings (re-verified against the current tree)

- **Pre-merge gate phase**: inserted into the `buildAgileFocusWorktreeDef` chain between the `focus` phase (`docs/plans/taskflow-pilot/agile-focus-worktree.ts:99`) and `merge-agent` (`:128`); phases array at `:89`, linear dependency chaining via `.map` at `:207-209`. Gate command source: `gateCommand` arg `agile-focus-worktree.ts:77` (nested-flow binding `:106`, gate-phase binding `:125`, post-merge binding `:169`), baked from the campaign `testCommand` at `extensions/pi-agile/campaign.ts:252,271`. Runs through the phase-runner adapter (`docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs:28` imports `<phase>.mjs` by name; the new phase stays OUT of `BASE_REPO_PHASES` `:40` — the gate runs inside the leaf worktree and takes no merge lock).
- **Blocking semantics**: a script phase failure aborts the run unless the phase is `optional` (`node_modules/taskflow-core/dist/schema.js:346`: "If true, a failure does not abort the run", default false) — the gate phase must be non-optional. Downstream `focus-merge` (`agile-focus-worktree.ts:150`) and `post-merge-gate` (`:161`) sit after it in the chain; the `onFail` hook (`:216-229`) runs cleanup with `TF_MVP_KEEP_WORKTREE=1`, retaining worktree + gate log. Pins to update: `tests/agile-focus-worktree-contract.test.mjs:45` (EXPECTED_IDS), `:64` (cwd split — the gate joins `WORKTREE_CWD_IDS`), `:81` (serialized def must not contain base-flow phase ids — the new id must NOT be `work-gates`), `:104` (script-phase list).
- **Numbers into decision inputs and artifacts**: the merge-agent task text (`agile-focus-worktree.ts:148`) carries `{steps.worktree-gate.output}` (it also consumes `{steps.focus.output}`); artifact/log at `<worktree>/.taskflow-mvp/worktree-gate.{log,json}` mirroring `post-merge-gate.mjs:109,139,170`; the report phase (`:191`) runs before cleanup (`:200`) so the artifact stays readable (`report.mjs` artifact reader).
- **Merge-time gate + base flow unchanged**: `post-merge-gate.mjs` untouched — SHA-bound contract at `:45` (rejects worktree cwd), `:118/:128` (parseCommand + suiteEnv spawn), `:29` (timeout default 1_500_000), spec `openspec/specs/isolated-focus-runs/spec.md:173`. Nested flow untouched: `work-gates` phase (`docs/plans/taskflow-pilot/agile-focus.json:165-178`, literal `git diff --check`, `optional:true` at `:175`) and the work-review `DIFF GATE` input (`:236`) stay owned by the `agile-focus.json` leaf. Pins that must stay green: `tests/agile-focus-openspec.test.mjs:66` (work-gates run pin), `:285` (saved==source content equality), `tests/agile-focus-worktree-launch.test.mjs:216-221` (seven-phase base flow).
- **Command/env reuse**: the gate script reuses `lib/test-command.mjs` `parseCommand` + `lib/suite-env.mjs` `suiteEnv` — the same pair `post-merge-gate.mjs:13-14` uses (project rule: one command parser; suite env stripped of `TF_MVP_*`/`TASKFLOW_*`/`PI_TASKFLOW_*`). Missing-command fail-safe precedent: `post-merge-gate.mjs:37-42`.
- **Docs ripple**: the phase chain documented in `docs/plans/taskflow-pilot/agile-focus-worktree.md`, `docs/CAMPAIGN.md`, `skills/agile-solve/SKILL.md` must equal the builder's ids — pinned by `tests/agile-focus-worktree-docs.test.mjs:44`; arg lists stay unchanged (no new args).

## Impact

- Files: `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (new phase + merge-agent prompt line), new `docs/plans/taskflow-pilot/mvp/scripts/worktree-gate.mjs` (reuses `lib/test-command.mjs` parseCommand and `lib/suite-env.mjs` suiteEnv — the same command/env contract as `post-merge-gate.mjs`), `tests/agile-focus-worktree-contract.test.mjs` (phase list, script-phase list, cwd split, chain pins), a new pin test file for the gate, and the phase-chain lines in `docs/plans/taskflow-pilot/agile-focus-worktree.md`, `docs/CAMPAIGN.md`, `skills/agile-solve/SKILL.md` (the docs pin test requires the documented chain to equal the builder's ids).
- Unchanged: `docs/plans/taskflow-pilot/agile-focus.json`, `extensions/pi-agile/index.ts`, `vendor/`, `.beads/`, `post-merge-gate.mjs`, the `phase-runner.mjs` lock set (the gate runs inside the leaf worktree, so it takes no merge lock), and the campaign argument table (no new args — `gateCommand` is already launch-bound and baked by `campaign.ts`).
- The engine still performs the merge and issue closure itself; this change adds no tracker, commit, push, or br operations.