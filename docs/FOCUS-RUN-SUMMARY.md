# Focus Run Summary: agile-campaigns-view-stop-tool

## Overview

This document summarizes the accepted focus run for the OpenSpec change `agile-campaigns-view-stop-tool`. The run implemented a new `agile_campaigns` tool that lists Taskflow campaign runs and stops individual runs via the shared host control channel. Both plan review and work review passed with no blockers.

## OpenSpec Slug and Agreement

**Slug:** `agile-campaigns-view-stop-tool`

**Agreement verdict:** PASS  
**Blockers:** None  
**Minor issues noted:**
- Duplicate scenario blocks in spec.md under "Status filter and limit cap" (cosmetic dedupe for next increment)
- Line-anchor drift: plan cited index.ts:158 for runCwd pattern; actual definition at :25 with usages at :183/:191/:211
- Run-level status enum includes "blocked" while filter enum is verbatim per requirements source (explicitly handled by spec scenario)

**Spec files:**
- `openspec/changes/agile-campaigns-view-stop-tool/proposal.md`
- `openspec/changes/agile-campaigns-view-stop-tool/specs/agile-campaigns-control/spec.md`

## Strict Validation Results

### Plan Review Validation
```bash
openspec validate --all --strict --no-interactive --json
# Exit 0: total=15 valid=15 invalid=0
# Target change: agile-campaigns-view-stop-tool valid=true issues=[]
```

### Work Review Validation
```bash
npm run test:unit
# Exit 0: 848 tests, 846 pass, 0 fail, 2 skipped (pre-existing)

openspec validate --all --strict --no-interactive --json
# Exit 0: summary totals items=15 passed=15 failed=0
# Target change: valid=true issues=[]
```

## Taskflow Save/Verify Results

Not applicable — no tasks.md in the change directory. Acceptance-item coverage replaces task coverage (intended just-enough shape). Flow sources untouched, so save/verify is N/A.

## Plan Review Verdict

**Verdict:** PASS  
**Blockers:** None  
**Minors:** 3 (duplicate scenarios, line-anchor drift, status enum handling)

**Key checks passed:**
- Invariant 1: pi.registerTool + Type.Object for three existing tools in index.ts; runCwd defined :25
- Invariant 2: TaskflowHost Pick includes "stop"; `await host.stop(runId)` at taskflow-launch.ts:330-331
- Invariant 3: runs/<flow>/<runId>.json + legacy flat fallback + index.json per store.js:6-10; sort key updatedAt ?? createdAt correct
- Invariant 4: stub-host recorded-calls fixture tests/agile-taskflow-launch.test.mjs:8-27
- Acceptance coverage: requirements-source items map to AC1/AC2/AC4 with runnable commands; AC3 schema pin exceeds source

## Work Review Verdict

**Verdict:** PASS  
**Blockers:** None  
**Minors:** 3 (startedAt vs createdAt factual correction, duplicate scenarios retained, review scratch probe outside repo)

**Key checks passed:**
- Agreement verified before inspection
- `node --test tests/agile-campaigns.test.mjs` exit 0: 7/7 pass (list fixtures running/failed/completed + broken-file skip; blocked runs unfiltered; per-flow dedupe; default action=list; stop delegates to stubbed host.stop exactly once; no-runId stop never touches host; schema pin)
- Out-of-scope guard: git status shows only extensions/pi-agile/index.ts + taskflow-launch.ts modified, tests/agile-campaigns.test.mjs and openspec change dir new; vendor/, .beads, docs/plans/taskflow-pilot/, mvp/scripts/ untouched
- Code-path verification: taskflowLaunchTool validates runId before getHost(); stop branch calls host.stop(runId) once via shared channel

## Implemented Diff

**Files modified:**
- `extensions/pi-agile/index.ts` (+20 lines): registers new `agile_campaigns` tool with list/stop actions, status filter, limit cap, and runId parameter
- `extensions/pi-agile/taskflow-launch.ts` (+145 lines): adds DEFAULT_CAMPAIGN_LIST_LIMIT, CampaignRunRow interface, scanCampaignRuns function (per-flow + legacy flat scanning, dedupe, skip malformed), campaignsTool backend

**Files created:**
- `tests/agile-campaigns.test.mjs`: 7 test cases covering list fixtures, blocked runs, per-flow dedupe, default action, stop delegation, no-runId guard, schema pin
- `openspec/changes/agile-campaigns-view-stop-tool/specs/agile-campaigns-control/spec.md`: spec delta for campaigns listing and stopping

**Total:** 164 insertions, 1 deletion across modified files; 2 new files

## Verification Commands and Results

### Test Suite
```bash
node --test tests/agile-campaigns.test.mjs
# Exit 0: 7/7 pass

npm run test:unit
# Exit 0: 848 tests, 846 pass, 0 fail, 2 skipped (pre-existing)
```

### OpenSpec Validation
```bash
openspec validate --all --strict --no-interactive --json
# Exit 0: items=15 passed=15 failed=0
# Target change valid=true issues=[]
```

## Remaining Owner Steps

The flow **did not** perform any of the following actions — they are delegated to the parent/orchestrator:

1. **Commit changes:** `git add` modified and new files, then `git commit -m "feat: add agile_campaigns tool for listing and stopping Taskflow runs"`
2. **Push to remote:** `git push` (if remote configured)
3. **Release sync:** Run `./release.ps1 -Sync` if fork changes were made (not applicable here — no vendor/ or fork changes)
4. **Issue closure:** Close the corresponding br issue with summary of what was implemented, reviewers, commits, and risks/minors

**Explicit statement:** No commit, push, `br close`, or human approval was performed by the flow. The parent/orchestrator handles all post-implementation steps per project workflow.

## Technical Notes

- **Timestamp fields:** RunState carries `createdAt`/`updatedAt` only (no `startedAt`); worker reported this factual correction with evidence, code and tests use createdAt/updatedAt
- **Status enum:** Filter enum is verbatim per requirements source; run-level status includes "blocked" which is explicitly handled by spec scenario ("unfiltered listing still shows every status present on disk, including blocked")
- **Scan order:** Per-flow subdirectories first, then legacy flat files; index.json and *.lock excluded; duplicate runId keeps per-flow copy (store dedupe order)
- **Host delegation:** Stop action rides the same host control channel as `agile_taskflow` stop; taskflowLaunchTool validates runId before resolving host

## Acceptance Criteria Coverage

All requirements-source items map to acceptance criteria with runnable commands:
- **AC1:** List parsing over fixtures (running/failed/completed + unreadable skip) → covered by tests/agile-campaigns.test.mjs
- **AC2:** Stop delegation to stub host.stop → covered by test "stop delegates to stubbed host.stop exactly once"
- **AC3:** Schema pin exceeds source requirements → pinned in test suite
- **AC4:** `npm run test:unit` green on merged tree → verified (846 pass, 0 fail)

Out-of-scope items (vendor/, .beads, docs/plans/taskflow-pilot/, mvp/scripts/) match requirements-source "Do not touch" list. Two factual corrections (per-flow layout, no startedAt) are reported deviations with verified evidence, not silent absorptions.