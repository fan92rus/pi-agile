# Spec Delta

## Purpose

The named blackboard tools the taskflow fork registers inside a Shared-Context-Tree child
session, their key-based sharing semantics, and the contract that keeps them registered,
whitelisted, and documented for the child.

## ADDED Requirements

### Requirement: Board tools are registered under the board_ names

The fork SHALL register exactly four blackboard tools in a child session whose
`PI_TASKFLOW_CTX_DIR` and `PI_TASKFLOW_NODE_ID` environment variables are present, named
`board_read`, `board_write`, `board_report`, and `board_spawn`. The fork source SHALL NOT
register, and SHALL NOT name as a tool, `ctx_read`, `ctx_write`, `ctx_report`, or
`ctx_spawn`.

#### Scenario: Child session sees the board tools
- **WHEN** a child process is spawned with `PI_TASKFLOW_CTX_DIR` and `PI_TASKFLOW_NODE_ID` set
- **THEN** the registered tool names are `board_read`, `board_write`, `board_report`, and
  `board_spawn`, and no `ctx_read` / `ctx_write` / `ctx_report` / `ctx_spawn` tool is registered

#### Scenario: No stale board-tool names remain in fork source
- **WHEN** the fork's `packages/pi-taskflow/src` tree is searched for `ctx_read`, `ctx_write`,
  `ctx_report`, or `ctx_spawn`
- **THEN** no match is returned as a tool name (the four old names are fully replaced)

### Requirement: Key-based blackboard semantics are preserved

Each board tool SHALL keep the semantics of its former `ctx_*` counterpart, backed by the
unchanged `taskflow-core` context store: findings are shared per key, reports go upward, and
spawned children are queued for the runtime.

#### Scenario: board_write stores and validates a key
- **WHEN** `board_write` is called with a valid key (matching `[A-Za-z0-9._-]`, at most 128
  characters) and a JSON value
- **THEN** the value is stored under that key with last-write-wins, and a later `board_read`
  of the same key returns it

#### Scenario: board_write rejects an invalid key
- **WHEN** `board_write` is called with a key outside `[A-Za-z0-9._-]` or longer than 128
  characters
- **THEN** the call returns an error result and no finding is stored

#### Scenario: board_read with no key lists visible findings
- **WHEN** `board_read` is called without a key
- **THEN** every finding visible to the node (own, ancestors, and completed siblings) is
  returned

#### Scenario: board_report records an upward summary
- **WHEN** `board_report` is called with a summary and an optional structured value
- **THEN** the report is recorded for the parent task and downstream phases

#### Scenario: board_spawn enforces the depth cap
- **WHEN** `board_spawn` is called by a node whose tree depth has reached the maximum dynamic
  nesting
- **THEN** the call returns a rejection and no child task is queued

### Requirement: Board tools stay callable in whitelisted phases and are documented

When a phase restricts its tools to a whitelist and blackboard sharing is enabled for that
phase, the runner SHALL append the four `board_*` names to the whitelist so the child's
`--tools` filter does not drop the registered tools. The guidance appended to a
blackboard-enabled phase's system prompt SHALL name the four `board_*` tools and the
read-first discipline.

#### Scenario: Whitelisted phase keeps the board tools
- **WHEN** an agent with a non-empty tool whitelist runs with blackboard sharing enabled
- **THEN** the `--tools` value passed to the child contains `board_read`, `board_write`,
  `board_report`, and `board_spawn` in addition to the phase's own tools

#### Scenario: Guidance names the board tools
- **WHEN** blackboard sharing is enabled for a phase
- **THEN** the appended system-prompt guidance references `board_read`, `board_write`,
  `board_report`, and `board_spawn`