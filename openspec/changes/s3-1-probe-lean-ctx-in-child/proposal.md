# Proposal

## Why

Campaign epic `pi-agile-4hm4` plans to load the lean-ctx extension into taskflow
child sessions (S4.1), and its `ctx_read`/`ctx_grep` tools collide with the fork's
blackboard tools by name — the collision the sibling change `rename-board-tools-taskflow-fork`
(fork commit `5ea2e0e`, board tools `ctx_*` → `board_*`) removes. Before anything is
enabled, S3.1 must prove that a child spawned exactly the way the taskflow runner
spawns it — with fork dist + pi-fff + pi-lean-ctx loaded together and the
context-tree env set — starts with no tool conflict and that `board_read` (board
key), `ctx_read` (file path), and `ctx_grep` (needle) each return correct data.
This is a verification-only change: no product code changes.

## What Changes

- New probe script `scripts/probe-lean-ctx-child.mjs` that:
  - spawns a real `pi` child mirroring the runner's invocation (fork
    `packages/pi-taskflow/src/runner.ts`): pi CLI resolved as the runner resolves
    it (`process.execPath` + pi-coding-agent `dist/bundle/cli.js`, fallback
    `pi` — the pattern proven by `D:/tmp/toolchoice-proto/eval.mjs`, closed
    issue `pi-agile-zzjd.1`); flags `-p --mode json --no-session --no-extensions
    --no-skills --no-context-files`, explicit `--extension` for the fork dist
    entry, the pi-fff entry, and the pi-lean-ctx entry; `--tools` allowlist plus
    `--exclude-tools mcp__*` (runner pattern).
  - sets env `PI_TASKFLOW_CTX_DIR` (fresh temp ctx dir) and `PI_TASKFLOW_NODE_ID`
    (probe node id) — both required for the fork's dual-identity branch that
    registers the `board_*` tools in a child.
  - seeds one finding with `writeFinding(ctxDir, nodeId, key, value)` from the
    vendored `taskflow-core` (planner cross-check verified the seeded value reads
    back identically through the fork's copy of the store).
  - materializes a fixture file containing a needle string; the child's task
    directs `board_read(key)`, `ctx_read(fixture path)`, `ctx_grep(needle)`.
  - parses the `--mode json` stream (toolCall / tool_execution_start events and
    text, as in `eval.mjs`), checks: child exit 0, no tool-conflict diagnostic in
    stdout/stderr, and the three tool results correct; writes a machine-readable
    result record and exits non-zero on any failed check.
- No changes to existing files. The probe is a manual verification script; it is
  NOT wired into the leaf gate (spawn-pi probes belong to `tests/pi-rpc-*`
  integration per the AGENTS.md pipeline table — open question below).

## Capabilities

### New Capabilities
- `lean-ctx-child-probe`: the verification contract for spawning a taskflow
  child with the fork dist + pi-fff + pi-lean-ctx extensions and the
  context-tree env, asserting conflict-free startup and correct `board_read` /
  `ctx_read` / `ctx_grep` behavior in that child, and recording the probe result.

### Modified Capabilities
- None. The board-tool naming contract is owned by the sibling change
  `rename-board-tools-taskflow-fork`; this probe consumes it, it does not change it.

## Impact

- New files only: `scripts/probe-lean-ctx-child.mjs` plus its result record
  (record location fixed at implementation; default: JSON record beside the run
  log). No existing file is modified by this change.
- External read-only dependencies (recorded, not changed): taskflow fork checkout
  `D:/Documents/Repositories/taskflow` dist (post-rename `5ea2e0e`; planner
  verified the dist contains `board_read` and no `ctx_read`); `@ff-labs/pi-fff`
  0.11.0 at `~/.pi/agent/npm/node_modules/@ff-labs/pi-fff/src/index.ts`;
  `pi-lean-ctx` 3.12.17 at `~/.pi/agent/npm/node_modules/pi-lean-ctx/extensions/index.ts`
  (user config `~/.pi/agent/extensions/pi-lean-ctx/config.json`: mode `additive`,
  binary `C:/Users/user/bin/lean-ctx.exe`); pi-agile `node_modules/taskflow-core`
  (vendored tarball) for seeding.
- Precedent reused: `D:/tmp/toolchoice-proto/eval.mjs` spawn + json-stream parse
  pattern (no re-derivation).
- Gate: `npm run test:gate` must stay green; the change adds files only and no
  test wiring by default.