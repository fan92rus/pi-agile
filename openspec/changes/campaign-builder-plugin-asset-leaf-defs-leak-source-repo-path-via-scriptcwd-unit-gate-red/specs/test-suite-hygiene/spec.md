# Spec Delta

## Purpose

Contract that this repo's own campaign-builder test gate proves what it claims about the argument
defaults baked into plugin-asset leaf defs: plugin-derived absolute paths (the `flowSource` plugin
JSON and the `scriptCwd` flow-owning repo root) are legitimate and exempt from the source-repo-root
leak check, while any other argument default carrying an absolute path into the source repository —
bare or with a path suffix — or a legacy `tf-leaf-mvp` workspace path is rejected. The exemption is
value-exact, so the check is never satisfied by deleting or over-broadening it.

## ADDED Requirements

### Requirement: The campaign-builder leak check exempts plugin-derived path defaults without losing its teeth

The campaign-builder argument-defaults leak check SHALL exempt the plugin-derived `scriptCwd` and
`flowSource` defaults (absolute paths into the flow-owning repo) and reject any other argument
default holding an absolute source-repository path, bare or prefixed, or a `tf-leaf-mvp` workspace
path. The exemption removes only the complete plugin-derived default value, not the repo root as a
prefix. Product code is unchanged.

#### Scenario: Plugin-asset leaf defs pass the leak check

- **WHEN** the campaign builder builds trusted worktree leaf defs from plugin assets and the test
  serializes the baked argument defaults of the outer def and every leaf def
- **THEN** the leak check passes, because the `scriptCwd` and `flowSource` defaults (plugin-derived
  absolute paths) are exempted, and the leaf-defs test exits green

#### Scenario: A suffixed source-repo-root value in a non-exempt argument is rejected

- **WHEN** an argument other than `flowSource` or `scriptCwd` carries a default that is the source
  repository root followed by a path suffix (for example `<repoRoot>/npm run gate`)
- **THEN** the leak check rejects it, because the exemption removes only the complete bare-repo-root
  default and the suffixed occurrence remains for the assertion to match

#### Scenario: A legacy tf-leaf-mvp workspace path is rejected

- **WHEN** an argument default contains a `tf-leaf-mvp` workspace temp path
- **THEN** the leak check rejects it, preserving the existing regression canary