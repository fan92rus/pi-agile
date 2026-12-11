# Tasks

Verification-only round: the planner writes no product code. The implementation round edits exactly
one file — `docs/plans/taskflow-pilot/agile-focus-worktree.md` (br issue `pi-agile-hspo`: "Files:
docs/plans/taskflow-pilot/agile-focus-worktree.md only"). Owner decisions fixed: change `agile-focus`
itself; no separate flow; no human approval phase; planner/reviewer agreement on the OpenSpec change
is authoritative; preserve the six phases; no commit, push or close.

## 1. Launch-recipe rewrite (docs/plans/taskflow-pilot/agile-focus-worktree.md)

- [ ] 1.1 Replace the "Literal-cwd contract" paragraph (launch-recipe step 1) with the portable-def
  contract: a phase `cwd` may be `{args.repoCwd}`/`{args.worktreeCwd}` when the referenced args are
  declared `type: "path"` (host-absolute, resolved at launch; fork `taskflow-tc8`); retry may coexist
  with a path-type cwd (`taskflow-3ad` scopes the argument-cwd retry rule to relative-path only, so
  the merge-agent's `onBlock: "retry"` coexists with a path-type cwd); one saved def copy runs for
  any issue and repository — launch values are passed as args, not baked; the literal-cwd-only rule
  is removed (only `mergeModel` and `push` stay baked at build time). Verify: the file contains
  `taskflow-tc8`, `taskflow-3ad`, `type: "path"`, `{args.repoCwd}`, `{args.worktreeCwd}` and states
  the one-saved-copy property; it no longer contains `cwd argument must be declared with type
  relative-path` or the "only valid form" literal-cwd claim.
- [ ] 1.2 Replace the `blocked-on-taskflow-r0p` marker and the interim re-save procedure (substeps
  a/b/c with the `.bak` backup and atomic rename, and the "once `taskflow-r0p` lands" note) with the
  working verify+save step: the documented pair `taskflow({ action: "verify", defineFile: <def.json> })`
  + `taskflow({ action: "save", name: "agile-focus-worktree", defineFile: <def.json>, scope: "user" })`
  works, `taskflow-r0p` closed 2026-12-10; add the note that the per-launch regen
  (`scripts/regen-worktree-flow.mjs`, k2eg.17) is retired because the def is portable. Verify: the
  file contains `taskflow-r0p` in a working statement, `scripts/regen-worktree-flow.mjs` and
  `k2eg.17`, and no longer contains `blocked-on-taskflow-r0p`.
- [ ] 1.3 Preserve the mergeModel registry check as written: `subagent({ action: "models" })`
  truncates at 433+ entries and misses custom providers; the working check is the `models.json`
  provider block plus the `settings.json` model-filter allowlist, with `vllm-router/qwen4-35b-a3b`
  as the worked example. Verify: the file contains `433`, `models.json`, `model-filter` and
  `vllm-router/qwen4-35b-a3b`.
- [ ] 1.4 Preserve the docs-test pins while editing: keep the nine-phase chain string, exactly one
  ```text arg-list block equal to the builder's 11 arg keys, `TF_MVP_PUSH=0`, `TF_MVP_PUSH=1`,
  `TF_MVP_KEEP_WORKTREE=1`, `60000`; leave `docs/CAMPAIGN.md` untouched (its item 6 already states the
  def is portable / no per-launch regen); add no `D:/tmp` path and no stale scope statement
  (`полный 9-фазный def пока не трогать`). Verify: `node --test
  tests/agile-focus-worktree-docs.test.mjs` passes 6/6.

## 2. Gates and scope check

- [ ] 2.1 Run the named full gate `node --test tests/agile-focus-worktree-contract.test.mjs && node
  --test tests/agile-focus-worktree-docs.test.mjs` (timeout 300 s, output to a log file, check exit
  code): expect 13/13 and 6/6 pass, matching the measured baselines.
- [ ] 2.2 Run `openspec validate --all --strict --no-interactive --json` from the repo root: expect a
  valid result for every change, including `agile-focus-worktree-docs`.
- [ ] 2.3 Scope check: `git status --porcelain` shows only
  `docs/plans/taskflow-pilot/agile-focus-worktree.md` outside `openspec/changes/agile-focus-worktree-docs/`;
  no test, builder, flow JSON or fork file is modified. Verify by reading the porcelain output
  against the file set in proposal.md.

## Workflow follow-up

- Review: a fresh reviewer agent runs both tests and the scope check independently and tries to
  refute the change (e.g. greps for the tokens that must be absent: `blocked-on-taskflow-r0p`,
  `cwd argument must be declared with type relative-path`, the literal-cwd-only claim). Planner and
  reviewer agreement on this OpenSpec change is the authorization (owner decision, verbatim above).
- Commit, push and `br close pi-agile-hspo` are handled by the parent session (owner decision: no
  commit, push or close inside this change).