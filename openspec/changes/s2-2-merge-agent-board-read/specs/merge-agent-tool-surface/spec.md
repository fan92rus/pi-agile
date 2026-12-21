# Spec Delta

## Purpose

The tool-surface contract of the `agile-focus-worktree` def's merge-agent phase: the
child-registry-resolvable tool names it offers, the blackboard-versus-file-content role split in
its prompt, and the test pins that keep the def and its assertions in agreement.

## ADDED Requirements

### Requirement: The merge-agent whitelist offers the registered board-read name

The merge-agent phase built by `buildAgileFocusWorktreeDef` SHALL list its blackboard-read tool
as `board_read`, the name the vendored taskflow fork registers in child sessions, and SHALL NOT
list any `ctx_*` board-tool name. The full tools array SHALL be exactly
`["bash", "read", "write", "edit", "intercom", "board_read", "ffgrep", "fffind"]`.

#### Scenario: The builder emits board_read in the merge-agent tools
- **WHEN** `buildAgileFocusWorktreeDef` is built with a valid input
- **THEN** the merge-agent phase tools array contains `board_read`
- **AND** the array deep-equals `["bash", "read", "write", "edit", "intercom", "board_read", "ffgrep", "fffind"]`

#### Scenario: The stale ctx_read name is gone from the tools
- **WHEN** the built merge-agent phase tools array is inspected
- **THEN** it contains no `ctx_read`, `ctx_write`, `ctx_report` or `ctx_spawn` entry

### Requirement: The merge-agent prompt splits blackboard keys from file contents under the new names

The merge-agent task text SHALL name `board_read` as the tool that resolves blackboard keys only,
and SHALL keep the native `read` tool as the way to read file contents, including the
gate-verdict.json evidence read. The def file SHALL contain none of the four board-tool `ctx_*`
names in any field of any phase.

#### Scenario: The tool-choice sentence names board_read
- **WHEN** the merge-agent task text is searched for its tool-choice sentence
- **THEN** it names `board_read` for blackboard keys and `read` for file contents
- **AND** it does not name `ctx_read`

#### Scenario: No stale board-tool names remain in the def file
- **WHEN** `docs/plans/taskflow-pilot/agile-focus-worktree.ts` is searched for `ctx_read`,
  `ctx_write`, `ctx_report` or `ctx_spawn`
- **THEN** no match is returned

### Requirement: The def-surface pins track the post-rename surface

The test pins that assert the merge-agent tools array SHALL assert the `board_read` list, so the
change-based gate that selects the importing tests on a def change stays green on the changed
tree.

#### Scenario: The contract and merge pins assert board_read
- **WHEN** `tests/agile-focus-worktree-contract.test.mjs` and
  `tests/agile-focus-worktree-merge.test.mjs` are run
- **THEN** both merge-agent tools deepEqual assertions pass against the `board_read` list
- **AND** both files exit 0

#### Scenario: The full gate stays green
- **WHEN** `npm run test:gate` runs on the changed tree
- **THEN** it exits 0