# Tasks: worktree-root-prune

## 1. Root default

- [x] 1.1 `campaignWorktreeRoot` default: win32 → `C:\pi-agile-worktrees-<repoHash12>`,
      else tmpdir convention; `TF_MVP_WORKTREE_ROOT` names the parent under which the per-repo
      convention root is created; `worktreeRoot` input is the exact root and overrides everything;
      unusable default root falls back to tmpdir. Pin in
      tests/campaign-builder.test.mjs (or a new pin file): platform default, env override,
      input override, fallback.
- [x] 1.2 Pin the pin-set: any test destructuring the root convention keeps passing
      (tests/agile-campaigns.test.mjs:506 derives the tmpdir root — update to the new default
      or inject worktreeRoot in the fixture).

## 2. Prune script

- [x] 2.1 `scripts/prune-worktrees.mjs`: `--max-age-hours` (default 24), `--roots` (default:
      win32 `C:\pi-agile-worktrees-*` + tmpdir `pi-agile-worktrees-*`), `--dry-run`; newest
      inner mtime per leaf dir (bounded walk skipping node_modules and .git); delete leaf dir
      and `git worktree prune` in the owning repo derived from the leaf `.git` pointer; report
      deleted/kept counts; exit 0 on success, nonzero on real error.
- [x] 2.2 tests/prune-worktrees.test.mjs: aged leaf deleted + metadata pruned, fresh leaf kept,
      dry-run deletes nothing, --roots override, missing root is not an error.

## 3. Launch hook

- [x] 3.1 Campaign launch path spawns the prune script as a DETACHED fire-and-forget process
      before leaves start (wall-clock scan budget inside the script, failures invisible by
      contract); pin: launch never waits for the prune; focus-direct path untouched.

## 4. Docs and gates

- [x] 4.1 docs/CAMPAIGN.md: root location, override channels, prune semantics and the
      24h/4h-timeout safety argument; skills/agile-solve/SKILL.md one line if it names roots.
- [x] 4.2 `npx openspec validate --all --strict --no-interactive` green; full `npm run test:unit`
      green; fresh reviewer on the diff; commit + push + beads sync.