# Spec Delta

## ADDED Requirements

### Requirement: Saved-flow staleness remedy

When the source flow `docs/plans/taskflow-pilot/agile-focus.json` and the saved user-scope copy diverge, the content-equality test SHALL fail until the copy is re-synced from source. Re-sync — an owner-run re-save from source, or `release.ps1 -Sync` — is the only remedy; the assertion SHALL NOT be weakened and the test SHALL NOT be skipped. A completed re-sync SHALL be recorded in the saved-flow metadata, naming the source change that forced it.

#### Scenario: Stale copy reddens the gate

- **WHEN** the source flow gains an argument (e.g. `scriptCwd`) and the saved user-scope copy is not re-synced
- **THEN** `node --test tests/agile-focus-openspec.test.mjs` exits non-zero on the content-equality test
- **AND** the failure is attributable to the stale copy, not to an assertion defect

#### Scenario: Re-sync restores the gate without test edits

- **WHEN** a stale saved copy is re-synced from source (owner-run re-save or `release.ps1 -Sync`)
- **THEN** the same gate command exits 0 with the content-equality test passing unchanged
- **AND** no assertion is weakened, no test is skipped, and the copy is deep-equal to the source JSON

#### Scenario: Re-sync is recorded

- **WHEN** a re-sync completes
- **THEN** the saved-flow metadata records the purpose and names the source change that forced the re-sync
- **AND** the remedy is auditable from the saved-flow directory alone