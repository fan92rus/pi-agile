# agile-focus-worktree — isolated worktree focus runs

Reference for the saved `agile-focus-worktree` flow, built by `buildAgileFocusWorktreeDef` in
`docs/plans/taskflow-pilot/agile-focus-worktree.ts` (pinned by
`tests/agile-focus-worktree-contract.test.mjs` and `tests/agile-focus-worktree-docs.test.mjs`).
One br issue runs the unchanged, text-only `agile-focus` cycle in a dedicated git worktree; an
agent decides every merge conflict inside the worktree, and deterministic locked phases apply
the result to master. The base `agile-focus` flow and its six phases are composed by reference
(`flow { use: "agile-focus" }`) and stay unchanged: a direct saved `agile-focus` launch still runs
with no worktree, no commit, no push and no issue close, including its inherited log example.

## Argument contract (11 arguments)

| Arg | Meaning |
|---|---|
| `issue` | br issue id for the outer merge/br/report bookkeeping only; NOT passed to the nested focus flow |
| `repoCwd` | absolute repository root where master and the merge lock live |
| `worktreeCwd` | absolute worktree path used as cwd only by `focus`, `merge-agent` and `focus-merge`; bound to the base flow's `issueCwd` |
| `blockerDir` | absolute blocker mirror path under the worktree, excluded via the common git dir |
| `gateCommand` | launch-bound full gate command: in `focus` it runs with `worktreeCwd`; in `post-merge-gate` the same command runs with `repoCwd` on the verified merged master commit |
| `openspecSlug` | OpenSpec change slug bound verbatim to the nested base flow; empty lets the base planner derive it from `taskText` |
| `taskText` | required caller-supplied requirement text; the nested base flow's only requirements source |
| `flowSource` | absolute path to the source `agile-focus.json` used by the nested base flow's save step |
| `planSeed` | optional authoritative planning seed from prior review and owner decisions |
| `mergeModel` | explicit model id, checked against the live registry before worktree creation |
| `push` | boolean; default `false`, maps to `TF_MVP_PUSH=0`; `true` maps to `TF_MVP_PUSH=1` |

The nested `flow { use: "agile-focus" }` stage binds exactly the seven args declared by the base
flow: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`,
`flowSource` and `planSeed`.

Full arg list (pinned against the builder by `tests/agile-focus-worktree-docs.test.mjs`):

```text
issue, repoCwd, worktreeCwd, blockerDir, gateCommand, openspecSlug, taskText,
flowSource, planSeed, mergeModel, push
```

## Phase order and cwd split (nine phases)

Locked order (pinned against the builder by `tests/agile-focus-worktree-docs.test.mjs`):
`worktree-prepare → focus → merge-agent → focus-merge → post-merge-gate → br-owner → br-export → report → cleanup`

| Phase | Type | cwd |
|---|---|---|
| `worktree-prepare` | script (`workspace-prepare`) | `repoCwd` |
| `focus` | `flow { use: "agile-focus" }` | `worktreeCwd` |
| `merge-agent` | agent (`mergeModel`) | `worktreeCwd` |
| `focus-merge` | script (locked, merge lock) | `worktreeCwd` |
| `post-merge-gate` | script (locked, SHA-bound gate) | `repoCwd` |
| `br-owner` | script (locked, issue close) | `repoCwd` |
| `br-export` | script (locked, publication gate) | `repoCwd` |
| `report` | script (leaf result) | `repoCwd` |
| `cleanup` | script (artifact export + release) | `repoCwd` |

The phases do not share one cwd: the pre-merge phases read the worktree, the post-merge gate and
its `gateCommand` read the base repo at the verified master SHA, and the br/report phases operate
on master.

## Publication: `TF_MVP_PUSH` is a named opt-in gate

`br-export.mjs` reads `TF_MVP_PUSH`: absent keeps the legacy remote-probe behavior (push only when
a remote exists), `0` suppresses push, `1` pushes after the br boundary gate; any other value fails
the phase with an error naming `TF_MVP_PUSH`. The def bakes the value at build time from the `push`
arg: default `false` → `TF_MVP_PUSH=0`; only `push: true` → `TF_MVP_PUSH=1`. Campaigns and direct
runs without `push` therefore leave the remote unchanged; publication is an explicit opt-in.

## Base-moved policy

`focus-merge` verifies that master still equals the base SHA recorded at prepare time
(`.taskflow-mvp/base-sha.txt`). If master moved after the merge agent's decision, the run fails
with `base-moved`: master is untouched and the worktree with its decision artifact is retained for
inspection. A rebase or fast-forward commit instead of a real two-parent merge commit is rejected
by `br-owner`'s shape check before any issue close.

## Failure retention

Any terminal failure runs the `hooks.onFail` cleanup hook: `node <phase-runner> cleanup` with
`TF_MVP_KEEP_WORKTREE=1` under the `timeoutMs: 60000` cap. Keep mode removes only this run's
prepare-added exclusion entries, writes the durable pointer
`<repo>/.pi/taskflows/results/<taskId>.retained-worktree.json` and skips workspace release, so the
worktree, the blocker artifacts and the gate logs stay available for inspection. No run id is
bound in the hook: detached runs take `TF_MVP_RUN_ID` from the phase-runner derivation of
`TASKFLOW_DETACHED_CONTROL_RUN_ID` (an explicit binding always wins); non-detached calls keep the
documented legacy fallback. The focus-only variant (`agile-focus-worktree-focus-only`, three phases
`worktree-prepare → focus → cleanup`) additionally keeps the worktree on success
(`TF_MVP_KEEP_REASON=focus-success-pending-integration`) until the parent integrates it. The
nine-phase def's success cleanup still releases, because its merge phases commit the leaf work to
master before cleanup runs.

## Launch recipe (owner-run, after integration)

Prerequisites: clean base repo; saved and verified `agile-focus` user flow
(`taskflow({ action: "verify", name: "agile-focus" })` reports 0 issues); one disposable br issue
with `Files:`/`Acceptance:`; `mergeModel` resolvable — check the `models.json` provider block plus
the `settings.json` model-filter allowlist (pi's settings docs call that allowlist `enabledModels`),
worked example `vllm-router/qwen4-35b-a3b`; do NOT check with `subagent({ action: "models" })`: it
truncates at 433+ entries and misses custom providers; this flow's code integrated and Pi
restarted (or
`release.ps1 -Sync`) so the extension loads the launch entry; no concurrent campaign in the same
cwd; a fast, deterministic gate command (`npm run test:unit` for this repo).

1. Build the def — run from the pi-agile repository root, because the import specifier is
   repo-relative (an absolute-path ESM specifier fails with `ERR_UNSUPPORTED_ESM_URL_SCHEME`):

   ```bash
   node --input-type=module -e "import { readFileSync, writeFileSync } from 'node:fs'; import { buildAgileFocusWorktreeDef } from './docs/plans/taskflow-pilot/agile-focus-worktree.ts'; const input = JSON.parse(readFileSync(process.argv[1], 'utf8')); writeFileSync(process.argv[2], JSON.stringify(buildAgileFocusWorktreeDef(input), null, 2));" <input.json> <def.json>
   ```

   The input carries the eleven fields above (`push: false` unless publication is opted in).

   Literal-cwd contract: a phase `cwd` is valid only as a literal absolute path. The taskflow
   validator rejects `{args.repoCwd}`/`{args.worktreeCwd}` interpolation with
   `cwd argument must be declared with type relative-path` — incident `pi-agile-2nqh` hit it 9×
   (the full message reads `Phase '<id>': cwd argument '<arg>' must be declared with type
   'relative-path'`, taskflow-core `dist/schema.js:1005`); an argument-driven `cwd` is accepted
   only when the referenced arg is declared `type: "relative-path"`, which the builder's plain
   `repoCwd`/`worktreeCwd` string args are not. The builder's literal absolute cwds are the only
   valid form for this def.
2. Save as a user-scope flow — the documented pair `taskflow({ action: "verify", defineFile:
   <def.json> })` + `taskflow({ action: "save", name: "agile-focus-worktree", defineFile:
   <def.json>, scope: "user" })` is `blocked-on-taskflow-r0p` (the flow-use advisory in the
   taskflow fork; this def composes the base flow via `flow { use: "agile-focus" }`). Working
   interim re-save procedure, no hand-edit of the store:

   a. Rebuild the def from the input JSON with the pinned builder export — reuse step 1's
      `node --input-type=module -e` command.
   b. Write the user-scope flow store (`<agent-dir>/taskflows/agile-focus-worktree.json`, default
      agent dir `~/.pi/agent`) through a temp file plus atomic rename: copy the current store file
      to `agile-focus-worktree.json.bak` in the same directory first (the `.bak` backup keeps the
      previous store recoverable), write the new def JSON to `agile-focus-worktree.json.tmp` in the
      same directory, then rename the temp file over the store file.
   c. Verify via `taskflow({ action: "list" })` — the flow appears under user scope — plus a launch
      smoke (a short run that reaches the first phase).

   Once `taskflow-r0p` lands, `verify`+`save` is the preferred path again.
3. Launch from the live session — the run attaches to the live session, and a terminal failure
   names the failed phase:

   ```text
   agile_taskflow({ flow: "agile-focus-worktree", ownership: "detached", args: <the same eleven fields> })
   ```
4. Prove the run: edits present in the worktree before merge
   (`git -C <worktreeCwd> status --porcelain` / `diff`), a two-parent merge commit on master
   (`git -C <repoCwd> cat-file -p HEAD` shows two parents), the exported run-scoped result
   `repo/.pi/taskflows/results/<taskId>.<runId>.json` with `status`/`merged`/`brClosed`/`commit`,
   and a run report naming the exact gate commands.