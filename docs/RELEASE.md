# Release protocol

Everything here is a command you can run and a result you can check. If a step cannot be verified,
it is not a step.

## Entry points

```powershell
.\release.ps1                        # check only; changes nothing. exit 0 green, 1 red, 2 could not run
.\release.ps1 -Sync                  # repair derived copies, then re-check
.\release.ps1 -Release 0.2.11         # strict: version must already be bumped in package.json + CHANGELOG
.\release.ps1 -SkipTests             # fast iteration: skips layers 3 and 6. Never for a real release.
```

`release.ps1` is a thin wrapper: all logic is `scripts/release-check.mjs` (tested by
`tests/release-check.test.mjs` on throwaway repositories). It calls `node` directly and returns
`$LASTEXITCODE`, because on Windows PowerShell 5.1 `Start-Process -PassThru` can leave `ExitCode`
empty — which silently turned a failed gate into `exit 0`.

## Layers

| # | Layer | Green means |
|---|---|---|
| 1 | tree | committed, no uncommitted/untracked entries, in sync with `origin` |
| 2 | static | `node --check` on every `.mjs`, every flow JSON parses, every relative import resolves |
| 3 | tests | `npm test` |
| 4 | copies | dev == live Pi install == skill copy == managed assets, by content hash |
| 5 | package | everything the plugin imports is inside the `npm pack` tarball |
| 6 | live | the RPC campaign test runs against the **installed** plugin |
| 7 | integrity | version ↔ CHANGELOG, no duplicate sections, br sync --flush-only committed, `vendor/` fresh |

Layer 4 is skipped while layer 1 is red: a dirty tree is not one definite tree to compare against.
A skipped layer prints `[SKIP]` and is counted apart from the green ones — an unchecked layer never
reads as checked. Layer 7's `vendor/` check compares per-file content digests (with `package.json`
compared as key-sorted JSON, because pnpm's `workspace:*` rewrite varies key order), re-packing the
fork; a stale vendored Taskflow is a red release, not a warning.

## Before a release

1. **Fork changes are built and vendored.**

   ```bash
   cd D:/Documents/Repositories/pi-agile && npm run vendor:sync
   ```

   One command: builds the fork (all three packages), stamps `build-info`, packs `vendor/`, reinstalls,
   and verifies with `vendor-taskflow.mjs --check`. It refuses to vendor from a dirty fork (except
   `.beads/` bookkeeping) — commit or stash fork changes first. `pnpm` is not on PATH on this machine —
   `vendor:sync` uses `corepack pnpm` internally. `npm run vendor` decides staleness by
   content: it compares the fork's `build-info.json` stamp with `HEAD` and refuses only when the range
   between them changes a path that can alter packed output — it names the drifting paths and stops, so
   a forgotten rebuild cannot be vendored, while bookkeeping-only commits (e.g. `.beads/` state) pass.

2. **Version and changelog.** Bump `package.json`, add `## X.Y.Z` to `CHANGELOG.md`. Do not leave two
   `### Fixed` sections under one version (the gate catches it).

3. **Commit tracker state.** Run `br sync --flush-only`, then `git add .beads/` and commit; layer 7 checks it.

4. **Gate green from a clean tree.**

   ```powershell
   .\release.ps1 -Release X.Y.Z
   ```

5. **Push both repositories.**

   ```bash
   git push origin main                     # pi-agile
   cd ../taskflow && git push fork main     # the fork (origin is upstream — never push there)
   ```

6. **Sync the live install and prove it.**

   ```powershell
   .\release.ps1 -Sync
   ```

   `-Sync` fast-forwards the live clone, mirrors the skill copy and the managed assets, then
   re-measures. A sync that does not converge is a failed sync (exit 1). It uses
   `git pull --ff-only`: a diverged clone is refused — your work in the install is never destroyed —
   and a clone that is merely ahead fails the post-sync comparison instead of being reset.

## When a layer is red

| Layer | Fix |
|---|---|
| 1 | commit or `git pull --ff-only`; unpushed commits are red on purpose |
| 2 | read the file/line the gate prints; a dangling import is a real break |
| 3 | `npm test`; never release on red |
| 4 | `.\release.ps1 -Sync`; if it reports `git pull FAILED`, the live clone has local commits — inspect it |
| 5 | the gate names the file that is imported but not shipped: add it to `files` in `package.json` |
| 6 | the campaign test stages `PI_AGILE_PLUGIN_ROOT`; a failure here means the installed plugin is broken |
| 7 | bump the version, fix the changelog, commit `.beads`, run `npm run vendor` |

## Never

- Never hand-edit the live install, the skill copy or the managed assets — they are derived. Fix the
  source, then `-Sync`.
- Never `git add -A`: other work may be sitting in the tree. Add the paths of this wave.
- Never push the fork to `origin` — that is upstream.
- Never release with `-SkipTests`.
