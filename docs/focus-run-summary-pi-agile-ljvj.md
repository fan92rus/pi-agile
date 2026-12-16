# Focus Run Summary: pi-agile-ljvj

## OpenSpec Change

**Slug:** `fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget`

**Files:**
- `openspec/changes/fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget/proposal.md`
- `openspec/changes/fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget/specs/isolated-focus-runs/spec.md`

**Validation:** `openspec validate --all --strict --no-interactive --json` → exit 0, 23/23 valid, target change VALID.

---

## Planner/Reviewer Agreement

**Verdict:** PASS  
**Blockers:** [] (none)  
**Slug confirmed:** `fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget`

**Key minors noted in plan review:**
- Budget tension: spec req 3 floor 1,200,000 ms vs proposal's 30-min reachable hold (phase cap); 1.2M does not cover it — recommendation 1,800,000 ms recorded as open question; worker should pick 1.8M to satisfy "cover the worst observed hold"
- Pin home placement left open (campaign-builder.test.mjs natural budget-pin home)
- Scope reading: implement raise for all campaign merge-lock phases to satisfy both readings
- Task text '6-15x' vs plan-measured 6x (30min/5min); 15x = 75min exceeds 30-min phase cap — plan's phase-cap bound is coherent one
- release.ps1 -Sync saved-def regeneration is operator-run, outside leaf scope

---

## Work Review Verdict

**Verdict:** PASS  
**Blockers:** [] (none)

**Minors carried from previous round:**
1. Stale saved user-scope copy: `~/.pi/taskflows/tf/mvp/scripts/` has no epic-land.mjs and its post-merge-gate.mjs has 0 TF_MVP_TEST_LOCK_WAIT_MS matches. Source has binding at post-merge-gate.mjs:121 and epic-land.mjs:90. **Action required:** run `release.ps1 -Sync` before next campaign launch.
2. Proposal.md Impact 'Unchanged' list still names 'epic-land.mjs landing lock (master lock by design)' while epic-land.mjs IS modified in this change (waitMs binding at epic-land.mjs:90). Doc-completeness gap; spec.md req 3 satisfied by code.
3. Epic-land budget==cap interaction: TF_MVP_TEST_LOCK_WAIT_MS=1_800_000 equals epic-land's raised 30-min phase cap (campaign.ts:351); waiter behind full 30-min hold is engine-killed at own cap as lock frees — still loud (non-zero exit), never silent green. Same accepted trade-off as post-merge-gate cap note.
4. Apply-suite timing variance: 29/29 green in 123s on reviewer run (worker measured 222s under heavy load; 180s budget). Pre-existing flake risk under CI load.
5. Comment claim 'engine script cap 1_800_000' (campaign.ts:354): no engine-side timeout cap found in installed pi-taskflow dist or fork src; 1_800_000 is established bound in codebase. Comment-accuracy nit only.

---

## Implementation Diff

**Branch:** `tf-focus/pi-agile-ljvj`  
**Status:** 9 uncommitted changes (8 modified files + 1 untracked openspec directory)

### Modified Files (8)

| File | Changes |
|------|---------|
| `docs/plans/taskflow-pilot/agile-focus-worktree.ts` | Epic-mode post-merge-gate binds `TF_MVP_MERGE_LOCK={args.epicLock}` instead of master lock |
| `docs/plans/taskflow-pilot/mvp/scripts/epic-land.mjs` | Added `parseLockWaitMs` import, EPIC_LAND_LOCK_WAIT_MS=1_800_000 constant, waitMs binding via env var |
| `docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs` | Added `parseLockWaitMs` import, GATE_LOCK_WAIT_MS=1_800_000 constant, gate lock waitMs binding |
| `extensions/pi-agile/campaign.ts` | Exported CAMPAIGN_LOCK_WAIT_MS=1_800_000; loop adds TF_MVP_TEST_LOCK_WAIT_MS to all phases with TF_MVP_MERGE_LOCK; epic-land timeout raised 600k→1.8M and carries budget binding |
| `tests/agile-focus-worktree-apply.test.mjs` | New behavioral pin: epic-land budget 1500 < hold 6000 → non-zero exit, lock dir named, master unmoved |
| `tests/agile-focus-worktree-contract.test.mjs` | Contract pins for both modes (task mode keeps master lock, epic mode uses epicLock) |
| `tests/campaign-builder.test.mjs` | Top-level phases incl. epic-land + cap-fit assertion |
| `tests/campaign-timeouts.test.mjs` | Budget pin tests |

**Diff stats:** 8 files changed, 258 insertions(+), 9 deletions(-)

### Untracked Directory

```
openspec/changes/fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget/
├── .openspec.yaml
├── proposal.md
└── specs/isolated-focus-runs/spec.md
```

---

## Verification Commands & Results

### Gate Tests (npm run test:unit)

**Command:** `npm run test:unit`  
**Result:** exit 0, **899 tests**, 897 pass, 0 fail, 2 skipped

### Targeted Test Suites

| Command | Result | Notes |
|---------|--------|-------|
| `node --test tests/agile-focus-worktree-contract.test.mjs tests/campaign-builder.test.mjs tests/campaign-timeouts.test.mjs` | 57/57 pass, exit 0 | All contract/budget pins green |
| `node --test tests/agile-focus-worktree-apply.test.mjs` | 29/29 pass, exit 0, 123s | Behavioral fixture verified |
| `openspec validate --all --strict --no-interactive --json` | exit 0, 23/23 items valid | Target change VALID |

### Acceptance Criteria Verification

**AC1 — Epic-mode gate holds epic merge lock:**
- ✅ agile-focus-worktree.ts:172 binds `TF_MVP_MERGE_LOCK={args.epicLock}` for epic mode
- ✅ phase-runner.mjs wraps post-merge-gate in `withLock(epicLock, waitMs=parseLockWaitMs(env, WAIT_MS))`
- ✅ post-merge-gate.mjs resolves epicPath from TF_MVP_MERGE_REPO and runs rev-parse/merge-base under lock
- ✅ Task mode keeps master lock (contract pin green, both modes)

**AC2 — Loud refusal on lock acquisition failure:**
- ✅ post-merge-gate.mjs catch → exit(1)
- ✅ merge-lock.mjs throws `'timed out waiting for merge lock: <dir>'`
- ✅ Artifact status:'ok' only on gate pass, 'skipped' only on main-not-moved
- ✅ No artifact on any lock-failure path (apply + timeouts pins green)

**AC3 — Campaign lock wait budget covers worst hold:**
- ✅ CAMPAIGN_LOCK_WAIT_MS=1_800_000 (campaign.ts:64) ≥ 1,200,000 floor AND = 30-min phase cap
- ✅ Bound per call into every leaf phase carrying TF_MVP_MERGE_LOCK (campaign.ts:296-299 loop) + epic-land (:356)
- ✅ Internal gate lock takes parseLockWaitMs(env, GATE_LOCK_WAIT_MS=1_800_000) (post-merge-gate.mjs:121)
- ✅ epic-land.mjs:90 same pattern
- ✅ merge-lock.mjs defaults unchanged (WAIT_MS=5*60*1000 :5, DEFAULT_LOCK_WAIT_MS=600000 :11)

**Previous-round blocker fix verification (epic-land wait budget):**
- ✅ epic-land.mjs:90 withLock(..., {waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, EPIC_LAND_LOCK_WAIT_MS=1_800_000)})
- ✅ campaign.ts:356 epic-land run binds TF_MVP_TEST_LOCK_WAIT_MS=CAMPAIGN_LOCK_WAIT_MS
- ✅ epic-land phase cap 600000→1_800_000 (campaign.ts:351)
- ✅ Pins: campaign-builder.test.mjs new test (top-level phases incl. epic-land + cap-fit assertion) and apply-test epic-land behavioral pin (budget 1500 < hold 6000 → non-zero exit, lock dir named, master unmoved)

---

## Remaining Owner Steps

The flow completed planning, implementation, and dual reviews (plan-review PASS, work-review PASS). The following steps are **NOT performed by the automated flow** and require owner action:

1. **Commit changes** — Stage and commit the 8 modified files + untracked openspec directory
   ```bash
   git add docs/plans/taskflow-pilot/agile-focus-worktree.ts \
           docs/plans/taskflow-pilot/mvp/scripts/epic-land.mjs \
           docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs \
           extensions/pi-agile/campaign.ts \
           tests/agile-focus-worktree-apply.test.mjs \
           tests/agile-focus-worktree-contract.test.mjs \
           tests/campaign-builder.test.mjs \
           tests/campaign-timeouts.test.mjs \
           openspec/changes/fix-merge-shared-lock-for-epic-worktree-post-merge-gate-raise-merge-lock-wait-budget/
   
   git commit -m "fix(engine): A-F2/A-F3 merge-lock race+budget per openspec change
   
   - Epic-mode post-merge-gate acquires per-epic merge lock (not master)
   - Raise campaign lock wait budget to 1.8M ms (covers 30-min phase cap)
   - Loud refusal on lock acquisition failure (no silent green)
   - Pins: contract, builder, apply, timeouts suites all green
   
   Closes audit r10 findings A-F2, A-F3 (br pi-agile-ljvj)"
   ```

2. **Push to remote** — Push branch `tf-focus/pi-agile-ljvj` to origin
   ```bash
   git push origin tf-focus/pi-agile-ljvj
   ```

3. **Release sync** — Regenerate saved user-scope copies (operator-run per plan)
   ```powershell
   .\release.ps1 -Sync
   ```
   This updates `~/.pi/taskflows/tf/mvp/scripts/` with the new epic-land.mjs and post-merge-gate.mjs bindings.

4. **Issue closure** — Close br issue `pi-agile-ljvj` with evidence summary
   ```bash
   br close pi-agile-ljvj --comment "Focus run complete: plan-review PASS, work-review PASS. Gates: npm run test:unit 899/0, targeted 57+29 pass. Commit pending."
   ```

5. **Human approval** — Final sign-off before merging to main (if applicable)

---

## Critical Note

**No commit, push, `br close`, or human approval was performed by the automated flow.** The parent/orchestrator handles these steps. The current state is:
- Branch `tf-focus/pi-agile-ljvj` exists locally
- 9 uncommitted changes ready for staging
- All gates passed (899 unit tests, 57+29 targeted tests, openspec validation)
- Dual reviews completed (planner agreement PASS, work-review PASS)
- Ready for owner commit/push/release-sync/close sequence