# Agent Instructions

This project uses **bd** (beads) for issue tracking. Run `bd prime` for full workflow context.

## Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work atomically
bd close <id>         # Complete work
bd dolt push          # Push beads data to remote
```

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**
```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**
- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   bd dolt push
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

## Release and the two repositories

This project ships with a **Taskflow fork** (`D:\Documents\Repositories\taskflow`). pi-agile imports
`pi-taskflow/host` from its own `node_modules`, which is filled from committed tarballs in
`vendor/`. Details: `docs/WORKSPACE.md` (who owns which copy) and `docs/RELEASE.md` (the protocol).

```powershell
.\release.ps1              # check only: tree, static, tests, copies, package, live RPC, integrity
.\release.ps1 -Sync        # repair the live Pi install + skill copy + managed assets, then re-check
npm run vendor             # re-pack the fork into vendor/ (REQUIRED after any fork change)
```

Rules that keep the machine honest:

- **Change the fork → rebuild → `npm run vendor` → `npm install`.** A stale `vendor/` is a red gate.
- **Never hand-edit derived copies** (`~/.pi/agent/git/...`, `~/.agents/skills/agile-solve`,
  `.pi/taskflows/tf`). Fix the source, then `-Sync`.
- **Never add `npm:pi-taskflow` back** to Pi's `settings.json`: the registry `1.0.0` has no
  `launch()`, and a second taskflow package only adds a `Tool "taskflow" conflicts with …`
  diagnostic — which definition then wins follows load order, not your intent.
- **Push the fork to `fork`**, never to `origin` (that is upstream `heggria/taskflow`).
- Commit `vendor/*.tgz` (~1.1 MB): a fresh clone must install without the fork being present.
