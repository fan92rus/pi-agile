# Design

## Context

`docs/plans/taskflow-pilot/agile-focus-worktree.md` (123 lines) is the reference for the saved
`agile-focus-worktree` flow: the 11-argument contract, the nine-phase order and cwd split, the
`TF_MVP_PUSH` publication gate, the base-moved policy, failure retention, and the four-step launch
recipe (build def → verify+save → launch → prove). The repository has moved past the incident
`pi-agile-2nqh` state this document still describes (measured 2026-12-11, branch
`tf-focus/pi-agile-hspo`):

1. The builders `buildAgileFocusWorktreeDef`/`buildWorktreeFocusDef` emit portable defs — phase cwds
   are `{args.repoCwd}`/`{args.worktreeCwd}` with those args declared `type: "path"` (commit
   `757d622`). The vendored fork carries the fixes: `taskflow-tc8` (absolute-path cwd interpolation
   via a path arg type, closed 2026-12-11) and `taskflow-3ad` (argument-cwd retry rule scoped to
   relative-path only, closed 2026-12-11), repacked as `6a631e9` (tc8, fork dist `2bb8ed9`) and `757d622` (3ad, fork dist `857c11a`).
2. `taskflow-r0p` (verify/save must not block on the flow-use advisory when the referenced flow
   exists in the store) is CLOSED 2026-12-10 (fixed) — the documented verify+save pair works.
3. The per-launch regen `scripts/regen-worktree-flow.mjs` (k2eg.17) was deleted in commit `3d19ae4`,
   which also rewrote `docs/CAMPAIGN.md` item 6 to the portable-def statement and repointed the
   docs-test pin to it.

The reference document still carries the two stale blocks: the "Literal-cwd contract" paragraph
(launch-recipe step 1) and the `blocked-on-taskflow-r0p` marker plus the interim re-save procedure
(step 2, substeps a/b/c). Measured baselines at planning time: `node --test
tests/agile-focus-worktree-contract.test.mjs` 13/13 pass; `node --test
tests/agile-focus-worktree-docs.test.mjs` 6/6 pass. `openspec/specs/` holds `agile-run-orchestration`,
`isolated-focus-runs`, `taskflow-pilot-evidence` and `taskflow-pilot-incident-records`; there is no
`worktree-launch-recipe` baseline. See proposal.md for motivation.

## Goals / Non-Goals

**Goals:**

- The launch recipe is executable start-to-finish on a fresh worktree with the working contracts:
  portable-def cwd contract, working verify+save step, working mergeModel registry check.
- The stale literal-cwd-only rule, the `blocked-on-taskflow-r0p` marker and the interim re-save
  procedure are removed; the retired per-launch regen is noted.
- Every string pinned by the docs test (six tests) survives the rewrite.

**Non-Goals:**

- No edits to `docs/plans/taskflow-pilot/agile-focus-worktree.ts`,
  `docs/plans/taskflow-pilot/agile-focus.json`, any test, `skills/agile-solve/SKILL.md`,
  `docs/CAMPAIGN.md`, or the taskflow fork.
- No new flow, no commit, no push, no br close inside this change.
- No product code: the planner authors only OpenSpec artifacts; the implementation round edits
  exactly one file.

## Decisions

- **D1 — Single-file scope.** The br issue `pi-agile-hspo` Files pin states "Files:
  docs/plans/taskflow-pilot/agile-focus-worktree.md only". Every other file in the change set is an
  OpenSpec artifact of this change (`openspec/changes/agile-focus-worktree-docs/*`). The two test
  files are run, never edited: the contract test reads the builder `.ts` and the archived change
  `2026-12-11-agile-focus-worktree/design.md` (not the target doc), and the docs test pins the target
  doc's content, which the rewrite preserves.
- **D2 — Capability boundary.** New capability `worktree-launch-recipe`: it has no baseline under
  `openspec/specs/`, so the delta stays ADDED. `isolated-focus-runs` (main spec, 23 requirements)
  covers runtime behavior; this change states the operator recipe contract only. No near-duplicate
  name and no MODIFIED delta against an unrelated baseline.
- **D3 — Working verify+save step replaces the blocked marker.** Step 2 keeps its position, but the
  `blocked-on-taskflow-r0p` marker, the `.bak`/atomic-rename interim procedure and the
  "once `taskflow-r0p` lands" forward reference are removed; the step states that the documented
  verify+save pair works (`taskflow-r0p` closed 2026-12-10) and adds the retired-regen note
  (`scripts/regen-worktree-flow.mjs`, k2eg.17 — retired because the def is portable). Alternative
  considered — keeping the interim procedure as a fallback — rejected by the task text: no interim
  re-save procedure.
- **D4 — Portable-def contract wording.** The Literal-cwd paragraph is replaced wholesale by the
  portable-def paragraph: `{args.repoCwd}`/`{args.worktreeCwd}` cwds valid with `type: "path"` args
  (host-absolute, resolved at launch, fork `taskflow-tc8`); retry coexists with a path-type cwd
  (`taskflow-3ad` scopes the retry rule to relative-path only); one saved copy runs for any
  issue/repo (launch values passed as args, not baked); only `mergeModel` and `push` stay baked.
  The `pi-agile-2nqh` incident citation and the `cwd argument must be declared with type
  relative-path` error string are dropped with the paragraph — the document states the current
  contract only.
- **D5 — mergeModel registry check preserved verbatim.** The prerequisites line already carries the
  working check (`models.json` provider block + `settings.json` model-filter allowlist, worked
  example `vllm-router/qwen4-35b-a3b`, and the `subagent({ action: "models" })` truncation-at-433+
  caveat). It is kept untouched; the tokens `433`, `models.json`, `model-filter`,
  `vllm-router/qwen4-35b-a3b` are acceptance-pinned.
- **D6 — Preservation list (machine-checked).** The rewrite must keep: the exact chain string
  `worktree-prepare → focus → merge-agent → focus-merge → post-merge-gate → br-owner → br-export →
  report → cleanup`; exactly one ```text block whose body matches `[A-Za-z0-9_,\s]+` and equals the
  builder's 11 arg keys (no second plain-text code block may be added); `TF_MVP_PUSH=0`,
  `TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1`, `60000`; and no `D:/tmp`, no
  `полный 9-фазный def пока не трогать`. `docs/CAMPAIGN.md` item 6 (portable def / no per-launch
  regen) is not edited — its pin is satisfied by the existing text.
- **D7 — Verification-only planning round.** The planner writes no product code. The implementation
  round is a single-file doc edit gated by the two tests (13/13, 6/6) and strict OpenSpec
  validation.

## Risks / Trade-offs

- [Doc drifts from the builder during the rewrite] → `tests/agile-focus-worktree-docs.test.mjs`
  pins phase order, arg list, push bake, retention and the portable-def pin; run it in the same
  round as the edit.
- [Stale wording survives (literal-cwd-only claim, blocked marker, interim procedure)] → the
  acceptance checks in tasks.md name the tokens that must be absent (`blocked-on-taskflow-r0p`,
  `cwd argument must be declared with type relative-path`, the "only valid form" literal-cwd claim)
  alongside the tokens that must be present (`taskflow-tc8`, `taskflow-3ad`, `taskflow-r0p`,
  `scripts/regen-worktree-flow.mjs`, `k2eg.17`).
- [A second ```text block or a `D:/tmp` string slips in] → D6's list is a task-level acceptance
  check with grep commands, not prose.
- [Scope creep beyond the one file] → the scope check in tasks (2.3) fails the round if
  `git status --porcelain` shows any non-artifact file changed.

## Owner decisions (verbatim)

Owner decisions carried into this design, verbatim: "change `agile-focus` itself; no separate flow;
no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative;
preserve the six phases; no commit, push or close; task-specific path and preservation decisions
come only from the caller-supplied task text." The base `agile-focus` flow (six phases) is composed
by reference and stays unchanged; the base six phases are preserved because no flow file is edited.