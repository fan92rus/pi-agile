# Change: shared-workspace-pool

## Why

Every campaign leaf creates a fresh git worktree and resolves dependencies from scratch. Measured
on `C:\Dev\Relampa` (1886 tracked files, `setup.sh` = `flutter pub get`): a cold worktree costs
`add` 4.05–8.81 s plus `pub get` 8.34–25.71 s, while the same slot warm costs 4.17–4.46 s. The
dominant per-leaf cost is dependency resolution in a cold worktree, not the checkout. A pool of
prepared slots — shared by every launch, grown on demand, deleted when idle for a long time —
removes that cost.

**Scope of the value claim:** the saving is real only where dependency setup is expensive. On
`C:\Dev\Relampa` it is ~21.4 s per leaf; on `C:\Dev\pi-agile`, whose `setup.sh` marker-skips and
junctions `node_modules` from the base, the whole prepare is 1.49 s fresh / 1.03 s reused, so the
pool saves ~0.46 s per leaf there. The pool is therefore justified by heavy-setup repositories and
must not be sold as a general speedup.

## What changes

- **Pool root per repository** under the same parent ladder as the campaign worktree root
  (`TF_MVP_WORKTREE_ROOT`, else the platform default): `<parent>/pi-agile-pool-<repoHash12>`,
  slots `slot-00..slot-NN`. The prefix is deliberately not `pi-agile-worktrees-`, so
  `scripts/prune-worktrees.mjs` never scans it.
- **A campaign leaf acquires a slot at launch** (epic-campaign leaves; tasks-mode and direct launches are excluded, see Out of scope) and bakes the slot path into the def. The worktree path is
  an argument of every leaf phase (`agile-focus-worktree.ts` `worktreeCwd`), so it cannot be
  resolved later by `workspace-prepare`. Lease acquisition lives in the launch path, not inside
  `buildCampaignDef`, whose contract forbids materializing runtime artifacts.
- **Exhaustion grows the pool**: when no unleased slot exists the launcher creates a new slot. A
  leaf never falls back to a non-pool path — there is no second path to fall back to.
- **Release returns the slot to the pool**: tracked modifications reset, the leaf branch deleted
  after the slot is switched off it, git-ignored state removed except the repository-declared
  dependency cache, and the directory itself kept.
- **Idle slots are deleted** by a pool GC once they pass the idle threshold with no lease and no
  quarantine; the GC deregisters the worktree before removing the directory. The GC runs at launch
  the way the worktree prune does — detached and best-effort, never blocking a campaign.
- **docs/CAMPAIGN.md** documents the pool root, the lease-at-launch acquisition and the release semantics.
- **Enabled by default**, `TF_MVP_WORKTREE_POOL=0` disables it.

## Savings model

Within one campaign each leaf holds its own slot, so there is no intra-campaign reuse: the saving
is `poolSize × per-leaf` per campaign, and it accrues **across** campaigns, because a slot released
by one campaign is acquired warm by the next. A pool that is never reused costs only disk, bounded
by the idle threshold.

## Out of scope

- Epic worktrees: the epic branch is the work, and REATTACH re-adds onto the surviving tip. The
  savings claims cover campaign leaves only.
- Direct/focus-only launches, which derive their own worktree path outside the campaign builder.
- Tasks-mode launches (`agile_run` with a task list): they keep today's `<root>/<leafId>` worktree derivation; the pool covers epic-campaign leaves only (acceptance pin: tasks-mode and direct-launch paths keep today's worktree behavior unchanged).
- The existing legacy worktrees (measured 12 directories under the legacy `D:\Temp` root for
  pi-agile, 72 registrations for Relampa): they pre-date the pool, and cleaning them up is a
  separate decision. A cold campaign pays the full fresh cost; no migration is implied.
- Cross-repository slot sharing: the pool key is the repository path.
- Copying dependency trees between slots. The pool keeps the tree in place; seeding `.dart_tool`
  into a fresh worktree is a separate and cheaper mechanism, not part of this change.

## Assumptions

- **Default-on with a kill switch.** The pool is a cache, never the source of truth: the worst
  case a slot can produce is today's behaviour (destroy the slot, recreate it at the same path).
- The dependency cache that survives release is **declared by the repository** (`.taskflow/`
  contract, symmetric to `setup.sh`), not guessed by pi-agile. A repository without a declaration
  keeps nothing and pays the cold cost on every reuse.

## Open questions (settled in increments, not upfront)

- The idle threshold for deletion (7 days proposed).
- Whether growth needs a cap (none proposed; the GC bounds the pool).
- The shape of the quarantine review/clear tooling.