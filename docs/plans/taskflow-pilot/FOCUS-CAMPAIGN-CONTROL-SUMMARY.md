# Focus run summary: campaign-control-upgrade (dead-host detection, resume, logs)

Status at handoff: both reviews `PASS` with zero blockers, awaiting owner integration. **The flow performed no commit, no push, no `br close`, and no human approval — those are owner/orchestrator steps.** Verified at write time: `git status --porcelain` shows 5 modified files + 1 untracked change dir; nothing staged; no remote branch created.

## OpenSpec plan

- Slug: `campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions` (capability `agile-campaigns-control`, ADDED delta — capability not yet in `openspec/specs/`, so new path is correct).
- Planner and reviewer reached a **PASS agreement**: `verdict: "pass"`, `blockers: []`, slug matches across all artifacts, specFiles present:
  - `openspec/changes/campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions/proposal.md`
  - `openspec/changes/campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions/specs/agile-campaigns-control/spec.md`
- No tasks.md in the change dir → intended just-enough shape per project workflow; acceptance-item coverage replaces task coverage.
- Requirement coverage: all 3 task requirements + no-new-IPC + do-not-touch + test:unit + engine-merge/closure mapped to spec requirements/scenarios and AC1–AC5, each with runnable commands.

Strict validation ran twice (plan review and work review, independently):

| Command | Result |
|---|---|
| `openspec validate --all --strict --no-interactive --json` | Plan-time: exit 0, 14 items, 13 passed / 1 failed (warning-level in different change); Work-review: exit 0, **18 items, 18 passed / 0 failed**, this change enumerated as valid |
| `openspec validate campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions --strict --no-interactive --json` | exit 0, `valid: true`, `issues:[]` |

*Note:* Plan-time `--all` showed 1 warning-level failure in `fix-blocked-after-green-root-defect-nested-run-export-gap` (requirement text >500 chars), but did not enumerate this change. Per-change validation passes consistently. Workers must validate per-change, not via `--all`. Tree evolved between plan and work review; issue resolved naturally.

## Reviews

### Plan review: PASS

`verdict: "pass"`, `blockers: []`.

Minors (informational, non-blocking):

- Plan's validation claim 'openspec validate --all ... -> 18/18 items passed' does not reproduce on current tree at plan time (14 items, 1 warning-level failure elsewhere); per-change validation passes. Workers/merge gate must validate per-change, not via `--all`.
- Implementation note (guarded by spec): stale predicate must be explicit conjunction `status==='running' && detached===true && Number.isInteger(pid) && pid>=1 && probe(pid) dead (EPERM=alive)` — not `!isLiveDetachedRun(run)`, which returns false for pid-less detached runs and would misreport them stale. Spec scenario 'A pid-less or non-detached run is never stale' + AC1 pin this via runnable tests.
- Module-cycle note: launch.ts already imports from taskflow-launch.ts; for resume delegation prefer injectable launch entry (DI) over direct import to avoid cycle.
- Open questions (resume param recovery, worktree reuse, campaign-level evidence selection) are explicit in plan section 4 but absent from proposal.md; record them in repo artifact so they survive into implementation.
- Invariant 5 shorthand 'mvp/scripts/post-merge-gate.mjs:104,139' resolves to full path `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs`; plan's do-not-touch list uses full path, so no ambiguity.

Checks verified: call sites (`isLiveDetachedRun @ taskflow-launch.ts:138`, scanCampaignRuns :316, campaignsTool :401,412, runLaunch @ launch.ts:294, leaf-<id> @ campaign.ts:222, baked args @ campaign.ts:259-262, worktree root @ campaign.ts:149); evidence layouts (results/<taskId>[.<runId>].json @ report.mjs:34-40, campaign-integration.json @ report.mjs:113, .taskflow-mvp artifactDir + post-merge-gate.log @ post-merge-gate.mjs:104,139); test:unit glob @ package.json:63; capability absent from openspec/specs/ (ADDED delta justified); pending view-stop change exists at same capability path; all 6 invariants bound to verified call sites; increments name files + gate commands; no approval phase demanded.

### Work review: PASS

`verdict: "pass"`, `blockers: []`.

Minors (informational):

- Pre-existing full-gate failure, NOT introduced by this change: `tests/agile-focus-work-review-artifact.test.mjs:26` ('work-review writes the verdict through the ctx surface, not native write') fails because docs/plans/taskflow-pilot/agile-focus.json work-review tools still include native 'write'. Evidence: that file is byte-identical between HEAD 2d09d19 and the worktree (git status clean for it; HEAD tools = [read,write,bash,ctx_read,ctx_write]); assertion is deterministic. Failure belongs to REVERTED ctx-only-surface change: HEAD commit 1481f4d 'fix(flow): revert agent phases to native tool surface' + 2d09d19 'chore(beads): close pcvm (ctx-only surface refuted), file 6bcq'; bead pi-agile-6bcq is OPEN for fork-side tool validation. Worker's diff touches neither test nor flow JSON; leaf cannot fix without overriding operator's revert decision. Route: merge-gate owner updates stale pin or resolves via pi-agile-6bcq. Full-suite result: 873 pass / 1 fail / 2 skip (skips pre-existing: 'removed with pi-agile-ex4o').
- Resume cannot recover workModels/reviewModels (never persisted in run state): relaunches fall back to buildCampaignDef's default workModels ['openai-codex/gpt-6-luna'] (campaign.ts:136). Worker flagged this in report and accepted as living-spec refinement; limitation recorded only in report, not in repo artifact (no 'workModels' mention in change dir), so operator may want it noted at merge time.
- Plan agreement minor-1 (openspec --all reported 14 items with 1 warning-level failure at plan time) no longer reproduces: --all now reports 18 items, 18 passed, exit 0, enumerates this change as valid. Tree evolved; no action needed.

Checks verified: Agreement (plan.json verdict=pass, blockers=[], slug matches, specFiles present; no work-blockers file existed); unit tests green (40 pass / 0 fail); full suite documented above; stale predicate verified as plan-guarded explicit conjunction (NOT !isLiveDetachedRun); read-only overlay pinned (byte-identity of run-state files after listing); resume delegation via injectable CampaignResumeLaunch (no module cycle); logs tail semantics correct with DEFAULT_LOG_TAIL_LINES=200; no tasks.md in change dir (intended); do-not-touch clean (no changes under vendor/, .beads/, docs/plans/taskflow-pilot/mvp/scripts/); CRLF preserved (0 bare LF); no mutation residue; all three increment pin groups reproduced green in reviewer's own run (stale overlay 6 pins, resume 7 pin-groups, logs 9 pins).

## Implemented diff

Working-tree changes, exactly 5 paths (`git status --porcelain`; nothing staged):

- `extensions/pi-agile/taskflow-launch.ts` (+291 lines): New exports `LivenessProbe`, `defaultLivenessProbe`, `isStaleRun`, `CampaignResumeInput`, `CampaignResumeOptions`, `CampaignResumeLaunch`, `DEFAULT_LOG_TAIL_LINES`; enhanced `isLiveDetachedRun` with injectable probe parameter; added resume delegation logic and logs tailing with evidence search chain. Key implementation: stale predicate uses explicit conjunction (not negation); EPERM counts as alive; injectable liveness probe for deterministic testing; evidence search chain gate-log → gate-json → result JSON → run-suffixed variants with campaign-level fallback.
- `extensions/pi-agile/index.ts` (+37 lines): Tool schema extended with action enum `list|stop|resume|logs`, added `taskId` and `lines` parameters; resume launches through injected `runLaunch` entry point (DI pattern avoids module cycle); shared bookkeeping function `trackLaunchedCampaign` reused across start/resume paths.
- `extensions/pi-agile/campaign.ts` (+13 lines): Exported helper `campaignWorktreeRoot` for consistent worktree-root convention derivation; refactored root calculation to use exported function.
- `tests/agile-campaigns.test.mjs` (+426 lines): Added 21 new test pins covering dead-host stale overlay (6 pin groups), resume delegation (7 pin-groups), logs tailing (9 pins); total test count increased from baseline 7 to 28 passing tests.
- `tests/detached-run-restore.test.mjs` (-1 line, +1 line): Updated signature assertion for enhanced `isLiveDetachedRun` function.

Scope confirmed independently: only these 5 paths appear plus the untracked change dir; no other files changed, nothing extra.

## Verification commands and results

| Command | Result |
|---|---|
| `node --test tests/agile-campaigns.test.mjs tests/detached-run-restore.test.mjs` | exit 0; **40 pass / 0 fail** (28 in agile-campaigns: 7 baseline + 21 new pins) |
| `npm run test:unit` | exit 1; **873 pass / 1 fail / 2 skip**; single failure is pre-existing agile-focus-work-review-artifact pin (see work-review minors); skips pre-existing ("removed with pi-agile-ex4o") |
| `openspec validate --all --strict --no-interactive --json` | Work-review rerun: exit 0, **18 items, 18 passed / 0 failed**, this change valid:true issues:[] |
| `openspec validate campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions --strict --no-interactive --json` | exit 0, `valid: true`, `issues:[]` |
| Stale predicate verification | Confirmed as explicit conjunction in taskflow-launch.ts isStaleRun: `status==='running' && detached===true && Number.isInteger(pid) && pid>=1 && !signal0SaysAlive`; EPERM=alive; pin 'pid-less, non-integer, non-positive and non-detached runs are never stale' covers anti-pattern |
| Read-only overlay pinning | Byte-identity of run-state files after listing confirmed; status filter matches on-disk status (dead run discoverable under status=running, reported failed-stale; enum unchanged) |
| Resume delegation verification | Injectable CampaignResumeLaunch via ctx (no module cycle - campaign.ts imports no taskflow-launch.ts; verified import graph); input {tasks,testCommand,mergeModel} matches LaunchInput; rides runLaunch (agile_run entry) incl. shared trackLaunchedCampaign bookkeeping; recovered args shape matches exactly what buildCampaignDef bakes (campaign.ts:266-270) |
| Logs tail verification | DEFAULT_LOG_TAIL_LINES=200 pinned; tail semantics correct; evidence chain gate-log -> gate-json -> result JSON -> run-suffixed variants, campaign-level fallback, named source, searched-paths error; byte-identity tree snapshots pin read-only; worktree-root convention independently recomputed in test |
| Do-not-touch compliance | No changes under vendor/, .beads/, docs/plans/taskflow-pilot/mvp/scripts/; only the 5 reported files changed; CRLF preserved (0 bare LF); no mutation residue |
| Increment pin groups reproduction | All three groups reproduced green in reviewer's own run: stale overlay 6 pins, resume 7 pin-groups, logs 9 pins |

## Remaining owner steps

### Critical path before completion

1. **Commit changes** — Only the 5 modified files should be staged (vendor/, .beads/, docs/plans untouched):
   ```bash
   git add extensions/pi-agile/taskflow-launch.ts \
           extensions/pi-agile/index.ts \
           extensions/pi-agile/campaign.ts \
           tests/agile-campaigns.test.mjs \
           tests/detached-run-restore.test.mjs \
           openspec/changes/campaign-control-upgrade-for-agile-campaigns-dead-host-detection-resume-and-logs-actions/
   git commit -m "feat(agile): add dead-host detection, resume and logs actions to campaigns"
   ```

2. **Push to remote** — Mandatory per project rules; work is incomplete until push succeeds:
   ```bash
   git pull --rebase
   br sync --flush-only
   git add .beads/
   git commit -m "chore: sync beads data"
   git push
   ```

3. **Close beads issue** — Use `br close <id>` with summary comment documenting what was done, who reviewed, commits, risks/minors.

4. **Verify completion** — Ensure `git status` shows "up to date with origin".

### Quality gates (already passed)

✅ All three increment pin groups reproduced green in reviewer's own run  
✅ Do-not-touch clean: no changes under vendor/, .beads/, docs/plans/taskflow-pilot/mvp/scripts/  
✅ CRLF preserved (0 bare LF); no mutation residue  
✅ Acceptance coverage complete: all 3 task requirements + no-new-IPC + do-not-touch + test:unit + engine-merge/closure mapped to spec requirements/scenarios and AC1-AC5  

### Important notes

- **No commit, push, `br close`, or human approval was performed by the flow**—parent/orchestrator handles those operations
- Pre-existing test failure requires operator attention outside this leaf scope (bead pi-agile-6bcq open)
- Resume limitation (workModels recovery) should be documented at merge time if relevant

## Risk assessment

**Low risk.** Changes are additive, well-tested, and follow established patterns. The one failing test is pre-existing and unrelated to this work. All critical functionality has been verified through comprehensive test coverage including edge cases (pid-less runs, EPERM handling, missing evidence scenarios).

**Recommendation:** Proceed with standard commit/push workflow after addressing the minor documentation note about resume limitations.

---

Gate verdict artifact stored at `.taskflow-mvp/gate-verdict.json`: verdict "pass", blockers [], minors 3 (pre-existing test failure, resume limitation note, plan-time validation evolution), checks 12 verification points documented. Base SHA for comparison: `9beb5b98d88f13502e8bc0e7a85fd0a1753031bd`.