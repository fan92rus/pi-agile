# Proposal

## Why

The taskflow fork registers four blackboard tools in every Shared-Context-Tree child
session as `ctx_read` / `ctx_write` / `ctx_report` / `ctx_spawn` (registered in
`packages/pi-taskflow/src/index.ts` `registerCtxTools`; the name list and child guidance
live in `packages/pi-taskflow/src/runner.ts` `CTX_TOOL_NAMES` / `CTX_TOOLS_GUIDANCE`).
The `ctx_` prefix collides with the lean-ctx extension's file tools (`ctx_read`,
`ctx_grep`) that campaign epic `pi-agile-4hm4` (S4.1) is about to enable in children, and
it reads as "the whole ctx family" although most of that family is not registered in child
sessions (owner tool-enforcement rule, 2026-12-15). Renaming the four board tools to
`board_read` / `board_write` / `board_report` / `board_spawn` makes the blackboard surface
self-describing and collision-free, with byte-identical key-based blackboard semantics.

## What Changes

- **BREAKING (child tool names)** — `packages/pi-taskflow/src/index.ts`, `registerCtxTools`:
  the four `pi.registerTool` names become `board_read`, `board_write`, `board_report`,
  `board_spawn`. Labels (`Context *` → `Board *`), the in-execute result/error strings that
  embed the old names (`ctx_read failed:`, `ctx_write rejected:`, …), and the JSDoc tool list
  are updated to match. Parameter schemas and every helper call
  (`readVisibleFindings`, `writeFinding`, `writeReport`, `queueSpawn`, `nodeDepth`,
  `readTree`, `isValidKey`, `MAX_DYNAMIC_NESTING`) are unchanged.
- `packages/pi-taskflow/src/runner.ts`: `CTX_TOOL_NAMES` values become the four `board_*`
  names; `CTX_TOOLS_GUIDANCE` text names `board_*`; the surrounding "ctx_* tools" comments
  are reworded to "board_* tools" for coherence.
- Scope boundary (recorded, **not** changed here): `packages/taskflow-core/src/{context-store,runtime,schema}.ts`
  carry the same four names in comments, thrown messages, the `<!-- ctx_spawn: … -->` report
  marker and schema descriptions, and `packages/taskflow-core/test/*` assert some of them.
  Those sit outside the enumerated files and no campaign issue covers taskflow-core tests, so
  they are flagged as a follow-up candidate, not silently widened into this change.

## Capabilities

### New Capabilities
- `taskflow-board-tools`: the four blackboard tools the taskflow fork registers inside a
  Shared-Context-Tree child session — their names, key-based sharing semantics, and the
  registration / whitelist / guidance contract that keeps them callable and documented.

### Modified Capabilities
- None. No existing spec under `openspec/specs/` covers the fork's board tools
  (`openspec list --specs` inventory checked: agile-focus-spec-cycle, agile-run-orchestration,
  br-gates-policy, change-based-test-gate, focus-direct-launch, isolated-focus-runs,
  taskflow-pilot-evidence, taskflow-pilot-incident-records, workspace-pool,
  worktree-launch-recipe, worktree-root-prune).

## Impact

- Code: `packages/pi-taskflow/src/index.ts` and `packages/pi-taskflow/src/runner.ts` in the
  taskflow fork checkout `D:/Documents/Repositories/taskflow` (this change is authored in the
  pi-agile workspace OpenSpec root per the flow; the edited files live in the fork repo).
- Public surface: the child tool names change `ctx_*` → `board_*`. Any prompt or whitelist
  still naming the old board tools stops matching — fork tests are updated by S1.2
  (`pi-agile-4hm4.2`), the pi-agile flow JSON / merge-agent / test pins by S2.1–S2.3
  (`pi-agile-4hm4.4/.5/.6`), and the rebuilt dist is vendored by S1.3 (`pi-agile-4hm4.3`).
- Unchanged: the `PI_TASKFLOW_CTX_DIR` / `PI_TASKFLOW_NODE_ID` env names (context-tree
  identity, not tool names), the `taskflow-core` blackboard implementation, the host
  `taskflow` tool, and the dual-identity branch in `index.ts`.