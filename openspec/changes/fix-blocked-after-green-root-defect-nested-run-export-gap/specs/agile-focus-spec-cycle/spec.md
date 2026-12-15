# Spec Delta — agile-focus-spec-cycle

## ADDED Requirements

### Requirement: Work-review verdict is an agent-written artifact

The `work-review` phase MUST write its verdict object (`verdict`, `blockers`) to `<issueCwd>/.taskflow-mvp/gate-verdict.json` during its turn, independently of stdout schema parsing; `persist-verdict` keeps binding `{steps.work-review.json}` on the pass path with its fail-open contract unchanged.

#### Scenario: Block outcome persists the artifact

- **WHEN** `work-review` returns verdict `block`
- **THEN** `<issueCwd>/.taskflow-mvp/gate-verdict.json` exists, parses as a JSON object with `verdict: "block"` and a `blockers` array, even if the engine's global latch later skips `persist-verdict`

#### Scenario: Unparsed stdout still leaves the artifact

- **WHEN** the agent's stdout output fails schema validation while its artifact write succeeded
- **THEN** the verdict object remains on disk in `.taskflow-mvp/gate-verdict.json` and is exported by cleanup as a run-scoped evidence artifact

#### Scenario: Pass-path binder unchanged

- **WHEN** `work-review` passes with a parseable verdict JSON
- **THEN** `persist-verdict` still writes the same object to `.taskflow-mvp/gate-verdict.json`, and no phase order, id or `dependsOn` edge in the flow changes