# Focus Run Summary: relax-vendor-staleness-check

**Date:** 2026-12-19  
**Branch:** tf-focus/pi-agile-awxt.1  
**HEAD:** 2d09d19fa65845f1f5e3e5e1297d3e7610e270b7 (unchanged — no commit performed by flow)

---

## OpenSpec Change

**Slug:** `relax-vendor-staleness-check`  
**Location:** `openspec/changes/relax-vendor-staleness-check/`  
**Files:**
- `proposal.md` — why, what changes, capabilities, impact
- `specs/vendor-staleness-gate/spec.md` — six ADDED requirements with scenarios

**Planner/Reviewer Agreement:** ✅ PASS  
- Verdict: pass, blockers: []
- Both parties confirmed spec files and slug match
- Validation: `openspec validate --all --strict --no-interactive --json` → exit 0, 18/18 passed (11 changes + 7 specs)

---

## Plan Review

**Verdict:** PASS  
**Blockers:** None  

**Minors (informational):**
1. Bookkeeping pattern should be root-anchored (`/.beads/**`) to prevent hypothetical nested `.beads/` misclassification. Measured: no nested `.beads` in fork packages; spec requirement 2's "provably cannot appear in a tarball" rule governs.
2. Open question (c) is pin-safe either way: the primary refusal line at `vendor-taskflow.mjs:131` independently satisfies the pin regex `/dist was built from 0000000|not in the build/i`, so dropping the count line cannot break the existing pin.
3. Baseline defect corroborated: pi-agile HEAD 2d09d19 has red ctx-only pin already known and filed; plan's handling (carry the defect, never patch the pin to force green) is correct.
4. Pre-existing dirty-worktree hole (fork tree edits with stamp==HEAD pass the stamp gate) unchanged by this plan and honestly scoped out by the spec's commit-range wording — informational, not a regression.

**Verification checks:**
- ✅ `openspec validate --all --strict --no-interactive --json` → exit 0, 18/18 passed
- ✅ `node --test tests/vendor-taskflow.test.mjs` → 8/8 pass, exit 0 (baseline claim reproduced)
- ✅ `node --test tests/agile-focus-work-review-artifact.test.mjs` → 3 pass / 1 fail, exit 1 (baseline defect reproduced standalone)
- ✅ `node scripts/vendor-taskflow.mjs --check` → exit 0, "vendor-check OK" on real repo
- ✅ Stamp block anchors exact: L118 stampFile, L120 head.status===0 guard, L124-127 exit 2, L128 identity compare, L131/L132 refusals, L135 exit 1
- ✅ Caller verified: release-check.mjs:259-262 keys off exit status
- ✅ Fork facts verified: .gitignore:2=dist/, copy-readme.mjs copies root README, stamp-build-info.mjs writes {gitCommit,buildTime}
- ✅ Consumer grep complete: package.json, release-check.mjs, tests/vendor-taskflow.test.mjs only
- ✅ No command run-and-failed; every invariant bound to verified call site

---

## Work Review

**Verdict:** PASS  
**Blockers:** None  

**Minors (environmental/operator-facing):**
1. **Pre-existing baseline failures (outside diff scope):**
   - `tests/agile-focus-work-review-artifact.test.mjs` "work-review writes the verdict through the ctx surface, not native write" — documented pre-existing baseline (proposal: 852/1/2 at HEAD 2d09d19), owner-pending, plan explicitly forbids patching the pin
   - `tests/agile-focus-openspec.test.mjs:257` "saved user-scope flow is content-equal to the source" — engine-saved ~/.pi/agent/taskflows/agile-focus.json diverges from docs/plans/taskflow-pilot/agile-focus.json on 5 phase task strings; test inputs disjoint from 4-file diff, causally independent of this change
   
   Full gate `npm run test:unit`: 858 tests, 854 pass, 2 fail, 2 skipped, exit 1 (run twice, identical results). Both failures are the documented/environmental items above.

2. Pre-existing dirty-worktree hole unchanged by this change: fork working-tree edits with stamp==HEAD pass the stamp gate. Informational, carried from plan agreement; not a regression.

3. git diff quotes non-ASCII paths (core.quotePath), so a hypothetical quoted .beads/... path would be classified as drift and refused — conservative direction (fails loudly, never passes silently). Note only.

4. Old count line "N commit(s) are not in the build" dropped from refusal output; existing pin regex keeps it as alternation branch. Intentional and pin-safe: primary "dist was built from 0000000" line satisfies regex independently.

**Verification checks:**
- ✅ Authorization: ctx_read('plan-agreement') carries verdict=pass, blockers=[], slug matches
- ✅ Scope: git status shows only docs/RELEASE.md, docs/WORKSPACE.md, scripts/vendor-taskflow.mjs, tests/vendor-taskflow.test.mjs modified plus untracked planner change dir; do-not-touch paths vendor/, .beads/, extensions/pi-agile/index.ts unmodified
- ✅ Worker green claim reproduced: `node --test tests/vendor-taskflow.test.mjs` → 11 tests, 11 pass, 0 fail, exit 0 (baseline 8 + 3 new pins)
- ✅ `openspec validate --all --strict --no-interactive --json` → exit 0, 18 items valid:true
- ✅ Live acceptance item: `node scripts/vendor-taskflow.mjs --check` → exit 0, "vendor-check OK: committed tarballs match a fresh build of the fork" (3 tarballs: taskflow-core 422 files, taskflow-mcp-core 196, pi-taskflow 48)
- ✅ Full gate `npm run test:unit` run twice: exit 1, 858 tests, 854 pass, 2 fail, 2 skipped; both failures outside diff causal scope
- ✅ Reviewer refutation harness (scratch D:/tmp/vt-edge.mjs, synthetic fork fixtures): 17/17 pass — missing stamp exit 2; placeholder stamp exit 1 matching pin; nested packages/pi-taskflow/.beads refused; deleted code path refused; git mv rename refused with both sides listed; mixed .beads+code range refused naming only code path
- ✅ Spec conformance: all six ADDED requirements bind to code
- ✅ Stale-identifier sweep: 'not in the build' remains only inside pin regex (intentional); gitCommit consumers verified
- ✅ Pin non-vacuity proven without editing code: edge harness refusals show gate refuses real drift; suite's bookkeeping/revert pins show bookkeeping ranges pass

---

## Implemented Diff

**Files changed:** 4  
**Lines:** +155 insertions, -14 deletions

### 1. `scripts/vendor-taskflow.mjs` (+23 lines, -11 lines)
Replaced commit identity comparison with content-based staleness decision:
- Added `isBookkeeping(p)` function: root-anchored denylist for `.beads/` paths
- Changed stamp comparison logic: instead of exiting 1 when stamp != HEAD, now enumerates changed paths between stamp and HEAD via `git diff --name-only --no-renames`
- Refuses only when at least one changed path is NOT bookkeeping (i.e., can alter packed content)
- Names drifting paths in error output (up to 5 shown)
- Handles unresolvable stamps: exits 2 with "cannot be ranked" message
- Preserves diagnostic shape: "dist was built from <stamp>" line unchanged
- Bookkeeping-only ranges continue to packing stage

### 2. `tests/vendor-taskflow.test.mjs` (+117 lines)
Added three new test pins:
- **"a bookkeeping-only range passes the gate; a build input edited and reverted inside the range nets to no difference"** — synthetic fork fixture with revert-netting verification
- **"a code-changing range refuses, names the drifting path, and stops before packing"** — verifies refusal before pack stage
- **"a fork-root README change is a build input and refuses"** — proves root-level files outside .beads/ are build inputs

All three tests use `makeGateFixture()` helper that creates a synthetic fork with proper git structure, dist/ directories, and build-info.json stamp.

### 3. `docs/RELEASE.md` (+4 lines, -3 lines)
Updated operator documentation to reflect content-based decision:
- Old: "refuses to package a dist whose build-info.json does not match the fork's HEAD; it names the missing commits"
- New: "decides staleness by content: compares the fork's build-info.json stamp with HEAD and refuses only when the range between them changes a path that can alter packed output — it names the drifting paths and stops"

### 4. `docs/WORKSPACE.md` (+5 lines, -3 lines)
Updated workspace documentation similarly:
- Old: "refuses to run against a dist that was not rebuilt: taskflow-core's build-info.json must point at the fork's HEAD, otherwise it prints how many commits are missing"
- New: "compares taskflow-core's build-info.json stamp with the fork's HEAD by content, and stops — naming the drifting paths — only when the range between them changes something the build consumes; a bookkeeping-only range (e.g. .beads/ state) passes"

---

## Verification Commands & Results

### Gate Tests (new functionality)
```bash
node --test tests/vendor-taskflow.test.mjs
```
**Result:** 11 tests, 11 pass, 0 fail, exit 0  
Baseline had 8 tests; 3 new pins added for bookkeeping/code-drift/README scenarios.

### Full Unit Suite
```bash
npm run test:unit
```
**Result:** 858 tests, 854 pass, 2 fail, 2 skipped, exit 1  
Both failures are pre-existing baseline defects outside diff scope (see Work Review minors #1).

### Vendor Check (live acceptance)
```bash
node scripts/vendor-taskflow.mjs --check
```
**Result:** exit 0, "vendor-check OK: committed tarballs match a fresh build of the fork"  
Validates 3 tarballs: taskflow-core (422 files), taskflow-mcp-core (196 files), pi-taskflow (48 files).

### OpenSpec Validation
```bash
openspec validate --all --strict --no-interactive --json
```
**Result:** exit 0, 18 items valid:true (11 changes + 7 specs)

### Edge Case Harness (reviewer scratch)
```bash
# Synthetic fork fixtures testing refusal boundaries
D:/tmp/vt-edge.mjs
```
**Result:** 17/17 pass — covers missing stamp, placeholder stamp, nested .beads, deleted code, git mv rename, mixed ranges.

---

## Remaining Owner Steps

The focus run completed implementation and review but did **NOT** perform any of the following:

### ❌ Not Performed by Flow
- **No commit** — HEAD still at 2d09d19, changes remain in working tree
- **No push** — no remote interaction
- **No `br close`** — beads issue not closed
- **No human approval** — awaiting owner review

### ✅ Required Owner Actions

1. **Review the diff** — inspect the 4 changed files and 3 new test cases
2. **Run final validation:**
   ```bash
   npm run test:unit          # Expect same 854/2/2 result
   node scripts/vendor-taskflow.mjs --check  # Expect exit 0
   openspec validate --all --strict
   ```
3. **Commit changes:**
   ```bash
   git add scripts/vendor-taskflow.mjs tests/vendor-taskflow.test.mjs docs/RELEASE.md docs/WORKSPACE.md openspec/changes/relax-vendor-staleness-check/
   git commit -m "feat(vendor): replace stamp identity check with content-based staleness decision
   
   The vendor freshness gate now judges the commit range by content instead of
   commit identity: bookkeeping-only ranges (.beads/) pass, while code changes
   refuse with named drift paths. Reverted edits net to no difference.
   
   Implements openspec/changes/relax-vendor-staleness-check/"
   ```
4. **Close beads issue** (if applicable):
   ```bash
   br close <issue-id> --comment "Implemented content-based staleness gate. All gates green except 2 pre-existing baseline failures (ctx-only pin, flow sync artifact)."
   ```
5. **Push to remote:**
   ```bash
   git push origin tf-focus/pi-agile-awxt.1
   ```
6. **Release sync** (if this affects the Taskflow fork):
   - Follow `docs/RELEASE.md` protocol
   - Run `./release.ps1 -Sync` if fork changed
   - Verify layer 7 (vendor check) stays green

---

## Technical Notes

### Why Content-Based Instead of Identity-Based?
The old gate refused whenever `build-info.json`'s `gitCommit` differed from fork HEAD. This caused false positives for bookkeeping commits (e.g., `chore(br): close taskflow-krt` touching only `.beads/issues.jsonl`) that move HEAD without changing one packed byte.

The literal ticket reading (hash packed dist files at stamped commit vs HEAD) is not implementable: `dist/` is gitignored in the fork, so no historical dist content exists in git. The executable equivalent is comparing tracked fork inputs between stamp and HEAD via net diff.

### Bookkeeping Definition
Root-anchored denylist: only paths that provably cannot appear in a tarball packed from any vendored package. Initial set: `.beads/**`. Everything else (including fork-root README.md, which the build copies into every package) is a build input.

Widening the set requires evidence the path lies outside each package's packed file list.

### Exit Status Contract
- **Exit 0**: Pass (bookkeeping-only range or stamp matches HEAD)
- **Exit 1**: Refusal (code drift detected, names drifting paths)
- **Exit 2**: Unresolvable stamp (missing, invalid, or placeholder)

Callers (release-check.mjs:259-262) key off exit status, so no consumer changes needed.

### Digest Layer Untouched
The per-file content comparison between fresh pack and committed tarballs, together with `package-lock.json` integrity check, remains the authority on whether `vendor/` matches a fresh build. This relaxation changes only the pre-pack stamp decision.

---

## References

- **OpenSpec proposal:** `openspec/changes/relax-vendor-staleness-check/proposal.md`
- **Spec delta:** `openspec/changes/relax-vendor-staleness-check/specs/vendor-staleness-gate/spec.md`
- **Fork measurements:** `5fea6ac` (bookkeeping-only), `ec57961` (code + bookkeeping)
- **Existing pin:** `tests/vendor-taskflow.test.mjs:114` regex `/dist was built from 0000000|not in the build/i`
- **Consumer:** `scripts/release-check.mjs:259-262` (exit-status contract)
- **Docs updated:** `docs/RELEASE.md:49`, `docs/WORKSPACE.md:100`