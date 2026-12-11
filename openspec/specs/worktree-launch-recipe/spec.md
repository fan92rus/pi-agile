# worktree-launch-recipe Specification

## Purpose
The operator contract for launching and saving the saved `agile-focus-worktree` flow: the reference
document must state the portable-def cwd contract (path-type args, retry coexistence, one saved copy
for any issue/repo), the working verify+save step with the per-launch regen retired, and the
mergeModel registry check that actually surfaces custom providers.

## Requirements

### Requirement: Launch recipe documents the portable-def cwd contract

The launch recipe in `docs/plans/taskflow-pilot/agile-focus-worktree.md` MUST state that a phase
`cwd` may be `{args.repoCwd}`/`{args.worktreeCwd}` when the referenced args are declared
`type: "path"` (fork `taskflow-tc8`), that retry may coexist with a path-type cwd
(`taskflow-3ad`), and that one saved def copy runs for any issue and repository. The document MUST
NOT state a literal-cwd-only rule.

#### Scenario: Recipe states the portable cwd contract

- **WHEN** an operator reads the launch recipe
- **THEN** it names the `{args.repoCwd}`/`{args.worktreeCwd}` cwd form with `type: "path"` args that
  are host-absolute and resolved at launch (fork `taskflow-tc8`), the retry coexistence rule
  (`taskflow-3ad` scopes the argument-cwd retry rule to relative-path only), and the
  one-saved-copy-for-any-issue/repo property with launch values passed as args, not baked — with no
  literal-cwd-only rule

#### Scenario: Documented cwd form matches the builder

- **WHEN** the documented recipe is compared against the def built by `buildAgileFocusWorktreeDef`
- **THEN** every documented phase cwd matches the builder's `{args.repoCwd}`/`{args.worktreeCwd}`
  template cwds for the worktree phases and the repo phases

### Requirement: Save step uses the working verify+save pair and notes the retired per-launch regen

The documented verify+save step MUST work as documented — `taskflow({ action: "verify", ... })`
followed by `taskflow({ action: "save", ..., scope: "user" })`, with `taskflow-r0p` closed
2026-12-10 — MUST NOT carry a `blocked-on-taskflow-r0p` marker or an interim re-save procedure, and
MUST note that the per-launch regen (`scripts/regen-worktree-flow.mjs`, k2eg.17) is retired because
the def is portable.

#### Scenario: Working save pair documented

- **WHEN** an operator saves the def
- **THEN** the recipe directs the documented verify+save pair, names `taskflow-r0p` as closed
  (2026-12-10), and carries no blocked marker and no interim store re-save procedure

#### Scenario: Retired per-launch regen is noted

- **WHEN** an operator reads the save or launch section
- **THEN** the document names `scripts/regen-worktree-flow.mjs` (k2eg.17) as retired because the
  saved def is portable and needs no per-launch regeneration

### Requirement: mergeModel check uses the models.json provider block and the settings.json allowlist

The recipe's mergeModel prerequisite MUST document that `subagent({ action: "models" })` truncates at
433+ entries and does not surface custom providers, and MUST give the working check: the
`models.json` provider block plus the `settings.json` model-filter allowlist, with
`vllm-router/qwen4-35b-a3b` as the worked example.

#### Scenario: Truncation caveat documented

- **WHEN** the recipe states how to check mergeModel resolvability
- **THEN** it names the 433+ entry truncation and the custom-provider miss of
  `subagent({ action: "models" })`

#### Scenario: Working check named with a worked example

- **WHEN** an operator checks a custom-provider model id
- **THEN** the recipe directs them to the `models.json` provider block and the `settings.json`
  model-filter allowlist and shows `vllm-router/qwen4-35b-a3b` as the example

### Requirement: Rewrite preserves the pinned documentation contract

Documentation edits MUST preserve every string pinned by `tests/agile-focus-worktree-docs.test.mjs` — the nine-phase order chain, exactly one plain argument-list block equal to the builder's arg keys, `TF_MVP_PUSH=0` and `TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1` and the `60000` hook cap — and MUST NOT introduce a `D:/tmp` path or the stale scope statement.

#### Scenario: Docs test stays green

- **WHEN** `tests/agile-focus-worktree-docs.test.mjs` runs against the edited document
- **THEN** all six tests pass (6/6), and the change's file set stays within its declared field files plus the OpenSpec change directory

#### Scenario: Named full gate stays green

- **WHEN** `node --test tests/agile-focus-worktree-contract.test.mjs` runs after the implementation
- **THEN** the full contract suite passes with its phase-order and gate-contract assertions updated to the merged-master-SHA invariant; the suite count follows the suite, not a fixed baseline count

### Requirement: Launcher selects the fast gate subset for the repo's ecosystem

The launch recipe in `docs/plans/taskflow-pilot/agile-focus-worktree.md` MUST document that the launcher selects a fast, deterministic gate subset appropriate to the target repository's ecosystem, and that the pipeline is toolchain-agnostic: the gate command reaches the gate phase only through `TF_MVP_GATE_COMMAND`, and the pipeline scripts MUST NOT hardcode a package manager or test runner.

#### Scenario: Recipe documents launcher selection

- **WHEN** an operator reads the launch recipe
- **THEN** it states that the launcher selects the fast gate subset for the repository's ecosystem and that the pipeline hardcodes no toolchain

#### Scenario: Pipeline sources carry no hardcoded runner

- **WHEN** `phase-runner.mjs` and `post-merge-gate.mjs` are scanned for package-manager or test-runner literals
- **THEN** no hardcoded gate command appears and the gate command comes only from `TF_MVP_GATE_COMMAND`
