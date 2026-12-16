# Proposal

## Why

A blocked `work-review` costs 40-70 minutes per leaf because the gate's `onBlock: "retry"` re-dispatches `work-author` with the identical static task and no blocker text, so the worker re-produces the tree it was just told to change until `retry.max` exhausts and kills the leaf (observed `awxt.5`/`.3`, run `mxp7zmcw`). The blocker text already exists on disk: `work-review` writes its verdict object to `{args.issueCwd}/.taskflow-mvp/gate-verdict.json` in-turn on **both** outcomes (artifact-first, so it survives an unparsed stdout and the engine's `gateBlocked` latch that skips `persist-verdict`), but no phase prompt ever tells the worker to read it. The plan side already solved this (`plan-author` reads `ctx_read('plan-blockers')` + `{args.blockerDir}/plan.json`); the work side needs the same pattern extended to the persisted verdict.

The same def file carries two further owner-directed changes so it never has two parallel writers: an explicit idle watchdog on the agent phases (`idleTimeout: 1500000`, 25 minutes) and replacing the 11-30 minute `final` summary **agent** with a **script** phase.

## What Changes

- **Retry feedback (core).** The `work-author` task wording instructs that, before implementing, it reads `{args.issueCwd}/.taskflow-mvp/gate-verdict.json`; when that artifact carries `verdict: "block"`, its `blockers` are the fix list for this dispatch and the worker repairs exactly those, instead of re-running the whole plan. The existing blocker-mirror handoff (`ctx_read('work-blockers')`, `{args.blockerDir}/work.json`) stays as the fallback.
- **Idle watchdog (`pi-agile-3a6b`).** `idleTimeout: 1500000` is set on `plan-author`, `plan-review`, `work-author` and `work-review` in `docs/plans/taskflow-pilot/agile-focus.json`. Verified against the vendored fork: `taskflow-core` 1.0.0 accepts it on agent-running types (`schema.js:273`, agent **and** gate), resolves it per phase (`runtime.js:1418` `resolveIdleTimeoutMs` → `:1465`) and arms the stall kill (`runner-core.js:493` → `:603`). A `validateTaskflow` + `verifyTaskflow` probe with the value on all four phases returns `ok: true, issues: []`.
- **Final summary becomes a script (`pi-agile-1zir`).** The `final` phase changes from `type: "agent"` (`doc-writer`) to `type: "script"`, keeping `final: true`, `optional: true` and its `dependsOn`. Its printed output must still carry the fields the downstream consumer reads (see Impact), so the merge stage's evidence does not degrade.
- **Tests.** A new pin test file asserts (1) the `work-author` task contains the gate-verdict read instruction, and (2) a fixture-simulated blocked-review re-dispatch shows the worker consuming exactly the artifact's blockers. Existing pins that encode the five-prompt-phase shape and the `final` task text are updated in the same pass.

## Capabilities

### New Capabilities

None — all three changes modify existing capabilities.

### Modified Capabilities

- `agile-focus-spec-cycle`: ADDED the blocked-review re-dispatch feedback requirement and the per-phase idle-watchdog requirement; MODIFIED "Owner boundaries and portable saved flow" so the `final` phase's boundaries statement is carried by the script phase's printed output instead of an agent prompt.

## Impact

- `docs/plans/taskflow-pilot/agile-focus.json` — the only def file changed. Call sites: the `work-author` phase `task` (blocker-handoff paragraph, currently ending "…NEVER stop because blockers are absent."), the four agent-phase objects (new `idleTimeout` key), and the `final` phase object (`type`/`task`/`run`).
- New pin/fixture test under `tests/` plus updates to the pins that encode the current shape: `tests/agile-focus-openspec.test.mjs` (`:71` `final===true` survives; `:89` "`br close` wording only in final" loop; `:206-216` final-task assertions; `:228` prompt-bearing set of five) and `tests/agile-focus-worktree-launch.test.mjs:224` (`final.task` negative statement). `tests/agile-focus-work-review-artifact.test.mjs` (artifact path + phase order) and `tests/agile-focus-worktree-contract.test.mjs:207` (`final.dependsOn`) must stay green unchanged.
- New summary script for the `final` phase, proposed home `docs/plans/taskflow-pilot/mvp/scripts/final-summary.mjs` reached through the existing `phase-runner.mjs` adapter (which dispatches by filename, so no registry edit is needed) and the same `{args.issueCwd}/docs/...` binding style `persist-verdict` already uses. The exact mechanism is an implementation choice; the contract is the printed output.
- **Premise correction (verified, not assumed).** The scope note says the final summary's "prose output is not consumed downstream". It is: `docs/plans/taskflow-pilot/agile-focus-worktree.ts:148` interpolates `{steps.focus.output}` into the merge-agent task, and a `flow` phase's output is the nested run's `finalOutput` (`taskflow-core runtime.js:3110`), which `resolveFinalOutput` takes from the phase marked `final: true` (`final-output.js:35`). `openspec/specs/isolated-focus-runs` "Stage verdict consumed" likewise names the final report as the merge phase's authoritative evidence. The conversion is therefore specified as *output-preserving*: the script's printed line must carry both review verdicts, the slug, blocker counts, the changed-file list, the gate status and the existing "no commit, push, `br close` or human approval" negative statement. No delta to `isolated-focus-runs` is needed because that boundary contract is preserved.
- **Known gate consequence (verified, not assumed).** `tests/agile-focus-openspec.test.mjs:285` deep-compares the source def with the saved user-scope copy `~/.pi/agent/taskflows/agile-focus.json` (currently byte-identical, 28539 bytes). Any edit to the source reddens that single pin until the copy is re-saved, and the worker cannot re-save it: `taskflow` is absent from `work-author.tools` (pinned at `tests/agile-focus-openspec.test.mjs:173`) and the prompt forbids calling it ("the orchestrator syncs the user-scope flow copy … after merge"). The leaf gate therefore expects **exactly one** named failure, proven to be that pin and to affect only the edited keys. Precedent for treating it as an operator step: `docs/plans/taskflow-pilot/FOCUS-BLOCKED-AFTER-GREEN-SUMMARY.md:66`.
- **Known hazard, left open (see Open questions).** A reused leaf worktree can carry the previous run's `gate-verdict.json`: `preflight.mjs:420-430` clears only `diff*`/`blockers*`/`review*` under `.taskflow-mvp`, and a dirty tree is reused as-is.
- Out of scope: `extensions/pi-agile/*`, `docs/plans/taskflow-pilot/agile-focus-worktree.ts`, `vendor/`, `.beads/`, the taskflow fork, `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`, and the saved user-scope copy `~/.pi/agent/taskflows/agile-focus.json` (derived; refreshed by owner-run `taskflow save` / `release.ps1 -Sync`, never hand-edited).
- Gate: `npm run test:unit`. Conventional commit, push, `br close` and the post-merge `release.ps1 -Sync` stay owner/orchestrator steps.

## Open questions (deliberately deferred to implementation/review)

1. **Stale verdict across runs.** Should a *new* run of the same issue be allowed to read the previous run's `block` verdict? Cheapest mitigations: add `gate-verdict.json` to the `preflight.mjs` reuse-cleanup list (a second product file, not in the approved direction), or have the caller's pre-launch reset remove it alongside the blocker mirrors. Left to the reviewer/owner; the wording requirement itself is unaffected.
2. **Which script mechanism** the `final` phase uses (new `mvp/scripts/*.mjs` through `phase-runner.mjs` vs an inline array-form command), and whether its output is one physical line or one compact block.
3. **Whether `plan-author` should get the same artifact read** for symmetry, or whether the plan side's existing `plan-blockers` mirror is sufficient.
4. **Who refreshes the saved user-scope copy** so the equality pin goes green: owner-run `taskflow save` / `release.ps1 -Sync` after merge (the contract as written), or an owner-approved verbatim copy inside the leaf. The plan does not decide this; it only requires the failure to be named, isolated and attributed.