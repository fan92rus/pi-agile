# Focus Run Summary: worktree-gate-before-merge

## OpenSpec Change

**Slug:** `worktree-gate-before-merge`  
**Status:** Validated and accepted

The change adds a pre-merge gate phase to the agile-focus-worktree flow, ensuring that test suite validation occurs before any merge operations. The gate runs after focus completion but before merge-agent execution.

## Planner/Reviewer Agreement

**Verdict:** PASS  
**Blockers:** None  
**Slug:** `worktree-gate-before-merge`

### Spec Files
- `openspec/changes/worktree-gate-before-merge/proposal.md`
- `openspec/changes/worktree-gate-before-merge/specs/isolated-focus-runs/spec.md`

### Validation Results
- **OpenSpec validate:** Exit 0 — 18 items / 18 passed / 0 failed
- **OpenSpec status:** Proposal + specs present; design/tasks deferred (intended)

### Minor Observations (Non-blocking)
1. Failure-path documentation lines reference old chain (`worktree-prepare → focus → cleanup`) but real chain now includes `worktree-gate` between focus and cleanup
2. Post-merge-gate citation references lines :54-56 which are the refresh-baseline branch; main gate spawn is at :118/:128
3. Contract test title "nine locked phases" becomes ten with new phase — covered by existing pin updates

## Work Review Verdict

**Verdict:** PASS  
**Blockers:** None  

### Pre-existing Test Failures (Not caused by this change)
Two test failures exist in HEAD prior to this change set:
1. `tests/agile-focus-openspec.test.mjs:257` — saved user-scope flow content mismatch
2. `tests/agile-focus-work-review-artifact.test.mjs:26` — work-review tools assertion stale

**Proof of pre-existence:** Pure HEAD extraction (git archive HEAD, junctioned node_modules, change set absent) fails same 2 tests identically. Git diff shows empty changes on both test files and related config.

**Attribution:**
- (a) Commit 1481f4d set work-review tools to `[read,write,bash,ctx_read,ctx_write]` but missed updating the pin assertion
- (b) Saved user-scope flow has drift from source in task strings (owner decision required)

**Escalation for orchestrator/owner:** Land sibling leaf's flow fix plus stale-pin update at/before integration. Do NOT re-dispatch this leaf for these two reds.

### Additional Notes
- Stale derived copy at `~/.pi/agent/taskflows/agile-focus-worktree.json` holds nine-phase definition while source builder produces ten phases. No repo code consumes the saved copy; regenerate via launch-recipe step 1 or `release.ps1 -Sync` after integration.
- Worker ran only 9 targeted files and disclosed scoping limitation; full gate is work-review owner's duty and was run independently by reviewer.

## Implementation Diff

The implementation adds a `worktree-gate` phase to the linear chain:
```
worktree-prepare → focus → worktree-gate → merge-agent → ...
```

### Changed Files (8 modified, 2 new)

**Modified:**
- `docs/CAMPAIGN.md` — updated phase count and order documentation
- `docs/plans/taskflow-pilot/agile-focus-worktree.md` — added worktree-gate phase description
- `docs/plans/taskflow-pilot/agile-focus-worktree.ts` — builder function adds gate phase
- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` — comment update
- `extensions/pi-agile/taskflow-launch.ts` — comment updates (nine→ten)
- `skills/agile-solve/SKILL.md` — Russian docs updated
- `tests/agile-focus-worktree-contract.test.mjs` — pins updated for ten phases
- `tests/campaign-builder.test.mjs` — phase list assertions updated

**New:**
- `docs/plans/taskflow-pilot/mvp/scripts/worktree-gate.mjs` (106 lines) — gate script implementation
- `tests/agile-focus-worktree-gate.test.mjs` (236 lines) — comprehensive test suite
- `openspec/changes/worktree-gate-before-merge/` — spec directory with proposal and delta spec

### Key Changes
- New phase inserted between focus and merge-agent
- Gate executes test command specified in args, captures output to artifacts
- Red gate blocks merge-agent execution (non-zero exit aborts run)
- Numbers from gate output feed into merge-agent decision input via `{steps.worktree-gate.output}`
- Merge-time gate and base flow remain unchanged
- Timeout cap: 1_500_000 ms (configurable via TF_MVP_GATE_TIMEOUT_MS)
- Artifacts: `<worktree>/.taskflow-mvp/worktree-gate.log` and `.json`

### Verification Commands

#### Full Test Suite
```bash
npm run test:unit
```
**Results:** 
- Run 1: Exit 1 — 864 tests / 860 pass / 2 fail / 2 skipped
- Run 2 (mandatory re-run): Identical results — reproducible, not infrastructure
- Both failures are pre-existing (proven above)

#### Change-set Specific Tests
```bash
node --test tests/agile-focus-worktree-gate.test.mjs
```
**Result:** 9/9 pass — all change-set assertions green

#### OpenSpec Validation
```bash
openspec validate --all --strict --no-interactive --json
```
**Result:** Exit 0 — 18 items / 18 passed / 0 failed

#### Structural Validation
```bash
validateTaskflow strict
verifyTaskflow
```
**Result:** 0 real errors (1 advisory filtered by contract pin); ok=true issues=0

### Acceptance Criteria Coverage

✅ **Req 1:** Pre-merge gateCommand with timeout, log, artifact  
✅ **Req 2:** Red gate blocks before focus-merge (pin 7 + schema.js:346 + red-exit pin)  
✅ **Req 3:** Numbers into merge-agent decision input (prompt binds `{steps.worktree-gate.output}`)  
✅ **Req 4:** Merge-time gate + base flow unchanged (empty diff + green pins)

### Forbidden Paths Verified Unchanged
- `docs/plans/taskflow-pilot/agile-focus.json`
- `extensions/pi-agile/index.ts`
- `vendor/`
- `.beads/`
- `post-merge-gate.mjs`
- `report.mjs`

## Remaining Owner Steps

The following steps were **NOT performed** by the automated flow and require manual intervention:

### 1. Commit Changes
```bash
git add docs/CAMPAIGN.md \
        docs/plans/taskflow-pilot/agile-focus-worktree.md \
        docs/plans/taskflow-pilot/agile-focus-worktree.ts \
        docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs \
        extensions/pi-agile/taskflow-launch.ts \
        skills/agile-solve/SKILL.md \
        tests/agile-focus-worktree-contract.test.mjs \
        tests/campaign-builder.test.mjs \
        docs/plans/taskflow-pilot/mvp/scripts/worktree-gate.mjs \
        tests/agile-focus-worktree-gate.test.mjs \
        openspec/changes/worktree-gate-before-merge/

git commit -m "feat(flow): add pre-merge gate phase to agile-focus-worktree"
```

### 2. Push to Remote
```bash
git push
```

### 3. Release Sync
Regenerate derived copies after integration:
```powershell
.\release.ps1 -Sync
```
Or use launch-recipe step 1 (builder → def JSON).

### 4. Issue Closure
Close the corresponding beads issue with summary:
```bash
br close <issue-id> --comment "Implemented worktree-gate-before-merge. Added pre-merge gate phase blocking merge-agent on test failure. All acceptance criteria met. Pre-existing test failures documented and escalated."
```

### 5. Address Pre-existing Failures (Separate Effort)
The two pre-existing test failures require separate attention:
- Update stale pin assertion in `tests/agile-focus-work-review-artifact.test.mjs:29`
- Resolve user-scope flow drift (owner decision on Compact-output rule inclusion)

**Do not re-dispatch this leaf for these issues.** They are outside the scope of this change set.

---

## Important Notice

**No commit, push, `br close`, or human approval was performed by the automated flow.** The parent/orchestrator handles those steps manually. This document summarizes what was implemented and verified, but does not constitute completion of the workflow.