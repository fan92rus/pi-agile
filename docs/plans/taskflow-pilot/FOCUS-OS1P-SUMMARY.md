# Focus run summary: `pi-agile-os1p`

Issue: `pi-agile-os1p` — “stabilize flaky worktree tests (setup.sh PATH)”.
Status at handoff: PASS (both reviews), awaiting owner closure. **The flow performed no commit, no push, no `br close`, and no human approval — the parent/orchestrator handles all of those.** The implemented diff is uncommitted in this leaf worktree (branch `tf-focus/pi-agile-os1p`, base `53dde2e` per `.taskflow-mvp/base-sha.txt`).

## OpenSpec plan and planner/reviewer agreement

- Slug: `stabilize-flaky-worktree-tests-setup-sh-path`.
- Root cause (planner, verified by reviewer): `prepareWorkspace` runs the repo-owned `.taskflow/setup.sh` via `defaultRunTool → spawnSync` inheriting ambient `process.env.PATH`; under host-spawned campaign processes that PATH lacks the Git Bash bin dirs, so fixture line 3 (`mkdir -p node_modules/dep`) exits 127 — deterministic in-campaign failure, green standalone (evidence: `.taskflow-mvp/post-merge-gate.log`, run `mxoevavj`; the log itself is not present in this worktree, but the reviewer reproduced the exact failure mode with a probe — see below).
- Both reviews reached the same agreement independently: `{verdict: "pass", blockers: [], slug: "stabilize-flaky-worktree-tests-setup-sh-path", specFiles: ["openspec/changes/stabilize-flaky-worktree-tests-setup-sh-path/proposal.md", "openspec/changes/stabilize-flaky-worktree-tests-setup-sh-path/specs/isolated-focus-runs/spec.md"]}`.
- The agreement was written to the blackboard (`plan-agreement`, findings `plan-review.json`) and mirrored to `/d/Temp/pi-agile-worktrees-9779ab7efe1e/pi-agile-os1p-blockers/plan.json`; both copies deep-equal (verified). No prior blockers: `plan-blockers` null, no `work.json`.
- The change is the intended just-enough shape: `proposal.md` + delta spec only, no `design.md`/`tasks.md`; `openspec status --change <slug> --json` reports `isPlanningComplete:false`, which the gate rules define as never a blocker.

Strict validation ran twice, both green:

- Plan review: `openspec validate --all --strict --no-interactive --json` → `exit 0`, 16/16 passed (re-run independently by the reviewer).
- Work review: the same command, run independently → `exit 0`, 16 passed / 0 failed.

## Taskflow save/verify

The worker session had no `taskflow` tool and edited no source flow (`docs/plans/taskflow-pilot/agile-focus.json`) or skill, so the conditional save/verify calls do not apply (worker blackboard: `"N/A - no source flow (agile-focus.json) or skill edited"`). Equivalence checks run at summary time:

- The saved user-scope copy `C:/Users/user/.pi/agent/taskflows/agile-focus.json` is byte-identical to the repo source (`md5 5ebd9178…` both; parsed JSON deep-equal) — no stale saved copy.
- `verifyTaskflow(source)` via `tests/agile-focus-worktree-contract.test.mjs` → `{ok: true, issues: []}` (both verify tests green; suite 19/19 pass).

## Reviews

### Plan review: PASS

`verdict: pass`, `blockers: []`.

Minors (none blocking):

- **Line drift** — the plan cites the `prepareWorkspace` signature at `preflight.mjs:654`; the actual `runTool` seam is at L658. Substance unchanged; the signature was verified verbatim.
- **Root-cause log absent from this worktree** — `.taskflow-mvp/` holds only `base-sha.txt`, so the 127 evidence (run `mxoevavj`) is cited but not reproducible here; the fix surface and regression-test template were verified independently and are consistent with the stripped-PATH premise.
- **Divergent Git Bash candidates** — `preflight.mjs` `WIN_BASH_CANDIDATES` uses `C:/Program Files/Git/usr/bin/bash.exe` while `test-command.mjs` L62 pins `bin/bash.exe`; both resolve Git Bash, pattern parity is conceptual — the worker kept one resolution pattern as the plan's invariant demands.

Checks included: all four architectural invariants bound to real call sites (`resolveBash`/`defaultRunTool` preflight.mjs L646–656; setup block + `SETUP_TIMEOUT_MS=600_000` L637–686; `spawnGit` boundary with `GIT_CALL_TIMEOUT_MS=30_000` L143/160–182; `cleanup.mjs` bare-git spawns exactly L124/129/130); acceptance commands runnable and correctly scoped (`tests/preflight-deps.test.mjs` env template at L50–59; `package.json` `test:unit` glob covers both candidate test files); requirement coverage complete (PATH-independent setup pinned as a spec requirement with 3 scenarios; sibling-spawn audit in the proposal; do-not-touch list explicit; open questions explicitly deferred).

### Work review: PASS

`verdict: pass`, `blockers: []`. Verdict artifact written to `.taskflow-mvp/gate-verdict.json`; `work-blockers` set to `[]`.

Minors (none blocking):

- **Full gate red on one pre-existing environmental failure** — `npm run test:unit`: 849 tests, 846 pass, 2 skipped, 1 fail = `tests/vendor-taskflow.test.mjs:120` “--check fails loudly when vendor/ is stale” (committed `vendor/*.tgz` stale vs the operator's live fork `D:/Documents/Repositories/taskflow`). Reproduced on a single re-run (standalone: 7 pass / 1 fail, `D:/tmp/review-vendor-rerun.log`; full log `D:/tmp/review-unit.log`). Non-attributable to this diff: `git status` shows `vendor/` untouched and the vendor script/test contain zero references to preflight/cleanup/workspace-prepare. Repair is operator-owned (`npm run vendor` + commit) before the merge gate, outside this change's do-not-touch surface. Every preflight/cleanup/workspace-prepare test in the suite passed.
- **Unused `spawnSync` import** at `workspace-prepare.mjs:7` — explicitly deferred by the plan's open questions; cosmetic, no behavior impact.
- **Root-cause evidence not in this worktree** (same as plan-review minor); the 127 failure mode was independently reproduced by reviewer probe `D:/tmp/falsify-setup-path.mjs`: bare resolved bash + stripped PATH → `exit=127 'line 3: mkdir: command not found'`; `runToolEnv` augmentation → `exit=0` with on-disk side effect (PROBE PASS).
- **Fix surface is win32 Git Bash specific by design** (`runToolEnv` guard `process.platform !== 'win32'`); POSIX setup.sh execution keeps ambient PATH — documented residual, matches the Windows-campaign root cause.

Checks included: agreement gates verified (both mirrors deep-equal pass/empty-blockers/slug/specFiles); diff scope clean (only the four planned paths; `extensions/pi-agile/index.ts`, `vendor/`, `.beads` untouched); seam verification (`setup.sh → prepareWorkspace → runTool('bash',…) → defaultRunTool → spawnSync(resolveBash(bin),…, env: runToolEnv(bin))`, preflight.mjs L646–670; single root derivation correct for both `WIN_BASH_CANDIDATES`); cleanup audit (all three rescue spawns now through exported `spawnGit`, utf8 encoding, 30 s default = old explicit-timeout parity, transient-code retry; zero bare-`git` spawns remain); counter-example probe PASS; new regression test green standalone and in-suite; openspec validate 16/16; worker increment logs present on disk (`D:/tmp/inc1-red.log`, `inc1-green.log`, `inc2-green.log`, `inc3-final.log`).

## Implemented diff

Uncommitted working-tree changes (verified with `git status` / `git diff --stat`; +17/−5 across the two modified scripts, plus one new test file and the OpenSpec change dir):

| File | Change |
|---|---|
| `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` (+11) | New `runToolEnv(bin)` prepends `<GitRoot>/usr/bin` + `<GitRoot>/mingw64/bin` derived from the `resolveBash`-resolved absolute bash path (win32 only; unresolved bare-bash fallback keeps ambient env); passed as `env` to `defaultRunTool`'s `spawnSync`. `prepareWorkspace` signature and the injectable `runTool` seam unchanged. |
| `docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs` (+6/−5) | Three bare-`'git'` rescue spawns (L124/129/130) → exported `spawnGit(worktree, args)` (default 30 s = old explicit-timeout parity); unused `spawnSync` import removed. |
| `tests/preflight-setup-path.test.mjs` (new, 84 lines) | Stripped-PATH regression test; fixture byte-identical to `preflight-deps` (`mkdir` on line 3); strips only Git coreutils dirs from PATH (keeps `cmd` so bare-name git/node still resolve); asserts exit 0 + “ran repo .taskflow/setup.sh” announcement + on-disk artifact. |
| `openspec/changes/stabilize-flaky-worktree-tests-setup-sh-path/` (new) | `proposal.md` + `specs/isolated-focus-runs/spec.md` (1 ADDED requirement, 3 scenarios). No `design.md`/`tasks.md` — intended just-enough shape. |

TDD increments (worker report; logs on disk):

1. **Red→green setup fix**: `node --test tests/preflight-setup-path.test.mjs` → exit 1 with the exact campaign failure (`exit 127`, “line 3: mkdir: command not found”, `D:/tmp/inc1-red.log`: 1 test / 0 pass / 1 fail); after the preflight fix, same command + `preflight-deps` regression → 2 tests / 2 pass / 0 fail (`inc1-green.log`).
2. **Red→green cleanup boundary**: audit grep showed bare `'git'` at cleanup.mjs L124/129/130 (acceptance criterion failing); after the fix `node --test tests/cleanup-deps.test.mjs` → 2/2 pass (`inc2-green.log`); family-wide grep for bare git/bash spawns → no matches. Falsifying probe `D:/tmp/probe-rescue-stripped.mjs`: cleanup with ALL Git dirs stripped from PATH → “rescued 1 pending path(s)” + rescue commit present (old bare-name code would ENOENT) — PROBE PASS.
3. **Closure**: `node --check` both scripts OK; openspec validate 16/16; targeted sweep of all prepareWorkspace/cleanup-exercising tests → 29 tests / 29 pass / 0 fail (`inc3-final.log`). The worker deliberately did not run the full gate — owned by work-review's single run.

## Verification commands and results

| Command | Result |
|---|---|
| `openspec validate --all --strict --no-interactive --json` (plan review, work review, summary re-run) | `exit 0`; 16/16 passed / 0 failed each time |
| `node --test tests/preflight-setup-path.test.mjs` | inc1 red: 1/0/1 (fail = the reproduced 127); green standalone and in-suite: 1 pass / 0 fail (summary re-run confirmed) |
| `node --test tests/preflight-deps.test.mjs tests/cleanup-deps.test.mjs` | summary re-run: 3 tests / 3 pass / 0 fail |
| `node --test tests/preflight-worktree.test.mjs` | summary re-run: 18 tests / 18 pass / 0 fail |
| Targeted sweep (preflight-deps, preflight-setup-path, preflight-worktree, cleanup-deps, agile-focus-worktree-worktree) | inc3: 29 tests / 29 pass / 0 fail (`D:/tmp/inc3-final.log`) |
| Full gate `npm run test:unit` (work review only) | `exit 1`: 849 tests, 846 pass, 2 skipped, **1 fail** — pre-existing vendor-taskflow staleness, non-attributable to this diff (see minors); every preflight/cleanup/workspace-prepare test passed |
| Counter-example probes (`D:/tmp/falsify-setup-path.mjs`, `D:/tmp/probe-rescue-stripped.mjs`) | 127 reproduced bare; augmentation/rescue PASS |
| `node --check` on both modified scripts | OK (summary re-run confirmed) |
| Saved-flow equivalence: md5 + parsed deep-equality vs `C:/Users/user/.pi/agent/taskflows/agile-focus.json`; `verifyTaskflow` via contract suite | Byte-identical; `{ok: true, issues: []}`; suite 19/19 pass |

## Owner steps

1. **Commit** the diff on `tf-focus/pi-agile-os1p` (Conventional Commit; targeted `git add` of the four paths above). Before the merge gate, repair the pre-existing vendor staleness: `npm run vendor` and commit that too — it is operator-owned and outside this change's do-not-touch surface.
2. **Merge + push**: fold the leaf branch into its target per the campaign pipeline, then `git pull --rebase`, `br sync --flush-only`, commit `.beads/`, `git push`.
3. **Release sync**: run `release.ps1 -Sync` (refreshes the installed Pi flow/skill copies and managed assets), then re-check; `npm run test:integration` serially if integration coverage is wanted before merge.
4. **Issue closure**: `br close pi-agile-os1p --comment <summary>` after the above succeeds.

The flow itself performed none of these actions: no commit, no push, no `br close`, and no human approval — planner/reviewer agreement was the only authorization. Integration, merge, push, release sync and issue closure belong to the parent/orchestrator.