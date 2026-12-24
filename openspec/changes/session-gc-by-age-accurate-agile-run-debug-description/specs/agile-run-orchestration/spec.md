# Spec Delta

## ADDED Requirements

### Requirement: The agile_run debug option description states the cleanup contract accurately

The `agile_run` tool schema's `debug` parameter description SHALL NOT claim that normal runs delete session
transcripts. It SHALL state that transcript cleanup depends on the Taskflow fork's run-lifecycle wiring (best-effort,
in-process terminal cleanup) and that `scripts/session-gc.mjs` exists as a backstop for orphaned child transcripts.

#### Scenario: The unconditional-deletion claim is gone

- **GIVEN** the repository tree at `extensions/pi-agile/index.ts`
- **WHEN** a test reads the `agile_run` `debug` parameter description from the schema source
- **THEN** the description contains no claim that normal runs delete transcripts

#### Scenario: The fork-wiring dependence and the GC backstop are named

- **GIVEN** the repository tree at `extensions/pi-agile/index.ts`
- **WHEN** a test reads the `agile_run` `debug` parameter description from the schema source
- **THEN** the description states that cleanup depends on the fork's run wiring and names `scripts/session-gc.mjs`
  as the backstop