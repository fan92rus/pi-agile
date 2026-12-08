# Focus run summary: `pi-agile-tui-iteration-metrics-fb75`

**Issue:** `pi-agile-tui-iteration-metrics-fb75` — "TUI: показывать итерации и метрики (пи-agile/Taskflow fork)", P2, still **OPEN** in br.

**Verdicts:** plan review **PASS**, work review **PASS**. Zero blockers on either side.

> **Status of the flow:** this run produced verified working-tree changes only. **No commit,
> no push, and no issue close were performed by the flow.** Both repositories still carry the
> change as uncommitted working-tree edits (verified: `git status` in both repos; fork HEAD is
> still `eb8ef14`, pi-agile HEAD `de38ab3`; br issue status OPEN).

## 1. Approved plan (from the issue spec, accepted by plan review)

Format agreed with the owner (2026-12-08):

1. **First iteration** — header unchanged; no `iter`/`cur` at all:
   `⠹ taskflow agile-focus 1/6 · 1 running · $0.01/$5 · 12s`
2. **Second iteration onward** — the header tail is replaced by metrics in the SAME line (no
   separate metrics line):
   `⠦ taskflow agile-focus 4/6 · 1 running · iter 2/4 · cur $0.01/18s · total $0.04/4m12s · budget $5`
   - `iter 2/4` — attempt 2 of 4 (`retry.max = 3` → 4 attempts); loops use `iter N/M` by `maxIterations`.
   - `cur` = current attempt cost/elapsed; `total` = whole-run cost/elapsed; `budget` only when declared.
3. Multiple active iterative phases → the phase id is prefixed (`work-review iter 2/4 · …`); the
   first running iterative phase in DAG order is the subject.
4. Phase rows unchanged except a `↻N` marker on the active iterative phase; phase-row `$` stays
   cumulative for that phase. A stale gate after retry must not look active.
5. The terminal message `Taskflow '<flow>' <status> (…). Run id: …` is not touched.

Accounting contract the plan fixes (the reset bug it targets): on `onBlock: retry` the runtime
overwrote the phase with a fresh `PhaseState`, so `usage`/`attempts` restarted and `aggregateCost`
undercounted — a budget-guard correctness bug, not just cosmetics. New contract:

- phase `usage` — cumulative over ALL attempts (feeds `aggregateCost` and the budget guard);
- `iterationUsage` — usage of the current attempt only, reset at each iteration start;
- `iterationStartedAt` — start time of the current attempt;
- `attempts` — cumulative attempt number, never reset by a gate retry;
- iteration number = `max(attempts)` across active iterative phases (gate and its upstream share
  the retry-loop number);
- `cur` = `iterationUsage.cost` / `now − iterationStartedAt`; `total` = `aggregateCost` / `runElapsed`.

**Scope (exact paths):** fork `packages/pi-taskflow/src/render.ts`,
`packages/pi-taskflow/src/detached-view.ts` (only if attempt/iteration must be in the render key),
`packages/taskflow-core/src/runtime.ts` (cumulative usage/attempts + iteration snapshot in both
retry put-aways), `packages/taskflow-core/test/gate-eval.test.ts`, and pi-agile
`tests/pi-rpc-taskflow-host.test.mjs`. Constraints: no hand-edited derived copies (fork source →
rebuild → `npm run vendor` → `npm install` → release sync); no semantic changes to gates/retry or
the terminal message; do not touch the live run `agile-focus-mxenxm6i-487cb9`.

## 2. Implemented diff

Fork (`D:\Documents\Repositories\taskflow`, uncommitted working-tree changes, HEAD `eb8ef14`):
**4 allowlisted files, 355 insertions / 26 deletions** — exactly the declared scope, nothing else.

| File | Change |
|---|---|
| `packages/taskflow-core/src/runtime.ts` (+~128 lines, 8 hunks at ~634, 2565–2817, 3440–3566) | Cumulative `usage`/`attempts` and per-attempt `iterationUsage`/`iterationStartedAt` snapshots in both the score-gate and the plain-gate retry paths; the two paths accumulate identically. |
| `packages/pi-taskflow/src/render.ts` (+75/…) | `iterativeAttemptCap()` (loop → clamped `maxIterations`, retry-gate → `retry.max + 1`); `selectIterationMetrics()` — first running iterative phase in DAG order, `n = max(attempts)`, suppressed when `n < 2`; single-line header tail `· iter N/M · cur …/… · total …/… · budget $…` replacing the plain cost/elapsed tail; `↻N` warning-colored marker on active iterative phase rows (`attempts >= 2`). |
| `packages/pi-taskflow/src/detached-view.ts` (+11/…) | `attempts`, `iterationStartedAt`, `iterationUsage.cost` added to the render key so an attempt bump repaints even when usage/text are unchanged. |
| `packages/taskflow-core/test/gate-eval.test.ts` (+167) | 3 new red-first tests: cumulative accounting (usage never drops, attempts not reset, `iterationUsage` = last attempt only); score-gate path matches the plain-gate path; final block verdict leaves no stale running/pending gate marker. Suite total 14/14. |

pi-agile (`D:\Documents\Repositories\pi-agile`, uncommitted working-tree changes, HEAD `de38ab3`):

| File | Change |
|---|---|
| `tests/pi-rpc-taskflow-host.test.mjs` (+167) | RPC test rendered through the REAL Pi child: attempts=1 → plain header without `iter`/`cur`; attempts=2 → ONE header line with `iter 2/4`, `cur`, `total`, `budget $5`, single `iter ` occurrence, `↻2` row; plus a multi-active case (`work-review` iter 2/4 + `work-polish` iter 3/5, phase id named). |
| `package-lock.json` | 2 integrity hashes for the re-vendored tarballs. |
| `vendor/pi-taskflow-1.0.0.tgz`, `vendor/taskflow-core-1.0.0.tgz` | Re-packed after fork dist rebuild. |

## 3. Verification commands and numbers (reviewer's independent runs)

| Check | Result |
|---|---|
| Fork `gate-eval.test.ts` | 14/14 pass |
| pi-agile RPC iteration test (real Pi child) | 2/2 pass |
| `npm run test:unit` (pi-agile) | **675/675, exit 0** |
| Changed-surface core tests (resume/usage-accounting/loop/flow-repeat/detached-progress-persist) | 66/66 |
| pi-taskflow detached-view tests | 14/15 (the one failure proven PRE-EXISTING via a HEAD-worktree baseline at `eb8ef14`, same seed/counterexample fails at HEAD; worktree cleaned up) |
| Fork typecheck | exit 0 |
| Vendor sync | content-level verified: tarballs and installed `dist` contain the new code; fork dist rebuilt |
| Arithmetic sanity | `0.03 + 0.01 === 0.04` exact (IEEE754); `retry.max=3` → cap 4 attempts; loop → `iter N/5`; 1-based attempt stamps |
| Regression guards | old identifiers (`prevAttempts`, `Math.max(ps.attempts…`) absent; terminal message untouched |
| Scope audit | fork = exactly the 4 allowlisted files; pi-agile = RPC test + lockfile + 2 tarballs; no out-of-scope edits |

Excluded per task rules (owner-run items): `npm run test:integration`, `release.ps1 -Sync -SkipTests`.

## 4. Review verdicts

- **Plan review: PASS**, 0 blockers, 5 minors (see below).
- **Work review: PASS**, 0 blockers, 4 minors. The reviewer independently re-ran the suites,
  proved the fast-check/oracle failure pre-existing, and audited scope by file list.

### Plan-review minors (all non-blocking)

1. Retry markers dropped prior usage — carry cumulative usage into both retry-path markers so
   `aggregateCost` stays monotonic and `overBudget` (runtime.ts:475) never undercounts mid-retry
   (score-gate ~2571–2607, plain-gate ~2712–2760).
2. Live `iter N/M` during a running attempt requires stamping incremented attempts at attempt
   START in both retry markers (cumulative attempts were only set at loop end, runtime.ts:2765).
3. Issue-header examples are stylized (`⠹`/`⠦`, "1 running") vs the actual renderer (`· N▸`,
   `spinnerFrame`); the RPC test must assert canonical `renderProgress` output (helper at
   `tests/pi-rpc-taskflow-host.test.mjs:56-58`), not the issue's literals.
4. The stale-gate-after-retry case (issue item 4) was not an explicit TDD step — anchor to
   `gate-eval.test.ts:212` and assert no gate is left `running` after the final block verdict.
5. Informational: the plan cited runtime.ts:5045 for the main-loop running marker; actual location
   is 5065–5079 (5045 is the skipped marker). All other cited ranges verified exact.

### Work-review minors (all non-blocking)

1. Disclosed indent slip at `runtime.ts:2622-2624` (8 vs 9 tabs) — zero behavioral impact,
   disclosed by the worker.
2. `↻N` numbering basis differs by status: running rows 1-based (`↻${ps.attempts}`), the
   pre-existing done-branch 0-based (`render.ts:300`); cosmetic, done-branch unreachable for gate
   phases (`ps.gate` branch returns first).
3. Pre-existing, out of declared scope: `livePs.usage = aggregateUsage(usages)` overwrites restored
   cumulative usage on loop resume; the resume requirement still holds via the iterationUsage reset.
4. Untracked `.beads` dolt runtime files in the fork repo — br/dolt state, not code edits.

## 5. Remaining integration steps (NOT done by the flow)

1. Commit the fork changes in `D:\Documents\Repositories\taskflow` (Conventional Commits) and push
   to the `fork` remote (never `origin`).
2. Commit in pi-agile: RPC test, `package-lock.json`, both `vendor/*.tgz` — after `br sync --flush-only`
   and `git add .beads/`.
3. Owner-run gates still pending: `npm run test:integration` and `release.ps1 -Sync -SkipTests`
   (refreshes the live Pi install and the skill copy).
4. `br close pi-agile-tui-iteration-metrics-fb75` with a summary comment — only after the above.
5. `git push` in both repos and verify `git status` shows "up to date with origin".