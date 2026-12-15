# Proposal

## Why

`agile_campaigns` can list and stop runs, but when a detached campaign's host process dies the run state stays `running` forever: the listing shows a phantom live campaign (the exact failure mode pi-agile-1n6.1 recorded, where the operator had to hand-edit the JSON), there is no one-action way to relaunch a dead campaign for its br tasks, and merge-gate evidence is only reachable by digging through worktrees by hand. This change adds dead-host stale detection to `list`, a `resume` action that relaunches through the existing `agile_run` plumbing, and a `logs` action that tails campaign evidence.

## What Changes

- `action=list` gains a stale overlay: a run whose recorded status is `running`, is detached, and whose recorded integer host pid no longer answers the signal-0 probe (the same liveness semantics the duplicate-run guard uses, EPERM counting as alive) is reported as `failed-stale` together with its last reached phase. Runs without a recorded pid are never stale (missing owner identity is not proof that execution stopped). The overlay is report-layer only: no action of the tool rewrites a run-state file. The `status` filter enum stays verbatim (`running|failed|completed|paused`) and keeps matching on-disk status.
- New `action=resume` (required `runId`): relaunches a stale-or-failed campaign run through the same launch entry `agile_run` uses (`runLaunch`), for the br task ids derived from the run's leaf phases (`leaf-<taskId>`), recovering launch parameters from the run's persisted def. Unknown, non-campaign, still-live, or non-stale/failed runs fail with a named error without launching. No second launch path, no new IPC.
- New `action=logs` (required `runId`, optional `taskId`, optional `lines` default 200): returns the tail of the run's evidence — the leaf worktree's `.taskflow-mvp/post-merge-gate.log` when present, else the per-task result JSON under `.pi/taskflows/results` — naming the source file. Read-only; missing evidence fails with a named error listing the searched paths.
- Tool schema extended: action enum `list|stop|resume|logs`; the existing list/stop surface and defaults are unchanged.

## Capabilities

### New Capabilities
- `agile-campaigns-control`: the campaign-run control surface (list/stop already defined by the pending change `agile-campaigns-view-stop-tool`; this change adds the stale-detection, resume and logs requirements to the same capability path). The capability does not exist under `openspec/specs/` yet, so the delta is ADDED and carries a Purpose; the two deltas merge at archive time.

### Modified Capabilities

(None — `agile-campaigns-control` is not yet in `openspec/specs/`; the pending view-stop change owns the existing list/stop requirements.)

## Impact

- Affected code: `extensions/pi-agile/taskflow-launch.ts` (stale overlay in `scanCampaignRuns`/`campaignsTool`, resume and logs handlers reusing `isLiveDetachedRun` liveness semantics and delegating to the `runLaunch` entry), `extensions/pi-agile/index.ts` (tool schema: action enum plus `taskId`/`lines` params).
- Affected tests: `tests/agile-campaigns.test.mjs` (fixture pins; picked up automatically by the `test:unit` glob `tests/!(pi-rpc-*.test.mjs)`).
- Read-only references, not modified: `extensions/pi-agile/launch.ts` (`runLaunch`, the `agile_run` entry), `extensions/pi-agile/campaign.ts` (leaf phase ids `leaf-<taskId>`; baked def args carry `issue`, `worktreeCwd`, `gateCommand`), `docs/plans/taskflow-pilot/campaign/report.mjs` (results layout), `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` (evidence layout).
- Not touched: `vendor/`, `.beads` history, `docs/plans/taskflow-pilot/mvp/scripts/` (owned by other leaves), the Taskflow fork.