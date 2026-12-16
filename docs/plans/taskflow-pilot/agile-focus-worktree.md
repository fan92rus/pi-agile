# agile-focus-worktree — isolated worktree focus runs

Reference for the saved `agile-focus-worktree` flow, built by `buildAgileFocusWorktreeDef` in
`docs/plans/taskflow-pilot/agile-focus-worktree.ts` (pinned by
`tests/agile-focus-worktree-contract.test.mjs` and `tests/agile-focus-worktree-docs.test.mjs`).
One br issue runs the unchanged, text-only `agile-focus` cycle in a dedicated git worktree; an
agent decides every merge conflict inside the worktree, and deterministic locked phases apply
the result to master. The base `agile-focus` flow and its six phases are composed by reference
(`flow { use: "agile-focus" }`) and stay unchanged: a direct saved `agile-focus` launch still runs
with no worktree, no commit, no push and no issue close, including its inherited log example.

## Argument contract (12 arguments)

| Arg | Meaning |
|---|---|
| `issue` | br issue id for the outer merge/br/report bookkeeping only; NOT passed to the nested focus flow |
| `repoCwd` | absolute repository root where master and the merge lock live |
| `worktreeCwd` | absolute worktree path used as cwd by `focus`, `merge-agent` and `focus-merge`; bound to the base flow's `issueCwd` |
| `blockerDir` | absolute blocker mirror path under the worktree, excluded via the common git dir |
| `gateCommand` | launch-bound full gate command: the nested focus flow runs it once in-round (work-review owns the single full run); the leaf pipeline carries no pre-merge or post-merge gate phase (owner decision 2026-12-16) |
| `openspecSlug` | OpenSpec change slug bound verbatim to the nested base flow; empty lets the base planner derive it from `taskText` |
| `taskText` | required caller-supplied requirement text; the nested base flow's only requirements source |
| `flowSource` | absolute path to the source `agile-focus.json` used by the nested base flow's save step |
| `scriptCwd` | absolute flow-owning repo root (the pi-agile install path); bound to the nested flow's `scriptCwd` — its script phases (`persist-verdict`, `final`) resolve `phase-runner.mjs` through it, never through the target worktree |
| `planSeed` | optional authoritative planning seed from prior review and owner decisions |
| `mergeModel` | explicit model id, checked against the live registry before worktree creation |
| `push` | boolean; default `false`, maps to `TF_MVP_PUSH=0`; `true` maps to `TF_MVP_PUSH=1` |

The nested `flow { use: "agile-focus" }` stage binds exactly the eight args declared by the base
flow: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`,
`flowSource`, `planSeed` and `scriptCwd` (the flow-owning repo root).

Full arg list (pinned against the builder by `tests/agile-focus-worktree-docs.test.mjs`):

```text
issue, repoCwd, worktreeCwd, blockerDir, gateCommand, openspecSlug, taskText,
flowSource, scriptCwd, planSeed, mergeModel, push, allowNoWork, epicBranch, epicWorktree, epicLock
```

## Phase order and cwd split (eight phases)

Locked order (pinned against the builder by `tests/agile-focus-worktree-docs.test.mjs`):
`worktree-prepare → focus → merge-agent → focus-merge → br-owner → br-export → report → cleanup`

| Phase | Type | cwd |
|---|---|---|
| `worktree-prepare` | script (`workspace-prepare`) | `repoCwd` |
| `focus` | `flow { use: "agile-focus" }` | `worktreeCwd` |
| `merge-agent` | agent (`mergeModel`) | `worktreeCwd` |
| `focus-merge` | script (locked, merge lock) | `worktreeCwd` |
| `br-owner` | script (locked, issue close) | `repoCwd` |
| `br-export` | script (locked, publication gate) | `repoCwd` |
| `report` | script (leaf result) | `repoCwd` |
| `cleanup` | script (artifact export + release) | `repoCwd` |

The phases do not share one cwd: `focus`, `merge-agent` and `focus-merge` read and write the leaf
worktree, while the br/report phases operate on the base repo at master.

Owner decision 2026-12-16: the `worktree-gate` and `post-merge-gate` phases are removed from the
leaf pipeline. The single full gate run lives in-round inside the nested focus flow (work-review
owns it, verdict persisted to `<worktree>/.taskflow-mvp/gate-verdict.json`); after the merge the
merged tree is assumed good, and a broken merge surfaces at the next leaf's in-round gate. The
phase-runner `worktree-gate` and `post-merge-gate` modes, their artifacts and the epic-land
evidence export survive for manual runs and historical artifacts; cleanup skips missing evidence
artifacts without failing.

## Publication: `TF_MVP_PUSH` is a named opt-in gate

`br-export.mjs` reads `TF_MVP_PUSH`: absent keeps the legacy remote-probe behavior (push only when
a remote exists), `0` suppresses push, `1` pushes after the br boundary gate; any other value fails
the phase with an error naming `TF_MVP_PUSH`. The value is **baked at build time** from the `push` arg — it is not a launch-time arg: default
`false` → `TF_MVP_PUSH=0`; only `push: true` → `TF_MVP_PUSH=1`. A saved def therefore carries the
build-time `push` choice: reusing a def built with `push: true` pushes regardless of the launch
`args.push`, and a no-push run must use a def built with `push: false`. Publication is an explicit
opt-in made at def-build time, not at launch.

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
eight-phase def's success cleanup still releases, because its merge phases commit the leaf work to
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
cwd; the launcher selects the fast, deterministic gate subset for the target repository's ecosystem (its own test runner — `npm run test:unit` is this repo's example); the pipeline is toolchain-agnostic: `TF_MVP_GATE_COMMAND` is the only gate-command source and the pipeline scripts hardcode no package manager or test runner.

1. Build the def — run from the pi-agile repository root, because the import specifier is
   repo-relative (an absolute-path ESM specifier fails with `ERR_UNSUPPORTED_ESM_URL_SCHEME`):

   ```bash
   node --input-type=module -e "import { readFileSync, writeFileSync } from 'node:fs'; import { buildAgileFocusWorktreeDef } from './docs/plans/taskflow-pilot/agile-focus-worktree.ts'; const input = JSON.parse(readFileSync(process.argv[1], 'utf8')); writeFileSync(process.argv[2], JSON.stringify(buildAgileFocusWorktreeDef(input), null, 2));" <input.json> <def.json>
   ```

   The input carries the eleven fields above (`push: false` unless publication is opted in).

   Portable-def contract: a phase `cwd` may be `{args.repoCwd}`/`{args.worktreeCwd}` when the
   referenced args are declared `type: "path"` — host-absolute values, resolved at launch (fork fix
   `taskflow-tc8`, closed 2026-12-11). Retry coexists with a path-type cwd: `taskflow-3ad` (closed
   2026-12-11) scopes the argument-cwd retry rule to relative-path only, so the merge-agent's
   `onBlock: "retry"` coexists with a path-type cwd. One saved def copy runs for any issue and
   repository — launch values are passed as args, not baked; only `mergeModel` and `push` stay
   baked at build time. The def is reusable across target repos without per-launch regeneration,
but `phaseRunner` is an absolute path into the checkout that built it
(`docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs`); moving or removing that checkout
breaks the saved def.
2. Save as a user-scope flow — the documented pair `taskflow({ action: "verify", defineFile:
   <def.json> })` + `taskflow({ action: "save", name: "agile-focus-worktree", defineFile:
   <def.json>, scope: "user" })` works: `taskflow-r0p` (verify/save must not block on the flow-use
   advisory when the referenced flow exists in the store) closed 2026-12-10 as fixed. No
   per-launch regeneration step is needed: the retired `scripts/regen-worktree-flow.mjs`
   (k2eg.17) was deleted in commit `3d19ae4` because the saved def is portable.
3. Launch from the live session — the run attaches to the live session, and a terminal failure
   names the failed phase. The `push` field is baked at build time (step 1's input), not a launch
   arg: the saved def carries the build-time `push` choice, so `args.push` at launch does not
   override it — a no-push run needs a def built with `push: false`:

   ```text
   agile_taskflow({ flow: "agile-focus-worktree", ownership: "detached", args: <the same eleven fields> })
   ```
4. Prove the run: edits present in the worktree before merge
   (`git -C <worktreeCwd> status --porcelain` / `diff`), a two-parent merge commit on master
   (`git -C <repoCwd> cat-file -p HEAD` shows two parents), the exported run-scoped result
   `repo/.pi/taskflows/results/<taskId>.<runId>.json` with `status`/`merged`/`brClosed`/`commit`,
   and a run report naming the exact gate commands.