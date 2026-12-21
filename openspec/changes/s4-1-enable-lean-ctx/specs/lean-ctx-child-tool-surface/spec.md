# Spec Delta

## Purpose

Defines the tool surface handed to taskflow child sessions running the agile-focus flow:
which ctx tools the children register (pi-lean-ctx loaded via
`taskflow.piChild.extensions`) and which the four prompt-bearing phases whitelist, with
enforcement wording that names the registered and unregistered tools.

## ADDED Requirements

### Requirement: lean-ctx is loaded into taskflow children
The user settings `taskflow.piChild.extensions` SHALL contain the pi-lean-ctx extension entry
so taskflow child sessions register `ctx_read` and `ctx_grep`; the runner consumes each entry
as an absolute, existing file path and passes it as an `--extension` flag.

#### Scenario: settings entry present
- **WHEN** the operator inspects `~/.pi/agent/settings.json`
- **THEN** `taskflow.piChild.extensions` contains
  `C:/Users/user/.pi/agent/npm/node_modules/pi-lean-ctx/extensions/index.ts`

### Requirement: the four focus phases whitelist ctx_read and ctx_grep
The `plan-author`, `plan-review`, `work-author` and `work-review` phases of the base
`agile-focus` flow SHALL retain their existing tools and add `ctx_read` and `ctx_grep` to
their `tools` allowlist, and SHALL NOT include `ctx_shell`, `ctx_edit`, `ctx_ls` or
`ctx_find`.

#### Scenario: tools arrays carry the new pair and exclude the unregistered family
- **WHEN** the source flow `docs/plans/taskflow-pilot/agile-focus.json` is parsed
- **THEN** each of the four phases' `tools` includes `ctx_read` and `ctx_grep` and none
  includes `ctx_shell`, `ctx_edit`, `ctx_ls` or `ctx_find`

### Requirement: enforcement wording names the registered surface
Each of the four phases' task prompt SHALL state that `ctx_read` and `ctx_grep` are registered
(the pi-lean-ctx extension is loaded into child sessions) and whitelisted for the phase, and
that `ctx_shell`, `ctx_edit`, `ctx_ls`, `ctx_find` and codemode are NOT registered; the
tool-choice guidance SHALL direct reading file contents with `ctx_read` and searching content
and paths with `ffgrep`/`fffind`.

#### Scenario: wording present in all four phases
- **WHEN** the four phase task strings are scanned
- **THEN** each contains the registration sentence for `ctx_read`/`ctx_grep` and the
  file-reading guidance `read file contents with ctx_read`

### Requirement: pins track the new surface
The test suite SHALL pin the new state: the openspec pin test SHALL assert `ctx_read` and
`ctx_grep` presence and the unregistered family's absence across the four phases, the drift
test's blacklisted set SHALL no longer contain `ctx_grep`, and the saved user-scope flow copy
SHALL be content-equal to the source.

#### Scenario: pin tests pass on the updated source
- **WHEN** `node --test tests/agile-focus-openspec.test.mjs tests/agile-focus-worktree-drift.test.mjs`
  runs
- **THEN** all tests pass (content-equality, directive scan and the flipped pins are green)
