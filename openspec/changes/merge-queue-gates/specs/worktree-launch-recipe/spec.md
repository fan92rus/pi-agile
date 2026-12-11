# Spec Delta

## ADDED Requirements

### Requirement: Launcher selects the fast gate subset for the repo's ecosystem

The launch recipe in `docs/plans/taskflow-pilot/agile-focus-worktree.md` MUST document that the launcher selects a fast, deterministic gate subset appropriate to the target repository's ecosystem, and that the pipeline is toolchain-agnostic: the gate command reaches the gate phase only through `TF_MVP_GATE_COMMAND`, and the pipeline scripts MUST NOT hardcode a package manager or test runner.

#### Scenario: Recipe documents launcher selection

- **WHEN** an operator reads the launch recipe
- **THEN** it states that the launcher selects the fast gate subset for the repository's ecosystem and that the pipeline hardcodes no toolchain

#### Scenario: Pipeline sources carry no hardcoded runner

- **WHEN** `phase-runner.mjs` and `post-merge-gate.mjs` are scanned for package-manager or test-runner literals
- **THEN** no hardcoded gate command appears and the gate command comes only from `TF_MVP_GATE_COMMAND`

## MODIFIED Requirements

### Requirement: Rewrite preserves the pinned documentation contract

Documentation edits MUST preserve every string pinned by `tests/agile-focus-worktree-docs.test.mjs` — the nine-phase order chain, exactly one plain argument-list block equal to the builder's arg keys, `TF_MVP_PUSH=0` and `TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1` and the `60000` hook cap — and MUST NOT introduce a `D:/tmp` path or the stale scope statement.

#### Scenario: Docs test stays green

- **WHEN** `tests/agile-focus-worktree-docs.test.mjs` runs against the edited document
- **THEN** all six tests pass (6/6), and the change's file set stays within its declared field files plus the OpenSpec change directory

#### Scenario: Named full gate stays green

- **WHEN** `node --test tests/agile-focus-worktree-contract.test.mjs` runs after the implementation
- **THEN** the full contract suite passes with its phase-order and gate-contract assertions updated to the merged-master-SHA invariant; the suite count follows the suite, not a fixed baseline count