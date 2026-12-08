# Focus run summary — pi-agile-taskflow-version-drift-x4dp

Two-cycle plan/work review flow (`agile-focus` taskflow) for br issue
`pi-agile-taskflow-version-drift-x4dp`: version drift between build-info stamps
`388436e` and `628d3de`. This summary records what was approved, implemented, verified,
and reviewed — and what remains.

## Explicit scope statement

**The flow performed no commit, no push, and no issue close.** HEAD is still
`91e0b9a` (a pre-existing "docs(analysis): recommend attach-by-default rollout" commit),
`git status --porcelain` shows only the untracked `docs/evidence/version-drift-analysis/`,
and `br show` reports the issue OPEN. Integration is the operator's step (see below).

## Approved plan

An evidence-only analysis (no code changes): determine where the stale `388436e` stamp is
still referenced, verify every on-disk build-info carrier, identify the mechanism that keeps
the stale value alive, and write a report to `docs/evidence/version-drift-analysis/report.md`.

Plan review verdict: **PASS**, 0 blockers, 3 minors:

1. Plan bullet "attach path never consumes build info" was inaccurate as written: `launch()`
   **does** consume it (`host.ts:271` → `:281` `makeRunState` → `:154` `getBuildInfo()` → stamp at
   `:159`); only `attach()` (`host.ts:383-397`) does not. The report was required to use the
   corrected wording and cite the real (display/provenance) consumers — it does.
2. The vendor tarball was missing as a carrier; the plan reviewer verified
   `vendor/taskflow-core-1.0.0.tgz` carries `628d3de` (`tar -xzOf`). The report includes it.
3. Planner gate duration 140245.9055 ms vs reviewer re-run 137225.0532 ms; test counts matched
   exactly (675/675/0). Accepted as scheduling noise.

## Implemented diff

Exactly one new file, no tracked file modified:

- `docs/evidence/version-drift-analysis/report.md` — 6923 bytes, verdict: **`388436e` is
  harmless stale host metadata**; all on-disk carriers agree at
  `628d3de44af3ae1d2b2d19ce24a6d02d18f37172` (schemaVersion 1, buildTime 1796760769000 =
  2026-12-08T20:12:49Z). The only remaining carrier of `388436e` is in-memory state in a Pi
  session started before the fork dist rebuild; repair = restart that session.

Key findings in the report:

- Loaded install: fork working tree via `settings.json:24`; no `npm:pi-taskflow` entry.
- Carriers all at `628d3de`: fork `dist`, both `node_modules/taskflow-core` installs,
  `vendor/taskflow-core-1.0.0.tgz`. `pi-taskflow/dist/build-info.json` absent in both installs —
  expected, the stamp lives in taskflow-core (`stamp-build-info.mjs:21-23`).
- `388436e` committer time `2026-12-05T05:58:07Z` matches the stale "built" timestamp;
  `merge-base --is-ancestor` OK; `rev-list --count 388436e..628d3de` = 4.
- Restart-to-repair mechanism: `readBuildStamp` caches into `cachedStamp` on first call
  (`build-info.ts:76-95`), so a long-running session keeps the stale stamp until restart.
- No code branches on `gitCommit`; consumers are display (`index.ts:1056`/`:1897`,
  `mcp/server.ts:1552`), RunState stamps (`host.ts:159`, `resume.ts:267-269`, `mcp/server.ts:860`),
  and schema requirements (`evidence.ts:88`, `transport.ts:30`). Risk is cosmetic/diagnostic only.

## Verification commands and numbers

| Check | Command | Result |
|---|---|---|
| Worker gate | `npm run test:unit > D:/tmp/tf-version-drift-unit.log 2>&1` | exit 0; 675/675/0; `duration_ms 136019.6795` |
| Reviewer independent gate re-run | `npm run test:unit > D:/tmp/tf-version-drift-review-unit.log 2>&1` | exit 0; 675/675/0; `duration_ms 139121.3012` |
| Plan-reviewer gate re-run | (same suite) | exit 0; 675/675/0; `duration_ms 137225.0532` |
| Targeted test | `node --test tests/vendor-taskflow.test.mjs` | 8/8 pass, exit 0 |
| Runtime probes (both dirs) | `import("taskflow-core").then(m=>console.log(JSON.stringify(m.getBuildInfo())))` | `628d3de…` / schemaVersion 1 / buildTime 1796760769000 in each |
| On-disk stamps | read `node_modules/taskflow-core/dist/build-info.json` in both installs + `tar -xzOf vendor/taskflow-core-1.0.0.tgz package/dist/build-info.json` | all `628d3de` / `1796760769000` |
| Report content | `grep -c` counts | `628d3de44af…` ×4, `388436e` ×10, `harmless stale host metadata` ×1, `136019.6795` ×1 |
| Tree cleanliness | `git status --porcelain` / `git diff` | only `?? docs/evidence/version-drift-analysis/`; diff empty |
| Git facts | `git show -s`, `git merge-base --is-ancestor`, `rev-list --count` | timestamps match; ancestor OK; 4 commits behind |

All three full-suite runs (planner, worker, reviewer) produced identical counts 675/675/0;
duration variance (136.0–140.2 s) is scheduling noise.

## Review verdicts

- **Plan review: PASS** — 0 blockers, 3 minors (all addressed in the report; see plan minors above).
- **Work review: PASS** — 0 blockers, 3 minors:
  1. Issue premise is stale: the issue says build-info contains `d6f8008`, but both installs now
     carry `628d3de` (`d6f8008` is an ancestor). The report is correct against the current
     on-disk state but does not explicitly reconcile the issue's `d6f8008` claim.
  2. Wording nit: the carriers table says "schemaVersion is 1 everywhere", but
     build-info.json files carry only gitCommit/buildTime; schemaVersion=1 comes from the code
     constant `CURRENT_RUN_STATE_SCHEMA_VERSION` (`build-info.ts:26`), confirmed by runtime probes.
  3. `resume.ts` stamp block spans lines 267–269; the report cites :269 — effectively correct.

Both reviewers independently re-ran the gate and re-executed the runtime probes; numbers above
are their own runs, not the worker's.

## Remaining integration steps (not done by the flow)

1. Reviewer-approved report is untracked — operator decides whether to commit it:
   `git add docs/evidence/version-drift-analysis/` → `git commit -m "docs(evidence): …"` (the
   report is documentation; no code changed, no gate impact beyond the already-run suite).
2. `br close pi-agile-taskflow-version-drift-x4dp` with a summary comment (verdict PASS/PASS,
   gate numbers, minors), then `br sync --flush-only` + commit `.beads/` + `git push`.
3. Operator-side repair (if the stale report still matters): restart the reporting Pi session so
   the in-memory stamp refreshes to `628d3de`; `taskflow action=version` will then report it.
4. Optional follow-up ticket: reconcile the issue text's `d6f8008` claim in the report or issue
   body (work-review minor 1).