# Spec Delta

## Purpose

The operator contract for launching and saving the saved `agile-focus-worktree` flow: the reference
document must state the literal-cwd phase contract, the working interim re-save procedure while the
documented verify+save path is blocked on `taskflow-r0p`, and the mergeModel registry check that
actually surfaces custom providers.

## ADDED Requirements

### Requirement: Launch recipe documents the literal-cwd contract

The launch recipe in `docs/plans/taskflow-pilot/agile-focus-worktree.md` MUST state that a phase
`cwd` is valid only as a literal absolute path: the taskflow validator rejects
`{args.repoCwd}`/`{args.worktreeCwd}` cwd interpolation with the error
`cwd argument must be declared with type relative-path`, and the builder's literal absolute cwds are
the only valid form.

#### Scenario: Recipe states the cwd contract

- **WHEN** an operator reads the launch recipe
- **THEN** it names the validator rejection `cwd argument must be declared with type relative-path`
  for interpolated phase cwds and states that literal absolute cwds are the only valid form

#### Scenario: Documented cwd form matches the builder

- **WHEN** the documented recipe is compared against the def built by `buildAgileFocusWorktreeDef`
- **THEN** every documented phase cwd is a literal absolute path, matching the builder's literal cwd
  fields for the worktree phases and the repo phases

### Requirement: Save step is marked blocked-on-taskflow-r0p with a working interim procedure

The documented verify+save step MUST be explicitly marked `blocked-on-taskflow-r0p` (flow-use
advisory in the taskflow fork) and MUST carry the working interim re-save procedure: rebuild the def
from the input JSON with the pinned builder export, write the user-scope flow store through a temp
file plus atomic rename with a `.bak` backup of the previous store file, and verify via a taskflow
list plus a launch smoke.

#### Scenario: Blocked step is named

- **WHEN** an operator reads the save step
- **THEN** it is marked `blocked-on-taskflow-r0p` and directs the operator to the interim procedure
  instead of the impossible verify+save pair

#### Scenario: Interim procedure is executable without hand-editing the store

- **WHEN** the interim procedure is followed on a fresh worktree
- **THEN** the def is rebuilt from the input JSON, the store write is temp+atomic-rename with a `.bak`
  backup, and `taskflow({ action: "list" })` plus a launch smoke prove the saved flow without any
  hand-edit of the store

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

The rewrite MUST preserve every string pinned by `tests/agile-focus-worktree-docs.test.mjs` — the
nine-phase order chain, exactly one plain argument-list block equal to the builder's arg keys,
`TF_MVP_PUSH=0` and `TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1` and the `60000` hook cap — and MUST NOT
introduce a `D:/tmp` path or the stale scope statement.

#### Scenario: Docs test stays green

- **WHEN** `tests/agile-focus-worktree-docs.test.mjs` runs against the rewritten document
- **THEN** all five pins pass, and the change's file set remains
  `docs/plans/taskflow-pilot/agile-focus-worktree.md` outside the OpenSpec artifacts

#### Scenario: Named full gate stays green

- **WHEN** `node --test tests/agile-focus-worktree-contract.test.mjs` runs after the rewrite
- **THEN** all 13 contract tests pass, unchanged from the baseline, because the gate reads the
  builder `.ts` and the existing change's `design.md`, not the rewritten document