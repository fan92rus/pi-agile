# Proposal

## Why

The worktree/cleanup test family fails deterministically inside host-spawned campaign processes and passes standalone: the spawned bash for the repo-owned `.taskflow/setup.sh` fixture receives an env whose PATH lacks `/usr/bin`, so `mkdir` on line 3 of the fixture script exits 127 ("line 3: mkdir: command not found", `.taskflow-mvp/post-merge-gate.log` of run mxoevavj; both failures identical). The same ambient-PATH dependence exists in sibling spawns (bare `'git'` in `cleanup.mjs`'s rescue block), even though `preflight.mjs` already documents "Runner PATH can transiently lose git" for the git boundary.

## What Changes

- Make `.taskflow/setup.sh` execution inside `prepareWorkspace` independent of ambient PATH: resolve/launch the shell through the existing `resolveBash` absolute Git Bash probe (`docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`, same pattern as the bare-bash pin in `lib/test-command.mjs`) and ensure the script's own command lookup (coreutils like `mkdir`) cannot depend on the inherited PATH. Exact env-augmentation strategy is left to the implementation increment.
- Pin the fix with a regression test that runs `prepareWorkspace` (via the preflight entry, as `tests/preflight-deps.test.mjs` does) with an explicitly stripped PATH env and asserts success plus the installed-dependency effect.
- Audit sibling spawns in `workspace-prepare.mjs` / `cleanup.mjs` for the same ambient-PATH dependence and fix them in the same pass: the three bare `'git'` spawns in `cleanup.mjs` (rescue block) move to the exported `spawnGit`/absolute-git boundary; `workspace-prepare.mjs` was audited and has no direct bash/git spawn beyond `spawnGit`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `isolated-focus-runs`: the "Worktree isolation" capability gains a requirement that dependency-setup execution (` .taskflow/setup.sh`) does not depend on ambient PATH, and that workspace cleanup spawns resolve their binaries through the absolute-binary boundary. Existing scenarios (fresh per-worktree install, fail-closed campaign-start gate) keep their behavior.

## Impact

- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` — `defaultRunTool`/setup-script spawn path (`prepareWorkspace`), the only place that runs `.taskflow/setup.sh`.
- `docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs` — rescue-block git spawns (lines ~124–130).
- `tests/preflight-deps.test.mjs` (or a sibling test file) — new stripped-PATH regression test; included by `npm run test:unit`.
- Untouched by contract: `extensions/pi-agile/index.ts` (owned by pi-agile-3tv6), `vendor/`, `.beads` history files. No public signature of `prepareWorkspace` changes; the injectable `runTool` seam stays.