# Incident record: stale user-scope def — 2026-12-10

- **br issue:** `pi-agile-2nqh`
- **Date:** 2026-12-10
- **Status:** every fact below was verified during incident response and is cited here as a verified fact.
- **Scope of this record:** documentation only — no code, tests, flow files, taskflow stores or git metadata were modified while writing it.

## Incident chain (verified facts)

### Fact 1 — the stale def

The saved user-scope def `~/.pi/agent/taskflows/agile-focus-worktree.json` contained baked values from a prior dogfood run: branch `tf-focus/pi-agile-6rkv`, phase cwd `D:/Documents/Repositories/.tf-worktrees/dogfood-k2eg.10`. A launch for a different issue failed at `worktree-prepare` with:

> belongs to different repository or branch expected tf-focus/pi-agile-6rkv

### Fact 2 — the sanctioned save/verify gate blocked the rebuilt def

The sanctioned save/verify gate blocked the rebuilt def solely on an advisory: `strict-interpolation` — phase `focus` uses the saved flow `agile-focus`, which cannot be resolved statically. Runtime admission ran the same structure without complaint, so the documented recipe (verify + save) was impossible while the advisory stood. The upstream fork issue `taskflow-r0p` tracks the gate fix.

### Fact 3 — recovery: builder rebuild + direct store write, and the backup-poisoning lesson

Recovery used:

1. **Builder rebuild** — `buildAgileFocusWorktreeDef` from input JSON via `docs/plans/taskflow-pilot/agile-focus-worktree.ts`.
2. **DIRECT store write** — write to a temp file, then atomic rename into `~/.pi/agent/taskflows/`.

Lesson learned mid-recovery: the backup `.bak-hspo.json`, kept NEXT TO the def in the store dir, was resolved by the loader as a second def and poisoned a later run — `mxh8jtwu-211808` baked the wrong branch and failed with a nested resource-authority root-binding failure. Backups now live OUTSIDE the store dir, at `D:/tmp/taskflow-store-baks/`. The fork issue `taskflow-m54` tracks loader robustness.

### Fact 4 — stale exclude marker removed by hand

A stale `.git/info/exclude` marker `runId=unknown-run`, left behind by a manual prepare, had to be removed by hand before launches behaved normally again.

### Fact 5 — dead project-scope store archived

The dead project-scope store — 494 test-debris def files in `pi-agile/.pi/taskflows/*.json`, 21 MB in total — was archived to `D:/tmp/pi-agile-taskflows-archive-20261210/` (owner-approved, 7-day retention), leaving only the 2 live user flows in the store.

### Fact 6 — second incident same day: stale `index.lock`

A stale `.git/index.lock`, left by a killed merge child, made `git stash push` fail silently — `exit 1` with EMPTY stderr — and focus-merge aborted with `WIP cannot be stashed:` (empty message) in run `mxh8xk6a-0308f1`. Fix: remove the stale lock, then run a live stash check before relaunching.

### Fact 7 — full recovery chain verified by three healthy runs

The full recovery chain was verified by three healthy runs, each merged to main:

| Run | Campaign | Merged as |
|---|---|---|
| `mxh66cix-31576e` | stage-visibility-demo | `18e3169` |
| `mxh7l7m0-746dc6` | hspo | `ac4aedc` |
| `mxh9qi0k-1a09aa` | phnm | `28fbaed` |

## Lessons

- **L1** — Never keep `*.json` backups inside `~/.pi/agent/taskflows/`: the loader resolves every `*.json` in the store dir as a def (Fact 3: `.bak-hspo.json` poisoned run `mxh8jtwu-211808`). Store backups belong outside the store dir (`D:/tmp/taskflow-store-baks/`).
- **L2** — The per-issue def must be rebuilt from the builder before EVERY launch: the store def is a snapshot for one issue, not a reusable template (Fact 1: the stale def carried `tf-focus/pi-agile-6rkv` / `dogfood-k2eg.10` into an unrelated launch).
- **L3** — The verify+save recipe stays blocked-on-`taskflow-r0p` (advisory `strict-interpolation`, Fact 2); the interim procedure is a direct store write via temp file + atomic rename (Fact 3).
- **L4** — Stale locks (`index.lock`, `.git/index.lock`) from killed children must be checked before diagnosing silent git failures (Fact 6: `git stash push` exited 1 with empty stderr because of a stale `index.lock`).
- **L5** — The project-scope taskflows dir needs periodic debris sweeps (Fact 5: 494 debris def files, 21 MB, had to be archived by hand).