# Proposal

## Why

Audit round 9, finding A1 (docs-drift class): operator docs advertised tool parameters that had been
removed or renamed, and nothing in the test suite caught it. There is no pin binding the documented
argument surface to the actual tool schemas, so docs can drift again silently. Measured on this tree
(HEAD 977a481): `docs/CAMPAIGN.md` misses 16 of the 26 schema argument names and
`skills/agile-solve/SKILL.md` misses 10 — the pin is red on the current tree until the docs are
synced in the same pass.

## What Changes

- Add `tests/docs-drift-pin.test.mjs`: extract every tool-schema argument name from
  `extensions/pi-agile/index.ts` by source-text parsing (runtime schema import is infeasible —
  `@sinclair/typebox` is not resolvable from this repo's `node_modules`), then assert each name is
  mentioned, whole-word and case-sensitive, in `docs/CAMPAIGN.md` and in `skills/agile-solve/SKILL.md`
  (whole file, rule block included). Extraction yielding zero tools or zero arguments fails the test
  (non-vacuity guard). Precedents for source-text schema pinning already exist in
  `tests/agile-campaigns.test.mjs:116` and `tests/single-task-run.test.mjs:123`.
- Fix the current drift in the same pass (wording only, no behavior change):
  - `docs/CAMPAIGN.md` gains the 16 missing names: `attachUi, bundleScript, cwd, debug,
    launchTimeoutMs, limit, lines, maxParallel, maxSprints, mergeApproval, orchestratorTarget, runId,
    sprintTasks, taskId, tasks, testCommand`.
  - `skills/agile-solve/SKILL.md` gains the 10 missing names: `attachUi, bundleScript, debug,
    launchTimeoutMs, limit, lines, maxSprints, mergeApproval, orchestratorTarget, sprintTasks`.
  - Lists are measured at plan time with the whole-word case-sensitive matcher; re-derive if the tree
    moves before implementation.
- Interpretation note: the task says "docs/CAMPAIGN.md (and the skill rule block)". The scan targets
  the **whole** SKILL.md file with its rule block included, per the prior plan review (verdict pass):
  the rule block alone misses 22 of 26 names, and pinning all 26 inside that short operational list
  would bloat it. Normative text lives in the delta spec, Requirement 2.

## Capabilities

### New Capabilities
- `tool-documentation`: the operator docs (campaign runbook + agile-solve skill) must mention every
  tool-schema argument name actually registered by the pi-agile extension, enforced by a test pin.

### Modified Capabilities

(none — no existing capability's requirements change; the nearest neighbor,
`isolated-focus-runs`, pins the 15-argument worktree-def surface, a different argument source)

## Impact

- **New file:** `tests/docs-drift-pin.test.mjs` — auto-included by the existing gate
  `package.json:63` (`node --test --test-concurrency=4 "tests/!(pi-rpc-*).test.mjs"`); no
  `package.json` change.
- **Docs edited (wording only):** `docs/CAMPAIGN.md`, `skills/agile-solve/SKILL.md`. Edits must
  preserve existing doc-shape pins: exactly one plain ```text arg-list block per doc equal to the
  pinned 15-name worktree table (`tests/agile-focus-worktree-docs.test.mjs:52-58`,
  `tests/agile-focus-worktree-contract.test.mjs:465-476`), the SKILL.md focus-slice headings and no
  banned identifiers inside it (`tests/agile-focus-openspec.test.mjs:18-23`), no `bd` word in SKILL.md
  (`tests/skill-dependency-gate.test.mjs:43`), no stale `(11)`/`eleven` counts, no new `D:/tmp`
  examples (`tests/agile-focus-worktree-docs.test.mjs:83-84`).
- **Not touched:** `extensions/` source logic (read-only input to the pin),
  `docs/plans/taskflow-pilot/mvp/scripts/`, `vendor/`, `.beads` history, `package.json`, derived
  skill copies (`~/.agents/skills/agile-solve` — owned by `release.ps1 -Sync`).
- **Engine-owned:** merge and issue closure are performed by the campaign engine, not by this change.