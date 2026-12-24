# Proposal

## Why

Measured over 16 real `agile_focus` runs (run-state files under `.pi/taskflows/runs/agile-focus/`), the two plan phases are the median 32% of leaf wall time — median 542 s absolute, range 13%–62% (one aborted 100% run excluded). For tasks whose acceptance criteria are already explicit in the task text (mechanical fixes, renames, doc edits), the plan stage buys little and costs about nine minutes per leaf. `agile_fast` is that short path — work-author → work-gates → work-review → persist-verdict → final — as a SEPARATE tool, so it can be removed later without touching `agile_focus`.

## What Changes

- New `agile_fast` tool in `extensions/pi-agile/index.ts`: same argument shape as `agile_focus` minus the plan-stage arguments (`taskText` required; `cwd`, `gateCommand`, `openspecSlug` optional); its description states plainly that the plan stage is skipped and that the tool is for tasks whose acceptance criteria are already written into `taskText`.
- New generator `scripts/build-agile-fast-def.mjs` and the committed, generated `docs/plans/taskflow-pilot/agile-fast.json`, derived from the hand-written `docs/plans/taskflow-pilot/agile-focus.json`: drops `plan-author`/`plan-review`, rewires `dependsOn` (work-author loses both plan deps; final loses its plan-review dep) and replaces every `{steps.plan-*}` interpolation. A regenerate-and-compare drift test in the style of `tests/agile-focus-worktree-drift.test.mjs` guards the committed file, so every future prompt-text fix lands in both modes automatically.
- `docs/plans/taskflow-pilot/mvp/scripts/final-summary.mjs` emits an explicit `planReview` skip marker in fast mode (key kept; focus-mode output unchanged); `tests/agile-focus-final-summary.test.mjs` and the three assertions in `tests/external-repo-script-resolution.test.mjs` updated accordingly.
- `extensions/pi-agile/focus-launch.ts` parameterized by flow name + flow-source file so `agile_fast` launches the generated def; the single-writer guard extended to the `agile-fast` flow name; the generated def added to `package.json` `files` so install-root resolution works from an installed package; the saved user-scope copy `~/.pi/agent/taskflows/agile-fast.json` stays in sync through the same documented `taskflow save` path as the existing copy.
- New pin tests for the fast def (no `plan-*` ids, zero `{steps.plan-` occurrences, empty work-author deps, surviving-phase order, byte-identical work-phase text modulo the plan-token replacement).
- A `docs/CAMPAIGN.md` section: when to use `agile_fast` vs `agile_focus`, the measured 32%/542 s, and the risk that dropping plan-review moves design errors into work-review and can cost a whole extra round.
- No change to `agile_focus` itself: defaults, gate command, models and `maxParallel` untouched; the source `agile-focus.json` carries an empty diff.

## Capabilities

### New Capabilities
- `agile-fast-runs`: the plan-less one-task focus path — the `agile_fast` tool surface, the generated flow definition and its single-source contract, the plan-stage skip markers and the `final` JSON skip marker, the launch path and packaged/saved-copy sync, and the documentation of the two modes.

### Modified Capabilities
- `focus-direct-launch`: the single-writer guard requirement extends from the `agile-focus`/`agile-campaign-` prefixes to also cover `agile-fast` runs — the guard function (`focusGuardHit`) is shared by both focus entries, and without the extension a live fast run would not refuse a second launch.

## Impact

- Code: `extensions/pi-agile/index.ts` (tool registration), `extensions/pi-agile/focus-launch.ts` (flow-name parameterization, guard prefixes), `docs/plans/taskflow-pilot/mvp/scripts/final-summary.mjs` (skip marker), new `scripts/build-agile-fast-def.mjs`.
- Generated artifact: `docs/plans/taskflow-pilot/agile-fast.json` (committed; also added to `package.json` `files`).
- Tests: new drift + pin tests; updates to `tests/agile-focus-final-summary.test.mjs`, `tests/external-repo-script-resolution.test.mjs`, `tests/focus-launch.test.mjs` (guard/args); `tests/docs-drift-pin.test.mjs` stays green without edits (all `agile_fast` argument names are already documented in both pinned files).
- Docs: `docs/CAMPAIGN.md` (new section + tool-surface list line).
- Operator-side (outside the repo, not code): the saved user-scope copy `~/.pi/agent/taskflows/agile-fast.json` via `taskflow save` (the documented recipe in `skills/agile-solve/SKILL.md`), and the one-time tool enable via `pi_extension_manager` — new tools are not auto-enabled (AGENTS.md "Tool enablement").
- Untouched: `docs/plans/taskflow-pilot/agile-focus.json` (empty diff is an acceptance item), the campaign path (`campaign.ts`, `agile-focus-worktree.ts`, merge-agent), `agile_focus` defaults.