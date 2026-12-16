# Spec Delta — agile-focus-spec-cycle

## ADDED Requirements

### Requirement: Blocked-review re-dispatch feedback

`work-author` SHALL read `{args.issueCwd}/.taskflow-mvp/gate-verdict.json` before implementing. When that artifact carries `verdict: "block"`, its `blockers` are the fix list for the dispatch: the worker repairs exactly those and MUST NOT re-run the whole accepted plan in their place. The blocker-mirror handoff (`ctx_read('work-blockers')`, then `{args.blockerDir}/work.json`) stays as the fallback when the artifact is absent or unparsable.

#### Scenario: Re-dispatch after a review block

- **WHEN** `work-review` has blocked and the gate re-dispatches `work-author`
- **THEN** the worker's first action is to read `.taskflow-mvp/gate-verdict.json` inside the issue worktree
- **AND** it changes exactly the files its named blockers require and reports each blocker as addressed

#### Scenario: Verdict artifact absent or passing

- **WHEN** the artifact does not exist, does not parse, or carries `verdict: "pass"`
- **THEN** `work-author` falls back to the blocker mirrors and implements the accepted plan
- **AND** it never reports a blocker caused by the missing artifact

#### Scenario: Prompt carries the instruction

- **WHEN** the source flow's `work-author` task text is inspected
- **THEN** it names `.taskflow-mvp/gate-verdict.json` and the fix-only-those-blockers rule
- **AND** the same instruction is present in the saved user-scope copy once it is re-saved

### Requirement: Agent phases carry an explicit idle watchdog

The four agent-running phases of the focus cycle — `plan-author`, `plan-review`, `work-author` and `work-review` — SHALL each declare `idleTimeout: 1500000` (25 minutes), so a subagent that produces no output for that long is killed as stalled instead of consuming its wall-clock `timeout`. The value MUST be accepted by the flow schema for both `agent` and `gate` phase types, and the def MUST still pass `validateTaskflow` and `verifyTaskflow` with zero issues.

#### Scenario: Watchdog declared on every agent phase

- **WHEN** the flow definition is loaded
- **THEN** each of the four phases carries `idleTimeout` equal to 1500000
- **AND** no other phase gains the key

#### Scenario: Definition still verifies

- **WHEN** `validateTaskflow` and `verifyTaskflow` run on the edited definition
- **THEN** both report success with an empty issue list

## MODIFIED Requirements

### Requirement: Owner boundaries and portable saved flow

`final` SHALL state explicitly that the flow performed no commit, push, `br close` or human approval and that the parent handles them. `final` MAY be a script phase instead of an agent phase; when it is, its printed output SHALL still carry the boundary statement and the evidence a downstream consumer reads — both review verdicts, the OpenSpec slug, blocker counts, the changed-file list, the gate status — so the merge stage's `{steps.focus.output}` input does not degrade. Absolute `issueCwd`/`blockerDir`/`gateCommand` rules and the caller-side pre-launch blocker reset SHALL be preserved. The source skill SHALL document the text-only wrapper contract, and the saved user-scope flow SHALL stay content-equal to the source; release sync remains owner-run.

#### Scenario: Final handoff

- **WHEN** both review cycles return PASS
- **THEN** the run's final output reports verdicts, commands and numbers and names commit, push, release sync and issue close as parent/owner steps
- **AND** no flow phase performs those steps

#### Scenario: Summary phase is a script

- **WHEN** the `final` phase is a script phase
- **THEN** it keeps `final: true` and its dependency edges, and its printed output carries the verdicts, slug, blocker counts, changed files and the boundary statement
- **AND** the phases that prompt an agent keep exactly their previous identity

#### Scenario: Saved flow check

- **WHEN** tests compare the saved `agile-focus` flow with the source JSON
- **THEN** they are deeply equal
- **AND** installed-copy equality is left to owner-run `release.ps1 -Sync`