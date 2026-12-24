# Spec Delta

## MODIFIED Requirements

### Requirement: single-writer guard per repository

The `agile_focus` and `agile_fast` entries SHALL refuse to launch while another live run whose flow name starts with `agile-focus`, `agile-fast` or `agile-campaign-` exists for the same repository, naming the live run. The guard lands on these entries only; other launch paths stay unguarded.

#### Scenario: liveness and repository scoping

- **WHEN** the guard scans candidate runs
- **THEN** liveness follows the existing probe semantics (status running, signal-0 probe with EPERM counting alive, freeze-zombie predicate as tie-breaker) and repository scoping reads the run-state `cwd` field, falling back to the baked `repoCwd` argument for external-repo campaigns

#### Scenario: second base launch while live

- **WHEN** a launch is requested while an earlier `agile-focus` run is live for the same repo
- **THEN** the request is refused with an error naming the live run, and no run is created

#### Scenario: direct launch while a campaign is live

- **WHEN** a launch is requested while an `agile-campaign-*` run is live for the same repo
- **THEN** the request is refused with an error naming the live run

#### Scenario: fast launch while any focus-family run is live

- **WHEN** a launch is requested through `agile_focus` or `agile_fast` while a live `agile-focus`, `agile-fast` or `agile-campaign-*` run exists for the same repo
- **THEN** the request is refused with an error naming the live run, and no run is created

#### Scenario: dead or unrelated runs do not refuse

- **WHEN** the only matching runs are dead (probe dead and not freeze-zombie) or carry a foreign flow name, or belong to another repository
- **THEN** the launch proceeds