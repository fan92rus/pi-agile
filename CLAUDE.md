# Project Instructions for AI Agents

This file provides instructions and context for AI coding agents working on this project.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->
## Beads Issue Tracker

This project uses **br (beads_rust)** for issue tracking. Run `br prime` to see full workflow context and commands.

> Note: be mindful of `.beads` state and coordinate issue-database changes with the campaign owner.

### Quick Reference

```bash
br ready              # Find available work
br show <id>          # View issue details
br update <id> --claim  # Claim work
br close <id>         # Complete work
```

### Rules

- Use `br` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `br prime` for detailed command reference and session close protocol
- Use `br remember` for persistent knowledge — do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   br sync --flush-only
   git add .beads/
   git commit -m "chore: sync beads data"
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->


## Where the instructions live

`AGENTS.md` is the authoritative file for this repository (workflow, review rules, the release
protocol, the two-repository contract). This file only repeats what an agent needs before reading it.
Details: `docs/WORKSPACE.md` (who owns which copy) and `docs/RELEASE.md` (the release protocol).

## Build & Test

```bash
npm install      # installs the vendored Taskflow tarballs committed in vendor/
npm test         # the full suite; --test-concurrency=4 is deliberate (RPC tests spawn real pi)
npm run vendor   # re-pack the Taskflow fork into vendor/ (after ANY change to the fork)
```

```powershell
.\release.ps1                 # check only: tree, static, tests, copies, package, live RPC, integrity
.\release.ps1 -Sync           # repair the live Pi install + skill copy + managed assets, then re-check
.\release.ps1 -Release 0.2.11 # strict check of a release at that version (never with -SkipTests)
```

Never `npm install pi-taskflow` from the registry: published `1.0.0` has no `launch()`. The only
supported `pi-taskflow` is the committed tarball in `vendor/`.

## Architecture Overview

- `extensions/pi-agile/` — the Pi extension. `index.ts` registers the `agile_run` tool, `campaign.ts`
  and `launch.ts` build the campaign definition, `taskflow-launch.ts` loads `pi-taskflow/host` and
  calls `launch()`.
- `workflows/` — the campaign engine (agile loop, merge, report check, analysis).
- `vendor/` — committed tarballs of the Taskflow fork (pinned by build stamp, refreshed by
  `npm run vendor`).
- `docs/plans/taskflow-pilot/` — the campaign plan and the Flow definition used at launch.
- `scripts/release-check.mjs` (+ `release-lib.mjs`) — the release gate; `release.ps1` is a thin
  Windows wrapper that returns its exit code.

## Conventions & Patterns

- Edit existing files with the edit tool — never `node -e`, `sed` or heredoc patchers (they have
  silently mangled Windows paths and CRLF here).
- Conventional Commits, staged file by file; never `git add -A` in a shared tree.
- Every command that can take longer than a few seconds gets an explicit timeout; long runs write to
  a log file under `D:/tmp` and the exit code is read without a pipe.

