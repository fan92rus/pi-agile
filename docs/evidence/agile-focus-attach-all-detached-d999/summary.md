# Focus-run summary: `pi-agile-attach-all-detached-d999` — auto-attach all live detached Taskflow runs after restart

Run type: `agile-focus` (taskflow) — planner + worker sessions, fresh adversarial reviewers.
Target repo: pi-agile itself (`extensions/pi-agile/`). Beads issue: `pi-agile-attach-all-detached-d999` (P2, open).

## Commit / push / close state (verified via `git status --porcelain` and `git log`, not assumed)

**No commit, no push, and no issue close were performed by the flow.** The change exists only as working-tree
edits; `br close pi-agile-attach-all-detached-d999` was not run. Current state:

```
 M extensions/pi-agile/index.ts
 M extensions/pi-agile/taskflow-launch.ts
?? tests/detached-run-restore.test.mjs
?? docs/evidence/agile-focus-relampa-ixyk/   <- from a different process, out of scope for this flow
```

Latest commit is `4e48787 chore(br): file attach-all-detached implementation task` (the issue filing, not the fix).

## Approved plan (accepted via plan review, PASS, 0 blockers)

Owner decision (2026-12-09): after a Pi restart, auto-attach must cover **all live detached Taskflow runs in
the session cwd**, not only `agile-campaign-*` — the earlier `pi-agile-attach-default-dwmh` analysis
recommended a campaign-only filter, which leaves `agile-focus` runs detached after restart.

Plan requirements:

1. `session_start` enumerates runs from `host.listRuns?.() ?? host.list?.()`.
2. Restore selection: `status === "running"` && `detached === true` && `resolve(run.cwd) === resolve(ctx.cwd)` && pid alive. **No flow-name filter.**
3. `host.attach(run.runId, ctx.ui, { emitResult: false })` for every selected run — `emitResult: false` is mandatory (a restarted host treats every run as a first attachment and would replay a terminal result the operator already saw).
4. Campaign-only leaf-failure watcher and `campaignCwds` behavior unchanged.
5. Generic liveness helper (`isLiveDetachedRun`); `isLiveCampaignRun` reuses it plus the `agile-campaign-` prefix, so the duplicate guard and restore cannot drift.
6. Per-session dedupe via `ctx.sessionManager.getSessionId()`; a new session can restore again.
7. Failed attach degrades to `diagnose(...)`; never blocks startup or the watcher restore.
8. No taskflow fork changes, no rebuild/vendor/npm-install, no derived-copy or SKILL.md edits.

Plan-review minors (all addressed in the implementation): preserve the `!detached -> true` direction of the
helper (parity at `launch.ts:336`, `taskflow-launch.ts:198`); restore before watcher bind with per-run
try/catch; filtered `git status --porcelain` alongside `git diff --name-only` for untracked files; and an
informational note that pre-1.0.0 forks ignore the third `attach()` arg (installed fork is 1.0.0 — no action;
contract confirmed at `host.d.ts:62-64`, `host.js:372-380`).

## Implemented diff (working tree, uncommitted)

`git diff --stat`: 2 files changed, **80 insertions, 4 deletions**, plus one new test file.

- **`extensions/pi-agile/taskflow-launch.ts`** (+64/−2 region):
  - `isLiveDetachedRun(run)` — generic liveness: non-running → false; non-detached → true while running; detached → pid alive via `signal 0` (EPERM = alive).
  - `isLiveCampaignRun` refactored to `run.flowName.startsWith("agile-campaign-") && isLiveDetachedRun(run)` — behavior-preserving.
  - `detachedViewKey(sessionId, runId)` — dedupe key `\u0000`-joined.
  - `restoreDetachedRuns(host, runs, opts)` — flow-name-free selection, skips keys already in `opts.seen`, attaches with `{ emitResult: false }`, records the key only after a successful attach, per-run try/catch into `{ restored, failed }`.
- **`extensions/pi-agile/index.ts`** (+20/−1; exactly one deletion — the import line):
  - `session_start` IIFE calls `restoreDetachedRuns` **before** the watcher block, diagnostics for each `failed` entry; watcher block byte-identical.
  - `attachedViews` Set: populated on `agile_campaign` start when `result.attached === true` (`launch.ts:354` returns `attached:true` only when `wantsAttach`), and on `agile_taskflow` detached start (host.launch auto-attaches when `attachUi` is set, `host.js:326-327`).
- **`tests/detached-run-restore.test.mjs`** (new, 12 tests): helper liveness matrix (live pid, dead pid, EPERM, invalid pid, non-running, non-detached keeps live), campaign-helper parity vs pre-refactor inline check, restore without flow-name filter, skip dead/finished/foreign-cwd/non-detached, per-session dedupe, per-run failure isolation, source-contract wiring test for index.ts/taskflow-launch.ts.

Fork untouched: zero tracked-file changes in the taskflow fork repo; no vendor/dist/derived-copy edits.

## Verification commands and numbers (independently re-run by the work reviewer)

| Check | Command | Result |
|---|---|---|
| New tests | `node --test tests/detached-run-restore.test.mjs` | **12 pass / 0 fail**, exit 0 |
| Targeted baseline (agile-taskflow-launch, campaign-timeouts, launch-via-host, code-fresh-launch) | targeted `node --test` run | **53 pass / 0 fail**, exit 0 |
| Unit gate | `npm run test:unit` | **695 pass / 0 fail**, exit 0 — matches the worker report |
| Integration | `npm run test:integration` | **4 pass / 0 fail**, exit 0 — green; the worker's 1-pass/3-fail did not reproduce (stale/environmental) |
| Mutation proof (throwaway sandbox, repo untouched) | M1 detached-filter flip → kills test 9; M2 `emitResult:false` removal → kills test 12; M3 flow-name filter re-added → kills tests 8/10/11 | all mutants killed |
| Fork contract | read `host.d.ts:62-64`, `host.js:326-327`, `host.js:372-380` | `attach` options and `emitResult` defaulting to `isFirstAttachment` confirmed |
| Fork diff | filtered `git diff` + `git status --porcelain` in the fork repo | zero tracked-file changes |

## Review verdicts

| Phase | Verdict | Blockers | Minors |
|---|---|---|---|
| plan-review (fresh adversarial) | **PASS** | 0 | 4 (1 informational) |
| work-review (fresh adversarial) | **PASS** | 0 | 4 (all non-blocking) |

Work-review minors (recorded, none block integration):

1. Worker's integration red is not reproducible — independent `npm run test:integration` is 4/4 green.
2. Untracked `docs/evidence/agile-focus-relampa-ixyk/` came from another process (sibling evidence dirs are tracked); owner should commit or remove it separately.
3. `restoreDetachedRuns` calls `resolve(run.cwd)` outside the per-run try/catch — a legacy record missing `cwd` would reject the whole restore. Same exposure existed before (`RunState.cwd` is required, `taskflow-core store.d.ts:207`); pre-existing edge, not a regression.
4. `agile_taskflow` detached-start dedupe records the key unconditionally on success; if `ctx.ui` were undefined, `host.launch` would skip attaching yet the run is marked seen. `ctx.ui` is always present during tool execution — edge case only.

## Remaining integration steps (owner, not performed by the flow)

1. **Commit** the change: `git add extensions/pi-agile/index.ts extensions/pi-agile/taskflow-launch.ts tests/detached-run-restore.test.mjs` + this evidence file, Conventional-Commit message (`feat(agile): ...`). Do **not** include `docs/evidence/agile-focus-relampa-ixyk/` (foreign process).
2. **Re-run gates on the committed tree** if anything changes; both gates are already green on the working tree per the work review.
3. **`br close pi-agile-attach-all-detached-d999`** with a verdict comment citing the numbers above (DoD requires the close).
4. **`br sync --flush-only` + commit `.beads/` + `git push`** per the session-completion protocol.
5. Optionally decide the fate of the untracked `docs/evidence/agile-focus-relampa-ixyk/` directory (separate concern).