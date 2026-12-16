# Proposal

## Why

Audit r10 findings B-F1..F4: the flow contract still names tools that never resolve in child
sessions — residues of the reverted ctx-only surface (`d939338`, refuted by run mxozywoi and
reverted in `e273baa`: "in child sessions the phase tools whitelist names ctx_shell/ctx_grep/
ffgrep/codemode never resolve (only the fork registers ctx_read/ctx_write/ctx_report/ctx_spawn)").
The fork's child registry is exactly native tools + `ctx_read/ctx_write/ctx_report/ctx_spawn`
(`taskflow-core` runner `CTX_TOOL_NAMES`). Four contradictions remain: (F1) the merge-agent phase
in `docs/plans/taskflow-pilot/agile-focus-worktree.ts` lists `ctx_grep/ctx_find/ctx_ls/ctx_shell/
ffgrep/fffind` and its prompt instructs them; (F2) the user-scope agent definitions
`~/.pi/agent/agents/worker.md` and `reviewer.md` assert the ctx/ff family "IS available" and
instruct escalation paths taskflow children lack; (F3) `codemode` is whitelisted in work-author
tools while every enforcement sentence says it is NOT registered and `tests/agile-focus-openspec.
test.mjs:194` pins its presence — plus a residue sentence "Use ctx_edit for existing files" names
another unregistered tool; (F4) the saved user-scope copy `~/.pi/agent/taskflows/
agile-focus-worktree.json` is nine phases (missing `worktree-gate`) with a stale merge-agent tool
list, behind the ten-phase builder. Children following these instructions call tools that do not
exist; the acceptance bar is "no instruction in any prompt names a tool the child registry lacks".

## What Changes

- **F1 — merge-agent tool surface** (`docs/plans/taskflow-pilot/agile-focus-worktree.ts`): trim the
  merge-agent `tools` array (line 133) to resolvable names — drop `ctx_grep/ctx_find/ctx_ls/
  ctx_shell/ffgrep/fffind`, keep `bash/read/write/edit/intercom/ctx_read` — and rewrite the
  "Tool choice at every stage" sentence in the merge-agent task (line 148) to the proven registry
  wording (read via `ctx_read`; search/run via bash; edit via `edit`), replacing the
  "Native grep/find/ls/cat chains are the last resort" clause. Update the two test pins that
  assert the old list: `tests/agile-focus-worktree-contract.test.mjs:140` and
  `tests/agile-focus-worktree-merge.test.mjs:56`.
- **F2 — agent definitions** (`~/.pi/agent/agents/worker.md`, `reviewer.md`; user-scope
  configuration, verified by grep — no repo gate): remove the ctx/ff-family and `codemode` names
  from the `tools:` lines, replace the "they ARE available … every content/path search goes
  through ctx_grep/ffgrep/ctx_find" enforcement sentence with the proven registry wording
  (blackboard tools `ctx_read/ctx_write/ctx_report/ctx_spawn` are the only ctx family present;
  the rest is not registered — never call; searches via bash), and state the no-escalation-channel
  fact (record blockers via the blackboard/report, not `contact_supervisor`, which taskflow
  children without a supervisor bridge lack).
- **F3 — codemode single truth** (runtime says it never resolves → remove, do not prove
  registration): drop `codemode` from the work-author `tools` array in
  `docs/plans/taskflow-pilot/agile-focus.json`; invert the pin at
  `tests/agile-focus-openspec.test.mjs:194` from presence to absence (`!includes("codemode")`);
  fix the residue "Use ctx_edit for existing files" → "Use edit for existing files" in the same
  task string.
- **F4 — user-scope resync + drift pin**: regenerate `~/.pi/agent/taskflows/agile-focus-worktree.json`
  from the builder (ten phases incl. `worktree-gate`, trimmed merge-agent tools) via the documented
  launch-recipe build step + save pair (or the established verify fallback); resync the saved
  `agile-focus.json` copy in the same pass (F3 edits its source, and the existing pin
  `tests/agile-focus-openspec.test.mjs:326` requires saved == source); add a drift-pin test that
  fails when the saved worktree copy diverges from the builder (phase set/order, agent tools,
  prompt tool wording).
- **Acceptance-driven wording fix** (`skills/agile-solve/SKILL.md:121`): the sentence "В search-
  фазах флоу явно разрешены `ctx_grep`, `ctx_search`, `ffgrep`, `fffind`" asserts availability of
  unregistered tools inside the flow — rewrite to the proven registry wording. Kept in scope
  because the acceptance bar covers any instruction naming a tool the child registry lacks; the
  surrounding skill-shape pins (`tests/agile-focus-openspec.test.mjs` slice checks) must stay green.

## Capabilities

### New Capabilities
- `child-tool-contract`: every tool surface named in a flow def, phase prompt, agent definition or
  skill resolves in the child-session registry (native `read/write/edit/bash`, `taskflow` where
  listed, the injected pi-intercom tool `intercom`, blackboard `ctx_read/ctx_write/ctx_report/ctx_spawn`,
  `contact_supervisor` only with an opted-in supervisor bridge); audit-proven unresolvable names
  (`ctx_grep/ctx_find/ctx_ls/ctx_shell/ctx_edit/ffgrep/fffind/codemode/ctx_search`) appear only
  inside explicit prohibition wording; derived user-scope flow copies stay content-equal to their
  repo source, pinned by tests.

### Modified Capabilities

(none — `agile-focus-spec-cycle` "Owner boundaries and portable saved flow" already pins the
`agile-focus` saved copy (source of the existing pin at `tests/agile-focus-openspec.test.mjs:326`);
this change keeps that requirement true rather than altering it. The worktree copy's drift pin is
new behavior owned by `child-tool-contract`.)

## Impact

- **Repo files edited:** `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (merge-agent tools +
  task sentence), `docs/plans/taskflow-pilot/agile-focus.json` (work-author tools, `Use ctx_edit`
  sentence), `skills/agile-solve/SKILL.md` (one sentence), `tests/agile-focus-openspec.test.mjs`
  (codemode pin inversion), `tests/agile-focus-worktree-contract.test.mjs`,
  `tests/agile-focus-worktree-merge.test.mjs` (tools-list pins), new drift-pin test under
  `tests/` (auto-included by the `test:unit` glob; no `package.json` change).
- **User-scope state resynced (regenerated, not hand-patched):**
  `~/.pi/agent/taskflows/agile-focus-worktree.json` (+ its `.meta.json`),
  `~/.pi/agent/taskflows/agile-focus.json`; `~/.pi/agent/agents/worker.md`, `reviewer.md`
  (configuration wording).
- **Read-only evidence (never edited):** the taskflow fork
  (`D:/Documents/Repositories/taskflow`, `CTX_TOOL_NAMES` in `pi-taskflow/src/runner.ts:56`),
  `vendor/` tarballs, `docs/plans/taskflow-pilot/mvp/scripts/`, `docs/evidence/`.
- **Not touched:** flow phase structure (seven phases in `agile-focus.json`, ten in the builder —
  no adds/removes/renames), merge-agent verdict/expect contract, `.beads`, release pipeline,
  `workflows/agile-loop.js` (different subsystem; its codemode mention is out of scope).