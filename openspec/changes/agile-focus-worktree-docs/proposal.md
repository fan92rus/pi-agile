# Proposal: agile-focus-worktree-docs

## Why

Incident `pi-agile-2nqh` (2026-12-10, tracked as br issue `pi-agile-hspo`) proved the published
launch recipe in `docs/plans/taskflow-pilot/agile-focus-worktree.md` is not executable as written:
the taskflow validator rejects `{args.repoCwd}`/`{args.worktreeCwd}` phase-cwd interpolation with
9× `cwd argument must be declared with type relative-path`, the documented verify+save step is
currently impossible (flow-use advisory, `taskflow-r0p` in the taskflow fork), and the documented
mergeModel registry check (`subagent({ action: "models" })`) truncates at 433+ entries and does not
surface custom providers. The reference document must state the working contracts and the working
interim procedure so the recipe is executable start-to-finish on a fresh worktree.

## What Changes

- Document the literal-cwd contract in the launch recipe: a phase `cwd` is valid only as a literal
  absolute path; the validator rejects `{args.repoCwd}`/`{args.worktreeCwd}` interpolation with
  `cwd argument must be declared with type relative-path`, and the builder's literal absolute cwds
  are the only valid form.
- Mark the documented verify+save step `blocked-on-taskflow-r0p` and document the working interim
  re-save procedure: rebuild the def from the input JSON with the pinned builder export, write the
  user-scope flow store via a temp file plus atomic rename with a `.bak` backup of the previous
  store file, and verify via `taskflow({ action: "list" })` plus a launch smoke.
- Document the working mergeModel registry check: `subagent({ action: "models" })` truncates at 433+
  entries and misses custom providers; the working check is the `models.json` provider block plus
  the `settings.json` model-filter allowlist (worked example: `vllm-router/qwen4-35b-a3b`).
- Preserve every string pinned by `tests/agile-focus-worktree-docs.test.mjs` (nine-phase order
  chain, the single plain arg-list block equal to the builder's arg keys, `TF_MVP_PUSH=0`/`TF_MVP_PUSH=1`,
  `TF_MVP_KEEP_WORKTREE=1`, the `60000` hook cap) and add no `D:/tmp` path or stale scope statement.
- No product code: the only changed file is the reference document; the builder `.ts`,
  `agile-focus.json` and every test stay unchanged.

## Capabilities

### New Capabilities

- `worktree-launch-recipe`: the operator-facing launch and save contract for the saved
  `agile-focus-worktree` flow — literal-cwd phase contract, the interim store re-save procedure while
  the verify+save path is blocked on `taskflow-r0p`, and the mergeModel registry check that actually
  surfaces custom providers.

### Modified Capabilities

- None. `openspec/specs/` is empty (`openspec list --specs` reports no specs); the `isolated-focus-runs`
  and `agile-run-orchestration` capabilities exist only as deltas of the in-progress change
  `agile-focus-worktree` and cover runtime behavior, not the operator recipe. This change adds a
  separate operator-contract capability instead of a near-duplicate or a MODIFIED delta against a
  baseline that does not exist.

## Impact

- Affected file: `docs/plans/taskflow-pilot/agile-focus-worktree.md` only (br issue `pi-agile-hspo`
  clause: "Files: docs/plans/taskflow-pilot/agile-focus-worktree.md only").
- Gates: `node --test tests/agile-focus-worktree-contract.test.mjs` (the named full gate; baseline
  13/13 pass) and `node --test tests/agile-focus-worktree-docs.test.mjs` (pins the document content;
  baseline 5/5 pass), plus `openspec validate --all --strict --no-interactive --json`.
- No product code, no test edits, no builder edits, no fork-repo edits.

## Owner decisions (verbatim)

Owner decisions carried into this change, verbatim: "change `agile-focus` itself; no separate flow;
no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative;
preserve the six phases; no commit, push or close; task-specific path and preservation decisions
come only from the caller-supplied task text." The planning seed supplied for this round is empty,
so the caller-supplied task text (the br issue facts above) is the only requirements source.

The planner writes no product code; this round authors only the OpenSpec artifacts. Implementation
edits exactly one file — `docs/plans/taskflow-pilot/agile-focus-worktree.md` — and is verified by the
two named tests above.