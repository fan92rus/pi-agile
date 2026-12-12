# Proposal

## Why

`agile_run` only exposes `epic`: an operator who wants to run one br task through the isolated worktree cycle has to invent a throw-away epic around it. `buildCampaignDef` already has a `tasks` branch (it selects one leaf per id, skips non-leaves, routes closed ids to the closed set and merges to master with no epic branch), so the missing piece is the public launch input, not a new engine.

## What Changes

- `agile_run` gains an optional `tasks` array of br issue ids beside `epic`; exactly one of the two must be provided (the builder's own contract).
- A tasks-mode launch routes straight through the existing `buildCampaignDef` tasks branch: one worktree-backed leaf per id, no epic branch/lock, no `epic-prepare`/`epic-land` phases, no sprints and no epic close. Each leaf's completion criterion stays its own merge and br close (`campaign-report` `merged` + `brClosed`).
- `tasks` mode defaults `maxParallel` to 1: a single leaf has nothing to parallelize, and a task without a `Files:` hint is only legal at concurrency 1 (existing builder rule).
- `epic` launches are unchanged.
- `action=plan` stays the read-only snapshot of the legacy epic engine and refuses a tasks-mode call with an explicit message instead of a misleading snapshot (out of scope below).

## Impact

- Affected specs: `agile-run-orchestration` (single-task launch, selector validation, epic path unchanged).
- Affected code: `extensions/pi-agile/index.ts` (tool schema), `extensions/pi-agile/launch.ts` (input validation and pass-through). `extensions/pi-agile/campaign.ts` already supports the path and is not changed.
- Affected tests: `tests/single-task-run.test.mjs` (new); existing campaign-builder and launch suites stay green.

## Out of Scope

- Sprints and epic close for a tasks-mode launch.
- A tasks-mode `action=plan` snapshot: the dry-run stays a snapshot of the legacy epic engine and refuses `tasks`.
- The `pi-agile-k2eg.10` single-issue dogfood vehicle.

## Acceptance criteria

Each criterion is checked by a runnable command from the repository root.

1. `node --test tests/single-task-run.test.mjs` — a tasks-mode `runLaunch` with one open leaf id produces a def whose leaf phases are exactly `[<id>]`, with no `epic-prepare`/`epic-land` phase, `concurrency: 1`, and returns `leafIds: ["<id>"]`.
2. `node --test tests/single-task-run.test.mjs` — in a tasks-mode selection a non-leaf id is skipped with the note `skipped <id>: not a leaf`, and a selection that leaves no eligible open leaf (non-leaf only, or an already closed id) fails with `has no eligible open br leaves`.
3. `node --test tests/single-task-run.test.mjs` — providing both `epic` and `tasks`, or neither, fails before any run is created.
4. `node --test tests/single-task-run.test.mjs` — the `agile_run` schema source declares `tasks` as an optional string array and keeps `epic` optional; the epic launch still builds its epic phases.
5. `npm run test:unit` — the whole unit gate stays green.
