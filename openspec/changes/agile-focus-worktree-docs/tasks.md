# Tasks

Verification-only round: the planner writes no product code. The implementation round edits exactly
one file — `docs/plans/taskflow-pilot/agile-focus-worktree.md` (br issue `pi-agile-hspo`: "Files:
docs/plans/taskflow-pilot/agile-focus-worktree.md only"). Owner decisions fixed: change `agile-focus`
itself; no separate flow; no human approval phase; planner/reviewer agreement on the OpenSpec change
is authoritative; preserve the six phases; no commit, push or close.

## 1. Launch-recipe rewrite (docs/plans/taskflow-pilot/agile-focus-worktree.md)

- [ ] 1.1 Document the literal-cwd contract in the launch recipe and/or prerequisites: phase `cwd`
  is valid only as a literal absolute path; the taskflow validator rejects `{args.repoCwd}`/
  `{args.worktreeCwd}` interpolation with `cwd argument must be declared with type relative-path`;
  the builder's literal absolute cwds are the only valid form. Verify: the file contains the exact
  string `cwd argument must be declared with type relative-path` and states the literal-absolute-only
  rule (grep check in 2.x).
- [ ] 1.2 Mark the documented verify+save step `blocked-on-taskflow-r0p` and document the working
  interim re-save procedure in its place: rebuild the def from the input JSON with the pinned builder
  export; write the user-scope flow store via temp file + atomic rename with a `.bak` backup of the
  previous store file; verify via `taskflow({ action: "list" })` plus a launch smoke; note that
  `verify`+`save` is the preferred path once `taskflow-r0p` lands. Verify: the file contains
  `blocked-on-taskflow-r0p`, `.bak`, atomic-rename wording, and the list+smoke verification step.
- [ ] 1.3 Replace the Prerequisites mergeModel check: document that `subagent({ action: "models" })`
  truncates at 433+ entries and misses custom providers, and that the working check is the
  `models.json` provider block plus the `settings.json` model-filter allowlist, with
  `vllm-router/qwen4-35b-a3b` as the worked example. Verify: the file contains `433`, `models.json`,
  `model-filter` and `vllm-router/qwen4-35b-a3b`.
- [ ] 1.4 Preserve the docs-test pins while editing: keep the nine-phase chain string, exactly one
  ```text arg-list block equal to the builder's 11 arg keys, `TF_MVP_PUSH=0`, `TF_MVP_PUSH=1`,
  `TF_MVP_KEEP_WORKTREE=1`, `60000`; add no `D:/tmp` path and no stale scope statement. Verify:
  `node --test tests/agile-focus-worktree-docs.test.mjs` passes 5/5.

## 2. Gates and scope check

- [ ] 2.1 Run the named full gate `node --test tests/agile-focus-worktree-contract.test.mjs`
  (timeout 300 s, output to a log file, check exit code): expect 13/13 pass, matching the measured
  baseline.
- [ ] 2.2 Run `openspec validate --all --strict --no-interactive --json` from the repo root: expect a
  valid result for every change, including `agile-focus-worktree-docs`.
- [ ] 2.3 Scope check: `git status --porcelain` shows only `docs/plans/taskflow-pilot/agile-focus-worktree.md`
  outside `openspec/changes/agile-focus-worktree-docs/`; no test, builder, flow JSON or fork file is
  modified. Verify by reading the porcelain output against the file set in proposal.md.

## Workflow follow-up

- Review: a fresh reviewer agent runs both tests and the scope check independently; planner and
  reviewer agreement on this OpenSpec change is the authorization (owner decision, verbatim above).
- Commit, push and `br close pi-agile-hspo` are handled by the parent session (owner decision: no
  commit, push or close inside this change).