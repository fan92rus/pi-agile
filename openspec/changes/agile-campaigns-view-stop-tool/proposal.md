# Proposal

## Why

Operators supervising detached campaigns have no single read-only way to see what is running or failed in a repo, and stopping one means remembering a runId and reaching for `agile_taskflow action=stop`. The run-state files on disk (`.pi/taskflows/runs/`) already hold everything needed; the tool surface is missing.

## What Changes

- One new registered tool `agile_campaigns` in `extensions/pi-agile/index.ts` with two actions:
  - `action=list` (default): scan `<cwd>/.pi/taskflows/runs/` run-state files — per-flow layout `runs/<flow>/<runId>.json` plus the legacy flat `runs/*.json` fallback that the taskflow store still discovers — parse id/status/timestamps and the failed-or-running phase of each, return a compact table sorted newest-first. Params: `cwd` optional (default session cwd), `status` optional filter (`running|failed|completed|paused`, verbatim from the requirements source), `limit` default 20. A single unreadable/unparseable run file never throws: it is skipped with a named note.
  - `action=stop` with required `runId`: stop the run through the same host control channel `agile_taskflow` uses for stop (`getTaskflowHost` → `host.stop(runId)`), returning the resulting state. No new IPC.
- Tool description stays short and machine-oriented (requirements source wording guidance).

Data-shape facts pinned from the fork (verified, not assumed): run-state JSON carries `runId`, `flowName`, `status` (`running|completed|failed|paused|blocked`), `phases`, `createdAt`, `updatedAt` — there is no `startedAt` field in taskflow run state (`taskflow-core/dist/store.d.ts` RunState); "newest-first" therefore sorts by `updatedAt ?? createdAt`.

## Capabilities

- New capability: `agile-campaigns-control` (list/stop surface for campaign and Taskflow run states).

## Impact

- Affected code: `extensions/pi-agile/index.ts` (tool registration beside the existing three tools, reusing the `runCwd`/ctx.cwd default pattern), `extensions/pi-agile/taskflow-launch.ts` (pure helpers next to `taskflowLaunchTool`, so tests stub the host without the extension closure).
- Affected tests: new `tests/agile-campaigns.test.mjs` (+ fixtures under `tests/fixtures/`); picked up automatically by the `test:unit` glob `tests/!(pi-rpc-*).test.mjs`.
- Not touched: `vendor/`, `.beads` history, `docs/plans/taskflow-pilot/mvp/scripts/` (owned by other tickets).

## Out of Scope

- Changes to the Taskflow fork host, its stop semantics, or run-state file format.
- Any new IPC channel, UI widget, or watcher behavior.
- Filtering `blocked` runs out of the default listing: the status filter enum follows the requirements source verbatim (`running|failed|completed|paused`); unfiltered listings show all statuses including `blocked`.

## Acceptance criteria

Each criterion is checked by a runnable command from the repository root.

1. `node --test tests/agile-campaigns.test.mjs` — list parsing over fixture run JSONs: a running, a failed and a completed run appear sorted newest-first with id/status/timestamp/phase columns; a deliberately broken file is skipped with a named note and never throws.
2. `node --test tests/agile-campaigns.test.mjs` — stop delegation: with a stub host recording calls, `action=stop` calls `host.stop(runId)` exactly once and returns its state; a missing `runId` fails without touching the host.
3. `node --test tests/agile-campaigns.test.mjs` — schema pin over `extensions/pi-agile/index.ts` source: `agile_campaigns` declares optional `action` (`list|stop`, default list), optional `cwd`, optional `status`, optional `limit`, and `runId` required for stop.
4. `npm run test:unit` — the whole unit gate is fully green on the merged tree.