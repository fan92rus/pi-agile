# Tasks

Planner note: the planner (this OpenSpec change) writes NO product code — the only content file is the incident record document; builder `.ts`, tests, flow JSON and the taskflow stores stay untouched.

## 1. Incident record (docs-only deliverable)

- [ ] 1.1 Write `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` citing br issue `pi-agile-2nqh` and all seven verified incident facts (stale def with branch `tf-focus/pi-agile-6rkv` and cwd `D:/Documents/Repositories/.tf-worktrees/dogfood-k2eg.10` + worktree-prepare failure message; verify+save gate blocked solely on the strict-interpolation advisory, tracked by `taskflow-r0p`; builder-rebuild + direct store write recovery with the `.bak-hspo.json` poisoning of run `mxh8jtwu-211808`, backups moved to `D:/tmp/taskflow-store-baks/`, loader robustness tracked by `taskflow-m54`; hand-removed `.git/info/exclude` marker `runId=unknown-run`; dead project-scope store archived — 494 debris files, 21 MB, to `D:/tmp/pi-agile-taskflows-archive-20261210/`, owner-approved, 7-day retention, 2 live user flows left; second incident stale `.git/index.lock` → silent `git stash push` failure (exit 1, empty stderr) → focus-merge abort `WIP cannot be stashed:` in run `mxh8xk6a-0308f1`; verification by runs `mxh66cix-31576e`, `mxh7l7m0-746dc6`, `mxh9qi0k-1a09aa` merged as `18e3169`, `ac4aedc`, `28fbaed`). Verify: `grep -q` each pinned token — `pi-agile-2nqh`, `tf-focus/pi-agile-6rkv`, `dogfood-k2eg.10`, `belongs to different repository or branch expected`, `worktree-prepare`, `strict-interpolation`, `taskflow-r0p`, `buildAgileFocusWorktreeDef`, `.bak-hspo.json`, `mxh8jtwu-211808`, `D:/tmp/taskflow-store-baks/`, `taskflow-m54`, `runId=unknown-run`, `.git/info/exclude`, `494`, `21 MB` (regex `21 ?MB`), `D:/tmp/pi-agile-taskflows-archive-20261210/`, `7-day`, `index.lock`, `WIP cannot be stashed`, `mxh8xk6a-0308f1`, `mxh66cix-31576e`, `stage-visibility-demo`, `mxh7l7m0-746dc6`, `mxh9qi0k-1a09aa`, `18e3169`, `ac4aedc`, `28fbaed` — all found.
- [ ] 1.2 Add the Lessons section with L1–L5 (no `*.json` backups inside `~/.pi/agent/taskflows/`; rebuild the per-issue def from the builder before EVERY launch; verify+save blocked-on-`taskflow-r0p`, interim = direct store write; check stale lock/`index.lock` before diagnosing silent git failures; periodic debris sweeps of the project-scope taskflows dir). Verify: tokens `L1`, `L2`, `L3`, `L4`, `L5` all present in the file.

## 2. Gate and scope verification

- [ ] 2.1 Run the full gate `node --test tests/agile-focus-worktree-contract.test.mjs` (timeout 300 s). Verify: exit code 0 — the gate imports `buildAgileFocusWorktreeDef` from `docs/plans/taskflow-pilot/agile-focus-worktree.ts` and must stay green because no imported file is touched.
- [ ] 2.2 Scope check: `git status --porcelain`. Verify: only `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` and `openspec/changes/stale-def-incident-record/**` appear; no other path modified or added.
- [ ] 2.3 Run `openspec validate --all --strict --no-interactive --json` (timeout 120 s) and, separately, `openspec validate stale-def-incident-record --strict --no-interactive --json`. Verify: the change-scoped run exits 0 / reports valid; if `--all` is red only from pre-existing changes, record which ones and why (pre-existing, not caused by this change).

## Workflow follow-up

- Independent reviewer verifies the record against the delta spec (fresh context, runs the gate and token greps themselves).
- Per the owner decision "no commit, push or close": nothing is committed, pushed, or closed by this change.