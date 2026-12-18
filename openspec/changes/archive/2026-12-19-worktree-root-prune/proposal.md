# Change: worktree-root-prune

## Why

Campaign leaf worktrees live in `os.tmpdir()/pi-agile-worktrees-<hash>` — on this machine
`D:\temp`, which is an HDD and gets cleaned by OS/tool sweeps: live and retained-on-failure
worktrees can vanish under a running campaign and disappear silently after it. The owner
chose (2026-12-18): put the root on the system SSD (`C:`, disk 1; `C:\` is user-writable)
as a persistent sibling root, and add cleanup that deletes leaves older than one day
automatically.

## What changes

- **Default worktree root moves to the SSD**: `campaignWorktreeRoot` defaults to
  `C:\pi-agile-worktrees` on win32 (layout `<root>/<repoHash12>/<leafId>`, unchanged shape),
  overridable by the existing `worktreeRoot` input and by `TF_MVP_WORKTREE_ROOT`; non-win32 or
  an unusable root falls back to the old tmpdir convention (fail-open).
- **New script `scripts/prune-worktrees.mjs`**: deletes leaf dirs whose newest inner mtime is
  older than the max age (default 24h, `--max-age-hours`), across the configured roots
  (default: the SSD root plus legacy `tmpdir/pi-agile-worktrees-*`), with `--dry-run`.
  Deletion removes the leaf dir and prunes its git worktree metadata (`git worktree prune`).
- **Opportunistic sweep**: campaign launch runs the prune best-effort before leaves start;
  a prune failure never blocks the launch.

## Out of scope

- Scheduled-task registration on the machine (system change; the script plus launch hook are
  the automatic path, manual/Task-Scheduler use is documented but not performed here).
- Focus-direct launches (they create no worktrees) and the wrapper's epic-lock layout.
- Retention policies finer than age (per-campaign status, capacity quotas).

## Safety note

A running leaf is written continuously, so its newest inner mtime stays fresh; campaign launch
timeout (default 4h) bounds any live leaf far below the 24h age, so the age rule cannot eat a
live leaf. Retained-on-failure worktrees go idle immediately and become prunable.