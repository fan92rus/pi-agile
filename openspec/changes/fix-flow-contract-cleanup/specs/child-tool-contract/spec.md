# Spec Delta

## Purpose

Bind every tool surface named in a flow definition, phase prompt, agent definition or operator
skill to the tool registry that child sessions actually resolve (native `read/write/edit/bash`,
`taskflow` where listed, blackboard `ctx_read/ctx_write/ctx_report/ctx_spawn`), and keep derived
user-scope flow copies content-equal to their repo source so prompts can never again instruct a
tool that does not exist in the session that runs them.

## ADDED Requirements

### Requirement: Flow tool lists name only resolvable child tools

All agent-phase `tools` arrays in `docs/plans/taskflow-pilot/agile-focus.json` and the
`buildAgileFocusWorktreeDef` builder SHALL name only tools that resolve in a child session: native
`read/write/edit/bash`, `taskflow` where listed, the injected pi-intercom tool `intercom`,
blackboard `ctx_read/ctx_write/ctx_report/ctx_spawn`, and `contact_supervisor` only when a
supervisor bridge is opted in. Audit-proven unresolvable names SHALL NOT appear.

#### Scenario: merge-agent tools are trimmed

- **WHEN** the merge-agent phase of the built worktree def is inspected
- **THEN** its `tools` array contains none of `ctx_grep`, `ctx_find`, `ctx_ls`, `ctx_shell`, `ffgrep`, `fffind`
- **AND** it still contains the resolvable names `bash`, `read`, `write`, `edit`, `intercom`, `ctx_read`

#### Scenario: work-author tools carry no codemode

- **WHEN** the work-author phase of the source flow is inspected
- **THEN** its `tools` array contains `read`, `write`, `edit`, `bash`, `ctx_read`, `ctx_write` and does not contain `codemode`

#### Scenario: no blacklisted name in any tools array

- **WHEN** every agent-phase `tools` array of both flow sources is scanned for `ctx_grep`, `ctx_find`,
  `ctx_ls`, `ctx_shell`, `ctx_edit`, `ffgrep`, `fffind`, `codemode`, `ctx_search`
- **THEN** the scan yields zero hits

#### Scenario: contract pins track the trimmed lists

- **WHEN** `node --test tests/agile-focus-worktree-contract.test.mjs tests/agile-focus-worktree-merge.test.mjs` runs
- **THEN** both merge-agent tools pins assert the trimmed list and exit 0

### Requirement: Prompt instructions never direct an unresolvable tool

Every phase task string in both flow sources SHALL NOT instruct the use of an audit-proven
unresolvable tool; the enforcement sentence naming them as NOT registered is the only permitted
mention. Tool-choice guidance SHALL state the proven registry wording: read via `ctx_read`, search
and run via bash, edit via `edit`.

#### Scenario: no directive hits across all phase prompts

- **WHEN** every phase task string of `docs/plans/taskflow-pilot/agile-focus.json` and the
  merge-agent task of the builder is scanned for blacklisted names outside the enforcement
  prohibition sentence
- **THEN** the scan yields zero directive hits

#### Scenario: residue ctx_edit sentence replaced

- **WHEN** the work-author task string is inspected
- **THEN** "Use ctx_edit for existing files" is gone and replaced by "Use edit for existing files"

#### Scenario: merge-agent task carries the registry wording

- **WHEN** the merge-agent task string is inspected after the fix
- **THEN** it directs searches and commands through bash and file edits through `edit`, and no longer
  names `ctx_grep`, `ffgrep`, `ctx_find`, `fffind`, `ctx_ls`, `ctx_shell` or `ctx_edit` as tools to use

### Requirement: Agent definitions match the proven registry

`~/.pi/agent/agents/worker.md` and `reviewer.md` SHALL NOT assert the ctx/ff family is available,
SHALL NOT list audit-proven unresolvable names as tools to use, and SHALL NOT instruct escalation
paths taskflow children lack (`contact_supervisor` without a supervisor bridge). Their guidance
SHALL match the proven registry wording and state the no-escalation fact: blockers are recorded
through the blackboard and the task report.

#### Scenario: availability assertion is gone

- **WHEN** both files are searched for the assertion "they ARE available" and for directive
  mentions of the blacklisted names
- **THEN** neither file contains the availability assertion or any directive mention of a blacklisted name

#### Scenario: registry wording present in both definitions

- **WHEN** the tool guidance of `worker.md` and `reviewer.md` is inspected
- **THEN** each states that only `ctx_read/ctx_write/ctx_report/ctx_spawn` resolve among the ctx family
- **AND** each names the no-escalation fact (record blockers via the blackboard/report)

### Requirement: codemode has a single truth — not registered

`codemode` SHALL be removed from the work-author `tools` array and the presence pin in
`tests/agile-focus-openspec.test.mjs` SHALL be replaced by an absence assertion, so the whitelist,
the enforcement wording and the test all state one truth: `codemode` never resolves in child
sessions.

#### Scenario: pin inverted and green

- **WHEN** `node --test tests/agile-focus-openspec.test.mjs` runs
- **THEN** the work-author codemode assertion checks absence and the file exits 0

#### Scenario: re-adding codemode reddens the pin

- **WHEN** `codemode` is re-added to the source flow's work-author tools and the test reruns
- **THEN** the pin exits non-zero naming the codemode absence violation

### Requirement: Saved user-scope copies stay content-equal to their source

The saved `~/.pi/agent/taskflows/agile-focus-worktree.json` SHALL be regenerated from the builder
(ten phases incl. `worktree-gate`, trimmed merge-agent tools), and a repo test SHALL fail when the
saved copy diverges in phase set or order, agent tool lists, or prompt tool wording. The saved
`agile-focus.json` copy SHALL be resynced in the same pass, since the F3 source edit makes the
existing equality pin (`tests/agile-focus-openspec.test.mjs:326`) red otherwise.

#### Scenario: drift pin green after resync

- **WHEN** the drift-pin test runs against the resynced saved copy
- **THEN** it exits 0 and the saved copy passes `verifyTaskflow` with zero issues

#### Scenario: drift mutation reddens the pin

- **WHEN** the saved worktree copy is mutated in a throwaway fixture (e.g. the `worktree-gate`
  phase removed or an unresolvable tool name re-inserted into the merge-agent tools) and the pin runs
- **THEN** the pin exits non-zero naming the divergence

#### Scenario: agile-focus saved copy stays equal

- **WHEN** `node --test tests/agile-focus-openspec.test.mjs` runs after the source edit
- **THEN** the saved-vs-source equality test ("saved user-scope flow is content-equal to the source") passes

### Requirement: Skill wording states the true search surface

`skills/agile-solve/SKILL.md` SHALL NOT claim that `ctx_grep`, `ctx_search`, `ffgrep` or `fffind`
are allowed in the flow's search phases; the sentence SHALL be rewritten to the proven registry
wording (searches via bash; the only ctx-family tools are `ctx_read/ctx_write/ctx_report/ctx_spawn`).
The edit SHALL preserve the surrounding skill-shape pins: the focus-slice headings, the banned
identifier rules of `tests/agile-focus-openspec.test.mjs` and the skill dependency gate.

#### Scenario: skill no longer asserts unregistered tools

- **WHEN** `skills/agile-solve/SKILL.md` is searched for `ctx_grep`, `ctx_search`, `ffgrep`, `fffind`
- **THEN** no sentence presents them as allowed in the flow

#### Scenario: skill-shape pins stay green

- **WHEN** `node --test tests/agile-focus-openspec.test.mjs tests/skill-dependency-gate.test.mjs` runs
- **THEN** both files exit 0

### Requirement: Gates stay green and the pin is test-only

The full unit gate `npm run test:unit` and `openspec validate --all --strict --no-interactive --json`
SHALL pass after the change. The drift pin SHALL live under `tests/` so the existing
`test:unit` glob includes it; `package.json` SHALL NOT change.

#### Scenario: full gate green

- **WHEN** `npm run test:unit` runs on the post-change tree
- **THEN** it exits 0 with the new drift pin included and `package.json` unchanged in the diff

#### Scenario: openspec strict validation green

- **WHEN** `openspec validate --all --strict --no-interactive --json` runs
- **THEN** it reports zero validation errors