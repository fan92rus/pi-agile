# Spec Delta

## Purpose

Integrity invariants for the leaf engine's public contracts: builder input interfaces declare every field they read, operator docs match the pinned argument table, child-process spawns are bounded, the command parser round-trips quoted tokens, guardrail negation detection covers common forms, and test fixtures carry only consumed keys.

## ADDED Requirements

### Requirement: Def input interfaces declare every field their builders read
The `AgileFocusWorktreeDefInput` interface in `docs/plans/taskflow-pilot/agile-focus-worktree.ts` SHALL declare all five fields its builder body already reads — `epicBranch`, `thinking`, `epicWorktree`, `epicLock`, `allowNoWork` — and the built def's runtime shape SHALL be byte-equivalent to before the declaration change. No interface in that module may omit a field its builder reads.

#### Scenario: Full-field input bakes correctly
- **WHEN** `buildAgileFocusWorktreeDef` receives an input carrying all five previously undeclared fields (e.g. `epicBranch`, `allowNoWork`)
- **THEN** the def bakes the corresponding bindings (e.g. `TF_MVP_BASE_REF={args.epicBranch}` when `epicBranch` is present) and the contract-test pin asserting the declarations passes

### Requirement: Operator docs state the actual argument count
`docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` SHALL describe the locked def argument table as fifteen names matching `Object.keys(buildAgileFocusWorktreeDef(...).args)` / the pinned `EXPECTED_ARGS`, and MUST NOT contain the stale counts "eleven" or "(11)" for that table.

#### Scenario: Doc count equals builder arg keys
- **WHEN** a docs-sync assertion extracts the argument-name list block from `docs/CAMPAIGN.md` and counts it
- **THEN** the count equals the builder's arg-key count (15), and neither doc retains a stale count string

### Requirement: Dead declarations, paths and leftovers are removed without behavior change
`CampaignInput.debug` and its pass-through at the `buildCampaignDef` call site SHALL be removed while the env-scoped `TASKFLOW_DEBUG` window keeps working; the unreachable `TF_MVP_ACTIVE_WORKTREES` sibling-refresh block in `merge.mjs` SHALL be removed; the leftover `filesProblems` surface SHALL be removed from the leaf-fields parser output and its readers. All previously pinned behaviors (debug-window test, group fixture tests) MUST stay green.

#### Scenario: Debug window survives declaration removal
- **WHEN** the launch runs with `debug: true` after the dead field removal
- **THEN** `TASKFLOW_DEBUG=1` is still set only for the detached-launch window and restored afterwards (existing pin test passes)

### Requirement: Every child spawn in merge-gate and gates helpers carries an explicit timeout
Every `spawnSync` call in `merge-gate.mjs` and the `gates.mjs` helpers SHALL pass an explicit `timeout`: 30000 ms for git-class spawns, 1500000 ms for gate/test-runner class spawns. Phase-template budgets MUST NOT change.

#### Scenario: Source-level timeout pin
- **WHEN** a campaign-timeouts-style assertion reads the two script sources
- **THEN** every spawn call site in them carries a `timeout` option with the required constant, and an unbounded spawn fails the assertion

### Requirement: Legacy merge rebase aborts on conflict
The legacy rebase step in `merge.mjs` SHALL run `git rebase --abort` before propagating a failure when the rebase exits non-zero, matching the focus-merge path's cleanup. The pre-clean normalize window (r8-F12) is review-only: a fix lands only with a demonstrated reachable defect; otherwise the audited no-change decision is recorded in the report.

#### Scenario: Failed legacy rebase leaves no in-progress state
- **WHEN** the legacy `rebase <baseSha>` step fails in the merge path
- **THEN** an abort is attempted before the error propagates, and the pinned assertion covering that call site passes

### Requirement: Command parser preserves quoted multi-word tokens
`parseCommand` and its shell-mode execution path SHALL deliver a quoted multi-word token such as `npm run "test unit"` to the child process as exactly one argument; tokens MUST NOT be regrouped by unquoted shell joining.

#### Scenario: Quoted token survives parse and spawn
- **WHEN** `parseCommand('npm run "test unit"')` runs and the parsed command is spawned through the shell path
- **THEN** the child receives `run` and `test unit` as two arguments (the quoted token intact), asserted by a pinned test case

### Requirement: Guardrail negation detection covers common negative forms
The guardrail `NEGATED` list in `inline-leaf.mjs` SHALL recognize the additional common negations demonstrated by audit probes (at minimum `cannot`, plus contractions/futures of the same class) so prohibitive text is not read as a requirement, while clause-scoped negated controls keep passing without false flags.

#### Scenario: Prohibitive text with an uncovered negation
- **WHEN** acceptance text says "workers cannot run git push" and conflicts with a prohibition rule
- **THEN** `guardrailConflict` flags the conflict instead of reading it as a requirement, and the existing control cases stay green

### Requirement: Test fixtures carry only consumed keys
The four test fixtures that set `mergeLock` (`tests/leaf-fields-parser.test.mjs`, `tests/workspace-boundary.test.mjs`, `tests/agile-focus-worktree-worktree.test.mjs`, `tests/epic-planning.test.mjs`) SHALL NOT set it: the decision is to drop, since no builder reads the key and consuming it would widen the public input surface. Existing group tests MUST stay green after removal.

#### Scenario: Fixture keys match consumed inputs
- **WHEN** the fixture-group tests run after the key removal
- **THEN** all four files pass and a pin asserts none of them sets an unconsumed `mergeLock` key

### Requirement: Parallelism wording uses one public term in user-facing text
User-facing validation error text for the parallelism knob SHALL name the same term as the public tool schema (`maxParallel`, per `extensions/pi-agile/index.ts`); internal identifiers such as `CampaignInput.concurrency` and doc prose touched by this change MUST use that single term consistently.

#### Scenario: Out-of-range value names the schema term
- **WHEN** a launch passes parallelism 5 (out of the 1–4 range)
- **THEN** the thrown message names `maxParallel`, and the pinned assertion on the exact message passes