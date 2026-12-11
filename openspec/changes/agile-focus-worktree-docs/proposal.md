# Proposal: agile-focus-worktree-docs

## Why

`docs/plans/taskflow-pilot/agile-focus-worktree.md` still documents the pre-portability launch
contract, and both of its load-bearing claims are now false. Its "Literal-cwd contract" paragraph
states that a phase `cwd` is valid only as a literal absolute path and that the validator rejects
`{args.repoCwd}`/`{args.worktreeCwd}` interpolation with `cwd argument must be declared with type
relative-path` (incident `pi-agile-2nqh` hit it 9×). That rule is superseded: fork fix `taskflow-tc8`
(closed 2026-12-11) allows absolute-path cwd interpolation via `type: "path"` args, and
`taskflow-3ad` (closed 2026-12-11) scopes the argument-cwd retry rule to relative-path only, so
`onBlock: "retry"` coexists with a path-type cwd. The builder already emits portable defs (commit
`757d622`) ; the vendored fork carries both fixes — `taskflow-tc8` repacked as `6a631e9` (fork dist `2bb8ed9`), `taskflow-3ad` repacked as `757d622` (fork dist `857c11a`). The save
step is still marked `blocked-on-taskflow-r0p` with an interim store re-save procedure, but
`taskflow-r0p` closed 2026-12-10 (fixed): `taskflow verify` + `taskflow save` now work for a def that
composes the saved base flow via `flow { use: "agile-focus" }`. Per-launch regen
(`scripts/regen-worktree-flow.mjs`, k2eg.17) was retired in commit `3d19ae4` because the def is
portable — one saved copy runs for any issue and repository.

## What Changes

- Replace the Literal-cwd contract with the portable-def contract: a phase `cwd` may be
  `{args.repoCwd}`/`{args.worktreeCwd}` when the referenced args are declared `type: "path"`
  (host-absolute, resolved at launch, fail-closed on non-absolute/UNC/dot-segment values; fork
  `taskflow-tc8`); retry may coexist with a path-type cwd (`taskflow-3ad` scopes the retry rule to
  relative-path only); one saved def copy runs for any issue and repository — launch values are
  passed as args, not baked; the literal-cwd-only rule is removed. Only `mergeModel` and `push`
  remain baked at build time (launch-time decisions, not per-issue paths).
- Replace the `blocked-on-taskflow-r0p` marker and the interim re-save procedure (rebuild + temp
  file/atomic rename store write with a `.bak` backup) with the working verify+save step: the
  documented pair `taskflow({ action: "verify", defineFile: <def.json> })` +
  `taskflow({ action: "save", name: "agile-focus-worktree", defineFile: <def.json>, scope: "user" })`
  works (`taskflow-r0p` closed 2026-12-10). Note that the per-launch regen
  (`scripts/regen-worktree-flow.mjs`, k2eg.17) is retired because the def is portable.
- Preserve the mergeModel registry check as written: `subagent({ action: "models" })` truncates at
  433+ entries and misses custom providers; the working check is the `models.json` provider block
  plus the `settings.json` model-filter allowlist, with `vllm-router/qwen4-35b-a3b` as the worked
  example.
- Preserve every string pinned by `tests/agile-focus-worktree-docs.test.mjs` (six tests): the
  nine-phase order chain, exactly one plain arg-list block equal to the builder's 11 arg keys,
  `TF_MVP_PUSH=0`/`TF_MVP_PUSH=1`, `TF_MVP_KEEP_WORKTREE=1`, the `60000` hook cap, and the
  portable-def pin — `docs/CAMPAIGN.md` item 6 already states the def is portable / no per-launch
  regen and is left untouched. Add no `D:/tmp` path and no stale scope statement.
- No product code: the only changed file is the reference document; the builder `.ts`,
  `agile-focus.json`, every test and the fork files stay unchanged.

## Capabilities

### New Capabilities

- `worktree-launch-recipe`: the operator-facing launch and save contract for the saved
  `agile-focus-worktree` flow — the portable-def cwd contract (path-type args, retry coexistence,
  one saved copy for any issue/repo), the working verify+save step with the retired per-launch
  regen, and the mergeModel registry check that actually surfaces custom providers.

### Modified Capabilities

- None. `worktree-launch-recipe` does not exist under `openspec/specs/` (which holds
  `agile-run-orchestration`, `isolated-focus-runs`, `taskflow-pilot-evidence`,
  `taskflow-pilot-incident-records`), so it is added as a new capability. The archived change `agile-focus-worktree` (archive
  `2026-12-11-agile-focus-worktree`) owns the runtime-behavior capabilities; this change states only
  the operator recipe contract.

## Impact

- Affected file: `docs/plans/taskflow-pilot/agile-focus-worktree.md` only (br issue `pi-agile-hspo`
  Files pin: "Files: docs/plans/taskflow-pilot/agile-focus-worktree.md only").
- Gates: `node --test tests/agile-focus-worktree-contract.test.mjs` — expect 13/13 pass;
  `node --test tests/agile-focus-worktree-docs.test.mjs` — expect 6/6 pass (both measured as today's
  baseline); plus `openspec validate --all --strict --no-interactive --json` valid for every change.
- No product code, no test edits, no builder edits, no flow-JSON edits, no fork-repo edits. No
  commit, push or `br close` inside this change — the parent session handles them.

## Owner decisions (verbatim)

Owner decisions carried into this change, verbatim: "change `agile-focus` itself; no separate flow;
no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative;
preserve the six phases; no commit, push or close; task-specific path and preservation decisions
come only from the caller-supplied task text." The planning seed supplied for this round is empty,
so the caller-supplied task text is the only requirements source.

The planner writes no product code; this round authors only the OpenSpec artifacts. Implementation
edits exactly one file — `docs/plans/taskflow-pilot/agile-focus-worktree.md` — and is verified by the
two named tests above.