# Spec Delta

## MODIFIED Requirements

### Requirement: Epic leaves use isolated focus runs

The system MUST dispatch every eligible open leaf of a br epic through one isolated focus run per leaf and MUST NOT start the old inline leaf engine for those leaves.

#### Scenario: Campaign start

- **WHEN** `agile_run action=start` is called for an epic with open leaves
- **THEN** each selected leaf is represented by a worktree-backed run that composes the saved text-only `agile-focus` flow with exactly `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource`, `planSeed` and `scriptCwd` bound: the first seven from the caller-supplied task text, and `scriptCwd` from the flow-owning repo root (the pi-agile install path) baked at campaign-build time

#### Scenario: Campaign plan

- **WHEN** `agile_run action=plan` is called
- **THEN** the dry-run snapshot lists the same leaf ids, acceptance and dependencies as the engine will use on start