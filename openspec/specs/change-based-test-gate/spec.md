# change-based-test-gate Specification

## Purpose

Make the per-leaf test gate selection-based and provably safe: derive the gate test set from the
reverse closure of changed files over the gate universe, fail open to the full gate whenever the
change touches shared infrastructure or the selection cannot be trusted, keep the full suite
immutable at merge and release, and pin the whole mechanism (coverage, drift, fault injection)
so a narrowed gate can never silently hide a failing test.

## Requirements

### Requirement: Selection is the union closure of four edge classes

The selection SHALL be the reverse closure over gate test files of edges from four classes: relative load-time imports resolved with the repo tokenizer; string literals that are existing repo-root or file-relative paths (spawn targets, `new URL()` imports); mechanism basenames and `runPhase()`-argument phase names under `docs/plans/**`; the curated data node for `.beads/` literals.

#### Scenario: Mechanism change selects its consumers

- **WHEN** the change set contains `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs`
- **THEN** the selection includes every gate test whose import, spawn, path-literal, or phase-name closure reaches `merge.mjs`

#### Scenario: Data-only change selects nothing

- **WHEN** the change set contains only repository `.beads/**` files
- **THEN** the selection is empty

#### Scenario: Empty selection skips the test spawn

- **WHEN** the selection is empty
- **THEN** the wrapper does not spawn the test runner and exits 0

### Requirement: Selection intersects the gate file set

The wrapper SHALL execute only tests inside the gate file set defined by `tests/blocks.mjs`; files outside the gate set SHALL NOT be run, so excluded out-of-gate tests (integration and meta) never add noise to an iteration.

#### Scenario: Out-of-gate file is not executed

- **WHEN** a path literal pulls `tests/release-check.test.mjs` into the raw closure
- **THEN** the wrapper's executed set excludes it because it is outside the gate file set

### Requirement: Fail-open on selector infrastructure and unresolvable base

When the change set touches selector infrastructure (`package.json`, `package-lock.json`, `.taskflow/**`, `.pi/**`, `tests/blocks.mjs`, `tests/run-block.mjs`, `docs/plans/taskflow-pilot/mvp/scripts/lib/import-specifiers.mjs`, `scripts/run-gate.mjs`, `tests/gate-select.mjs`, binary assets) or the change base cannot be resolved, the wrapper SHALL run the full gate (the gate file set) instead of a selection.

#### Scenario: Wrapper edit runs everything

- **WHEN** the change set contains `scripts/run-gate.mjs`
- **THEN** the wrapper runs the full gate file set and reports mode `full` with the fail-open reason

#### Scenario: package.json change runs everything

- **WHEN** the change set contains `package.json`
- **THEN** the wrapper runs the full gate file set and reports mode `full` with the fail-open reason

### Requirement: Release gate and post-merge posture stay unchanged and observable

The release gate (release.ps1 layer 3, `npm run test:serial`) SHALL remain unchanged; the post-merge gate SHALL remain disabled (no gate phase after focus-merge in the flow); the wrapper SHALL be additive: in full mode it SHALL execute exactly `gateFiles()`. Switching the campaign iteration gate to the wrapper narrows the de-facto safety net that today is the next leaf's in-round full gate; the residual coverage for a broken merge is campaign-integration and the release gate.

#### Scenario: Release layer unchanged

- **WHEN** the release gate runs
- **THEN** its layer 3 command is `npm run test:serial`, identical before and after the switch

#### Scenario: Full mode equals the gate set

- **WHEN** the wrapper runs in full mode
- **THEN** the executed file set equals `gateFiles()` from `tests/blocks.mjs`

#### Scenario: No gate phase after focus-merge

- **WHEN** the campaign flow definition is inspected
- **THEN** no gate phase runs after focus-merge (post-merge-gate stays disabled)

### Requirement: Drift guard pins universe coverage and edge rules

A test SHALL pin that: every file under `docs/plans/**` reachable as a mechanism is either covered by the edge universe or named in an explicit zero-coverage list; every gate test file is in the universe; the fail-open list is exactly the pinned list including `scripts/run-gate.mjs` and `tests/gate-select.mjs`; the `runPhase()`-context rule does not fire on bare git-subcommand literals; the relative-literal rule resolves `new URL()`-style imports.

#### Scenario: New mechanism file without coverage is caught

- **WHEN** a new script under `docs/plans/taskflow-pilot/mvp/scripts/` is added and no test references it
- **THEN** the drift guard fails naming the file until it is covered or listed in the zero-coverage exception

### Requirement: Fault-injection acceptance precedes adoption

Adoption of the wrapper as the campaign iteration gate SHALL be blocked until mutation runs on the pinned mechanisms (`merge.mjs`, `phase-runner.mjs`) show zero misses — no test failure outside the selection — and the evidence is recorded in the change artifacts.

#### Scenario: Mutation of a pinned mechanism

- **WHEN** a module-level fault is injected into `docs/plans/taskflow-pilot/mvp/scripts/merge.mjs` and the full gate runs
- **THEN** every failing test file is contained in the selection for that change and the miss count is 0

### Requirement: Shadow evidence gates the testCommand switch

The campaign leaf testCommand SHALL switch to selection mode only after zero-miss shadow evidence from an accepted vehicle: a campaign-cycle shadow run, or per the owner directive of 2026-12-19, superseding it, a focus-round shadow run plus fault-injection pins. The deviation SHALL be recorded in the change evidence. Misses are observable only in rounds where the full gate goes red; green rounds record nothing and SHALL NOT count as evidence of absence beyond their tree state.

#### Scenario: Shadow cycle with a red round

- **WHEN** a campaign-cycle shadow round (wrapper in `--shadow` mode, full suite per round, selection recorded) fails on a test outside the selection
- **THEN** the miss is recorded in the change artifacts and the switch is blocked until resolved or consciously waived

#### Scenario: Focus-round shadow supersedes the campaign-cycle vehicle

- **WHEN** the owner orchestration directive of 2026-12-19 replaces the campaign-cycle vehicle
- **THEN** the switch evidence is the focus-round shadow run (zero misses, artifact `shadow.jsonl`) plus the fault-injection pins (miss=0), and the deviation note is recorded in the change evidence

### Requirement: Campaign-end blocking gate is opt-in via the launch option

The campaign SHALL offer a blocking full-gate phase at campaign end, after all leaf merges, enabled through the `agile_run` option `endGate` (owner follow-up 2026-12-18: an option, not a bare env variable). When the option is true the phase carries the `--end-gate` flag and SHALL run the full gate file set on the merged tree, failing the campaign on a red result. The option is off by default (owner decision 2026-12-18, option d).

#### Scenario: Option off skips with a line

- **WHEN** a campaign ends with the `endGate` option off and `TF_MVP_END_GATE` unset
- **THEN** the end-gate phase prints a skip line, exits 0, and the campaign completes green

#### Scenario: Option on with a red gate fails the campaign

- **WHEN** a campaign is launched with `endGate: true` and the full gate fails on the merged tree
- **THEN** the campaign fails and the phase output names the failing tests and the full-output log path

#### Scenario: Manual wrapper channel

- **WHEN** the wrapper is run manually outside a campaign with `--end-gate` and `TF_MVP_END_GATE=1`
- **THEN** it runs the full gate file set; the env is the manual channel only, the campaign phase is enabled by the option

#### Scenario: Stray env export does not arm the phase

- **WHEN** a campaign is launched with the `endGate` option off while the operator's shell exports `TF_MVP_END_GATE=1`
- **THEN** the end-gate phase skips with a line: the phase script enables only on its baked flag

### Requirement: End-gate enabling conditions are documented

The docs (`docs/CAMPAIGN.md` launch guidance and the AGENTS.md pipeline table) SHALL state when to enable the end gate: enable when the project's leaf gate is change-based (selection), or when leaves run in parallel or their worktrees are prepared before the previous merge lands; disable when leaves run sequentially with a full in-round gate, because the next leaf's full gate already covers cross-leaf breaks.

#### Scenario: Conditions are findable

- **WHEN** the campaign guidance docs are inspected
- **THEN** both documents list the enable/disable conditions for the `endGate` option (and the manual env channel)

### Requirement: Campaign leaf gate guidance names the change-based gate

The campaign leaf gate guidance in `docs/CAMPAIGN.md` (launch guidance) and the AGENTS.md pipeline table SHALL name `npm run test:gate` as the campaign leaf and merge gate command. `npm run test:unit` mentions SHALL remain only where they are not campaign-leaf guidance (the release/serial layers, factual statements about the full unit set). The guidance SHALL state that green shadow rounds record nothing — misses are observable only on red rounds.

#### Scenario: Launch guidance names the selection gate

- **WHEN** the campaign guidance is inspected before a launch
- **THEN** the CAMPAIGN.md gate-command item and the AGENTS.md pipeline table `leaf gates` and `merge` rows name `npm run test:gate`
- **AND** the shadow guidance states that green shadow rounds record nothing and misses are observable only on red rounds

#### Scenario: Remaining test:unit mentions are non-guidance

- **WHEN** `docs/CAMPAIGN.md` and AGENTS.md are searched for `npm run test:unit`
- **THEN** every remaining mention is outside campaign-leaf guidance (release/serial layers, or a factual statement about the full unit set)
