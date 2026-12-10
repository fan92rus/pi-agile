# Design

## Context

`docs/plans/taskflow-pilot/agile-focus-worktree.md` (123 lines) is the reference for the saved
`agile-focus-worktree` flow. It carries: the 11-argument contract, the nine-phase order and cwd
split, the `TF_MVP_PUSH` publication gate, the base-moved policy, failure retention, and a
four-step launch recipe (build def → verify+save → launch → prove). Two parts are broken per
incident `pi-agile-2nqh` (br issue `pi-agile-hspo`):

1. The validator rejects interpolated phase cwds (`{args.repoCwd}`/`{args.worktreeCwd}`) with
   9× `cwd argument must be declared with type relative-path`; the builder
   (`docs/plans/taskflow-pilot/agile-focus-worktree.ts`) already emits literal absolute cwds, which
   are the only valid form — the document never says so.
2. Recipe step 2 (`taskflow({ action: "verify" })` + `taskflow({ action: "save" })`) is impossible
   while the flow-use advisory is open (`taskflow-r0p` in the taskflow fork), and the Prerequisites
   mergeModel check cites `subagent({ action: "models" })`, which truncates at 433+ entries and
   misses custom providers such as `vllm-router/*`.

Measured baselines at planning time: `node --test tests/agile-focus-worktree-contract.test.mjs`
13/13 pass; `node --test tests/agile-focus-worktree-docs.test.mjs` 5/5 pass. `openspec/specs/` is
empty; `isolated-focus-runs` and `agile-run-orchestration` exist only as deltas of the in-progress
change `agile-focus-worktree`. See proposal.md for motivation.

## Goals / Non-Goals

**Goals:**

- The launch recipe is executable start-to-finish on a fresh worktree, or the broken step is
  explicitly marked `blocked-on-taskflow-r0p` with the working interim path (br issue acceptance).
- The three incident facts are documented verbatim-faithfully in the reference document.
- Every string pinned by the docs test survives the rewrite.

**Non-Goals:**

- No edits to `docs/plans/taskflow-pilot/agile-focus-worktree.ts`, `docs/plans/taskflow-pilot/agile-focus.json`,
  any test, `skills/agile-solve/SKILL.md`, `docs/CAMPAIGN.md`, or the taskflow fork.
- No new flow, no commit, no push, no br close inside this change.
- No product code: the planner authors only OpenSpec artifacts; the implementation round edits
  exactly one file.

## Decisions

- **D1 — Single-file scope.** The br issue states "Files: docs/plans/taskflow-pilot/agile-focus-worktree.md
  only". Every other file in the change set is an OpenSpec artifact of this change
  (`openspec/changes/agile-focus-worktree-docs/*`). The two test files are run, never edited: the
  contract test reads the builder `.ts` and `openspec/changes/agile-focus-worktree/design.md` (not the
  target doc), and the docs test pins the target doc's content, which the rewrite preserves.
- **D2 — Capability boundary.** New capability `worktree-launch-recipe` rather than extending
  `isolated-focus-runs`: the main spec store is empty, so a MODIFIED delta has no baseline;
  `isolated-focus-runs` (owned by the in-progress `agile-focus-worktree` change) covers runtime
  behavior, while this change states the operator recipe contract. The two capabilities stay
  disjoint; no near-duplicate name is introduced.
- **D3 — Interim procedure shape.** Recipe step 2 keeps its position but is marked
  `blocked-on-taskflow-r0p` and gains the interim substeps: rebuild the def from the input JSON with
  the pinned builder export (step 1's `node --input-type=module -e` command, reused), write the
  user-scope store via temp file + atomic rename with a `.bak` backup of the previous store file,
  then verify with `taskflow({ action: "list" })` and a launch smoke. The document notes that
  `verify`+`save` becomes the preferred path once `taskflow-r0p` lands. Alternative considered —
  deleting step 2 — rejected: the br issue requires the blocked marking, not removal.
- **D4 — Registry-check wording.** The Prerequisites line citing `subagent({ action: "models" })` is
  replaced by the working check (`models.json` provider block + `settings.json` model-filter
  allowlist, example `vllm-router/qwen4-35b-a3b`), keeping the truncation-at-433+ caveat as the stated
  reason. The example id comes from the owner decision trail (vllm-router/qwen4-35b-a3b was the
  designated model in earlier rounds).
- **D5 — Preservation list (machine-checked).** The rewrite must keep: the exact chain string
  `worktree-prepare → focus → merge-agent → focus-merge → post-merge-gate → br-owner → br-export →
  report → cleanup`; exactly one ```text block whose body matches `[A-Za-z0-9_,\s]+` and equals the
  builder's 11 arg keys (so no second plain-text code block may be added); `TF_MVP_PUSH=0`,
  `TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1`, `60000`; and no `D:/tmp`, no
  `полный 9-фазный def пока не трогать`.
- **D6 — Verification-only planning round.** The planner writes no product code. The implementation
  round is a single-file doc edit gated by the two tests and strict OpenSpec validation.

## Risks / Trade-offs

- [Doc drifts from the builder during the rewrite] → `tests/agile-focus-worktree-docs.test.mjs` pins
  phase order, arg list, push bake and retention; run it in the same round as the edit.
- [Interim store write corrupts the user-scope store] → the documented procedure mandates a `.bak`
  backup plus temp+atomic rename, then verifies via `taskflow list` + launch smoke; the doc names the
  backup path so recovery is mechanical.
- [`taskflow-r0p` lands and the interim procedure goes stale] → the doc marks the procedure interim
  and points at `verify`+`save` as the end state; the blocked marker is removable in one edit.
- [A second ```text block or a `D:/tmp` string slips in] → D5's list is a task-level acceptance check
  with grep commands, not prose.
- [Scope creep beyond the one file] → the scope check in tasks (2.3) fails the round if `git status`
  shows any non-artifact file changed.

## Owner decisions (verbatim)

Owner decisions carried into this design, verbatim: "change `agile-focus` itself; no separate flow;
no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative;
preserve the six phases; no commit, push or close; task-specific path and preservation decisions
come only from the caller-supplied task text." The base `agile-focus` flow (six phases) is composed
by reference and stays unchanged; the base six phases are preserved because no flow file is edited.