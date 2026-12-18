# Spec Delta

## ADDED Requirements

### Requirement: Selection is the union closure of four edge classes

The selection SHALL be the reverse closure over gate test files of edges from four classes: relative load-time imports resolved with the repo tokenizer; string literals that are existing repo-root or file-relative paths (spawn targets, `new URL()` imports); mechanism basenames and `runPhase()`-argument phase names under `docs/plans/**`; the curated data node for `.beads/` literals.

#### Scenario: Mechanism change selects its consumers

- **WHEN** the change set contains `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs`
- **THEN** the selection includes every gate test whose import, spawn, path-literal, or phase-name closure reaches `merge.mjs`

#### Scenario: Data-only change selects nothing

- **WHEN** the change set contains only repository `.beads/**` files
- **THEN** the selection is empty and the wrapper runs zero test files

### Requirement: Selection intersects the gate file set

The wrapper SHALL execute only tests inside the gate file set defined by `tests/blocks.mjs`; files outside the gate set SHALL NOT be run, so excluded meta tests never add noise to an iteration.

#### Scenario: Out-of-gate file is not executed

- **WHEN** a path literal pulls `tests/release-check.test.mjs` into the raw closure
- **THEN** the wrapper's executed set excludes it because it is outside the gate file set

### Requirement: Fail-open on selector infrastructure and unresolvable base

When the change set touches selector infrastructure (`package.json`, `package-lock.json`, `.taskflow/**`, `.pi/**`, `tests/blocks.mjs`, `tests/run-block.mjs`, `docs/plans/taskflow-pilot/mvp/scripts/lib/import-specifiers.mjs`, binary assets) or the change base cannot be resolved, the wrapper SHALL run the full gate (the gate file set) instead of a selection.

#### Scenario: package.json change runs everything

- **WHEN** the change set contains `package.json`
- **THEN** the wrapper runs the full gate file set and reports mode `full` with the fail-open reason

### Requirement: The full suite stays immutable at merge and release

The merge gate and the release gate SHALL keep running the full test suite unchanged; the wrapper SHALL be additive and SHALL NOT narrow, replace, or cache those runs. No cross-run result reuse (cache/adaptive behavior) is permitted in the wrapper.

#### Scenario: Merge gate untouched

- **WHEN** a campaign merge runs its post-merge gate
- **THEN** the gate command is the full unit suite, independent of the wrapper's selection

### Requirement: Drift guard pins universe coverage and edge rules

A test SHALL pin that: every file under `docs/plans/**` reachable as a mechanism is either covered by the edge universe or named in an explicit zero-coverage list; every gate test file is in the universe; the fail-open list is exactly the pinned list; the `runPhase()`-context rule does not fire on bare git-subcommand literals; the relative-literal rule resolves `new URL()`-style imports.

#### Scenario: New mechanism file without coverage is caught

- **WHEN** a new script under `docs/plans/taskflow-pilot/mvp/scripts/` is added and no test references it
- **THEN** the drift guard fails naming the file until it is covered or listed in the zero-coverage exception

### Requirement: Fault-injection acceptance precedes adoption

Adoption of the wrapper as the campaign iteration gate SHALL be blocked until mutation runs on the pinned mechanisms (`merge.mjs`, `phase-runner.mjs`) show zero misses — no test failure outside the selection — and the evidence is recorded in the change artifacts.

#### Scenario: Mutation of a pinned mechanism

- **WHEN** a module-level fault is injected into `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs` and the full gate runs
- **THEN** every failing test file is contained in the selection for that change and the miss count is 0