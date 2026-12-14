# Spec Delta — isolated-focus-runs

## ADDED Requirements

### Requirement: Reused leaf worktree self-heals onto fresh main only when it holds no new work

When an existing leaf worktree is reused for a NEW run, the workspace boundary (`acquireWorkspace` → `reuseExistingWorktree`) MUST reset the worktree to the fresh main tip if and only if its branch carries zero commits beyond `origin/main` and its working tree is clean. A reuse with uncommitted changes or real commits beyond `origin/main`, or one where `origin/main` cannot be resolved, MUST keep the existing salvage-and-repoint behavior; no path may destroy work.

#### Scenario: Stale-base reset on clean zero-ahead reuse

- **WHEN** a new run reuses an existing leaf worktree whose branch has zero commits beyond `origin/main` and a clean tree
- **THEN** the branch is reset to the fresh main tip and the worktree HEAD equals that tip

#### Scenario: Branch with real work stays untouched

- **WHEN** the reused branch carries at least one commit beyond `origin/main`
- **THEN** the worktree is left untouched, its HEAD keeps the prior-run commit, and that commit remains reachable

#### Scenario: Existing preservation behavior survives where origin/main is absent or work is dirty

- **WHEN** a reuse has uncommitted changes, or the repository has no resolvable `origin/main`
- **THEN** the existing salvage-patch/repoint path applies unchanged and existing preflight-worktree pins stay green

## MODIFIED Requirements

### Requirement: Base focus flow stays unchanged

The system MUST keep the saved `agile-focus` definition as the single composition target for the isolated path, invoking it by reference rather than copying or editing its phases; the base flow's phase set is exactly what its source declares (seven phases after this change) and remains text-only.

#### Scenario: Isolated path launches

- **WHEN** an isolated focus run is started
- **THEN** the saved `agile-focus` definition is invoked by reference, no phase is copied into the outer def, and no base phase id appears in the serialized outer def

#### Scenario: Direct focus run remains available

- **WHEN** a direct `agile-focus` run is started without the worktree option
- **THEN** it behaves as before: text-only input, no worktree, no commit, no push and no issue close, including its inherited log example