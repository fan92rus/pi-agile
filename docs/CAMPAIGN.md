# Campaign runbook

How to run a br campaign with `agile_run` and what must be true before you do. Measurements in this
file come from this repository's own campaigns (2026-12-01/02), not from estimates.

## Before the launch

1. **A br epic with open leaves**, each leaf carrying `Acceptance:`. A leaf
   without a Files line is ineligible — the gate enforces that allowlist, so an under-scoped Files
   line is not a warning, it is a leaf that cannot add the test its acceptance requires.
2. **A gate command that is fast and deterministic.** For this repo: `npm run test:gate` —
   change-based selection over the gate file set; the wrapper falls back to the full gate on
   selector-infrastructure changes. Shadow rounds (`--shadow`) run the full suite and record
   misses; green shadow rounds record nothing — misses are observable only on red rounds.
   `tests/pi-rpc-*` spawn real `pi` processes and live campaigns; they belong to
   `campaign-integration` (once, after the merge), never to every leaf. Three leaves and one merge
   gate died on that before the split.
3. **Campaign-end gate — opt-in through the `agile_run` option `endGate`, off by default.** The
   blocking `campaign-end-gate` phase runs the full gate file set once on the merged tree, after
   every leaf merge. Enable it with `endGate: true` when the project's leaf gate is change-based
   (`npm run test:gate`, selection mode), or when leaves run in parallel (`maxParallel > 1`) or
   their worktrees are prepared before the previous merge lands: in those cases the next leaf's
   in-round gate is no longer a full net and a cross-leaf break can slip to campaign end. Leave it
   off when leaves run sequentially with a full in-round gate — the next leaf's full gate already
   covers cross-leaf breaks, and the end gate would only repeat it. A project without
   `scripts/run-gate.mjs` skips the phase with an explicit line even with the option on (owner
   decision 2026-12-18: not every project has change-based selection implemented). The env
   `TF_MVP_END_GATE=1` is only the channel for manual wrapper runs outside a campaign.
   In epic mode the phase shares one topo layer with `campaign-integration` (both depend only on
   `epic-land`) and the two run concurrently; that is harmless — different test sets, no shared
   lock — but the ordering implies “after the last merge”, not “after integration”.
4. **Models that actually resolve.** Agent models are pinned inside the flow source
   (`docs/plans/taskflow-pilot/agile-focus.json`); `workModels`/`reviewModels` must MATCH those pins —
   `buildCampaignDef`/`runLaunch` refuse inputs that contradict them (full-audit-r8 F1 guard), so pass
   the pinned id (usually `vllm-router/qwen4-35b-a3b`, optional `:xhigh` thinking suffix) or edit the
   flow pins first:

   ```jsonc
   { "workModels": ["vllm-router/qwen4-35b-a3b"], "reviewModels": ["vllm-router/qwen4-35b-a3b"] }
   ``` `openai-codex/gpt-6.2-terra` is
   reserved for explicitly requested individual runs, not a campaign default. Same-model launches
   are valid: reviewer independence comes from its fresh session, not a different model id. Measured
   2026-12-01/02: `zcode/glm-5.3-flash` resolved from the CLI but failed inside spawned children
   with `Model ... not found` (the zcode provider registers through an extension, absent in leaf
   spawns under `--no-extensions`).
5. **A clean base repo.** `br` rewrites `.beads/issues.jsonl` on *every* command, including reads, so
   a stray `br` write mid-campaign fails other leaves' preflight with `Base repo must be clean`.
   Planners therefore return `ready` with empty `createdIds`; follow-ups are filed by the lead after
   the campaign.
6. **The saved `agile-focus` flow must exist in the taskflow store.** The `agile-focus-worktree` leaf
   path references the base six-phase `agile-focus` flow with `use: "agile-focus"`, and the launch
   validates that reference against the taskflow store. On a fresh store without the saved flow, strict
   interpolation rejects the launch (`Strict interpolation: phase 'focus' uses saved flow
   'agile-focus' which cannot be resolved statically`). The flow lands in the user store
   (`~/.pi/agent/taskflows/agile-focus.json`) the first time a focus flow runs; on a fresh install you
   must pre-seed it from the shipped `docs/plans/taskflow-pilot/agile-focus.json` (or run one focus flow
   first). There is no auto-ensure at install/launch — satisfy this precondition before launching a
   campaign (br pi-agile-worktree-impl-k2eg.16, documented-precondition option).
7. **The saved `agile-focus-worktree` def is portable — no per-launch regeneration.** The eight-phase
   def declares `repoCwd`/`worktreeCwd` as `type: path` args and uses `{args.repoCwd}`/`{args.worktreeCwd}`
   as phase cwds, so one saved copy runs for any issue and repo; launch values are passed as args, not
   baked into the def. The campaign path (`agile_run action=start`) embeds the def inline (baking the
   values into arg defaults); a direct launch passes them as args. The per-launch regen
   (`scripts/regen-worktree-flow.mjs`, k2eg.17) is retired — the portable def removed the need
   (br taskflow-tc8, taskflow-3ad).
8. **New extension tools are NOT auto-enabled (tool registry, incident 2026-12-19).** A tool a new
   pi-agile version registers (e.g. `agile_focus`, landed 2026-12-18) does not appear in the next
   session by itself: the persistent per-session tool state falls back to the global allowlist
   `~/.pi/agent/tools-config.json`, and that path keeps a STRICT allowlist — a tool absent from the
   saved list is disabled. (The manager's session-entry merge path does enable genuinely new tools,
   but the global-config fallback does not — that gap is what bit `agile_focus`.) Symptom: the
   extension loads, sibling tools (`agile_run`, `agile_taskflow`, `agile_campaigns`, `agile_status`)
   work, the new tool is missing from the tool list. Fix, no code involved:
   `pi_extension_manager({ action: "enable", target: "tool", name: "<tool>" })` — applies instantly,
   appends the name to `tools-config.json`, no reload needed. After any release that adds a tool to
   `extensions/pi-agile/index.ts`, check the next session's tool list or just run the enable call
   once; both `docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` pin this requirement.
9. **Epics with feature-overlapping leaves are serialized.** The orchestrator runs two epics
   whose leaves change the same feature one after the other, never concurrently: the first
   completes (merges and lands) before the next launches. File overlap alone does not
   serialize — epics over different features MAY run concurrently even when their leaves touch
   the same files; the epic locks and merge machinery handle the coordination.

### Push is opt-in on the worktree path (`TF_MVP_PUSH`)

Campaigns whose leaves run through the `agile-focus-worktree` path default to local. A migrated
campaign without `push` bakes `TF_MVP_PUSH=0` into every leaf's br-export phase at build time: the
remote stays unchanged until publication is opted into explicitly with `push: true`
(`TF_MVP_PUSH=1`). The gate is a named env variable in `br-export.mjs`: absent keeps the legacy
remote-probe behavior (push only when a remote exists), `0` suppresses push, `1` pushes after the
br boundary gate, and any other value fails the phase naming `TF_MVP_PUSH`.

The worktree path is the saved `agile-focus-worktree` flow, built by `buildAgileFocusWorktreeDef`
in `docs/plans/taskflow-pilot/agile-focus-worktree.ts`. Its locked phase order is
`worktree-prepare → focus → merge-agent → focus-merge → br-owner → br-export → report → cleanup`,
with `focus`, `merge-agent` and `focus-merge` running in `worktreeCwd` and the other five phases
(`worktree-prepare` included) running in `repoCwd`. Owner decision 2026-12-16: `worktree-gate`
and `post-merge-gate` are removed from the pipeline (the in-round work-review gate is the single
full run; after the merge the tree is assumed good); their phase-runner modes remain for manual runs. Its sixteen arguments are:

```text
issue, repoCwd, worktreeCwd, blockerDir, gateCommand, openspecSlug, taskText,
flowSource, scriptCwd, planSeed, mergeModel, push, allowNoWork, epicBranch, epicWorktree, epicLock
```

`push` defaults to `false`, baking `TF_MVP_PUSH=0`; only `push: true` bakes `TF_MVP_PUSH=1`. A run
whose base moved after the merge agent decided fails with `base-moved`, leaving master untouched
and the worktree retained with its decision artifact. Any terminal failure runs the `onFail`
cleanup hook with `TF_MVP_KEEP_WORKTREE=1` under the `timeoutMs: 60000` cap, keeping the worktree,
the blocker artifacts and the durable pointer under `repo/.pi/taskflows/results/`. Direct launches
go through `agile_taskflow({ flow: "agile-focus-worktree", ownership: "detached", args: <the same
fifteen fields> })`, which attaches the run to the live session; the base six-phase `agile-focus`
flow stays unchanged. Full reference: `docs/plans/taskflow-pilot/agile-focus-worktree.md`.

### Worktree root and automatic prune (owner decisions 2026-12-18, amended 2026-12-19)

Leaf worktrees are derived from `<parent>/pi-agile-worktrees-<repoHash12>/<leafId>`, where the parent
is the `worktreeRoot` input when given, else `TF_MVP_WORKTREE_ROOT`, else the platform default
parent. On win32 the default parent is **`<SystemDrive>:\worktrees`** (owner decision 2026-12-19:
the drive root itself stays clean — C: is the SSD, D:/E: are HDDs), with the ladder container →
drive root → `os.tmpdir()`: a container that cannot be created or written falls back to the bare
drive root (the 2026-12-18 behavior), and an unusable drive falls back to tmpdir (fail-open). The
inner name `pi-agile-worktrees-` is load-bearing: `scripts/prune-worktrees.mjs` discovers convention
roots by that exact prefix, so widening it to `pi-agile-` would make the prune treat any sibling
directory with that stem as a leaf container and delete its aged children. The repo is
slash-normalized before hashing, matching the launcher's own `repo` value, so callers holding a
native Windows path resolve the same root. Every `agile_run` start
runs `scripts/prune-worktrees.mjs` as a DETACHED background process (fire-and-forget with a
wall-clock scan budget, `--budget-seconds`, default 15 min; a budget-exceeded partial scan exits 0
and the next launch scans again — the scan never sits on the launch path, because HDD + antivirus
stat overhead was measured over minutes for a full walk here): the scanned parents are the win32
`worktrees` container, the drive root (convention roots created before 2026-12-19) and tmpdir;
leaf directories whose
newest inner mtime (the walk skips `node_modules` and `.git` directories and the `.git` pointer file)
is older than the max age (default 24h, `--max-age-hours`) are deleted together with their git
worktree registration (`git worktree prune`); a prune failure is invisible by contract, and empty
convention roots are removed after their last leaf goes. Safety argument: a running leaf is written
continuously and the campaign launch timeout (default 4h) bounds any live leaf far below the age,
so the rule cannot eat a live leaf; idle retention-on-failure worktrees become prunable at once.
Manual or scheduled use: `node scripts/prune-worktrees.mjs [--dry-run] [--roots dir,dir]`.

### Workspace pool (`shared-workspace-pool`)

Every repository owns one pool root `<parent>/pi-agile-pool-<repoHash12>` — the same parent ladder
as the worktree-root convention above (`TF_MVP_WORKTREE_ROOT`, else the platform default parent) and
the same 12-hex repo key — holding prepared worktree slots `slot-00..slot-NN`. The `pi-agile-pool-`
prefix is deliberately not `pi-agile-worktrees-`, so `scripts/prune-worktrees.mjs` never scans a
pool root. **Epic-campaign leaves lease a slot at launch**: `agile_run` start leases one slot per
leaf before the def is built and bakes the slot path into the leaf def as `worktreeCwd` (the
worktree path is an argument of every leaf phase, so it cannot be resolved later); a leaf is never
given a path outside the pool, exhaustion grows the pool (`slot-NN+1`), and leasing is atomic
across concurrent campaigns. Tasks-mode launches and direct (focus-only) launches keep today's
worktree derivation — no lease. `TF_MVP_WORKTREE_POOL=0` disables the pool (epic leaves keep the
convention paths; the pool is a cache, never the source of truth).

**Release returns the slot**: the cleanup phase resets tracked modifications, deletes the leaf
branch after switching the slot off it, removes git-ignored state except the dependency cache the
repository declares (`.taskflow/depcache`: one repo-relative path per line, `#` comments; absent =
nothing survives and the next reuse pays the cold cost), and keeps the slot directory for the next
leaf. The saving is real where dependency setup is expensive; it is not a general speedup.
Retention for diagnostics quarantines the slot (kept for inspection, never leased again until
reclaimed); a success retention (integration pending) returns it unquarantined — quarantine keys on
the retention reason, not the retention flag. Slots idle longer than the threshold (default 7 days,
`TF_MVP_POOL_IDLE_HOURS`) with no lease and no quarantine are deleted by the pool GC
(`scripts/pool-gc.mjs`), spawned detached at launch like the worktree prune: the worktree
registration is dropped, then directory and branch removed. A corrupt or unattributable slot is
quarantined at acquisition instead of being handed out, and an anomaly (unmerged work) never gets a
salvage patch written beside the pool.

### Windows: the Pi CLI entry

A detached campaign runs `detached-runner.js`, not `pi`, so Taskflow cannot infer the CLI from its
own argv, and on Windows it cannot spawn the npm `pi.cmd` shim. Without an entry every leaf dies with
`Unable to resolve the Pi CLI JavaScript entry on Windows` (br pi-agile-tn2).

The plugin resolves it automatically — from `process.argv[1]` of the running Pi, then from the
installed package (`<prefix>/node_modules/@earendil-works/pi-coding-agent/dist/cli.js`, including the
Windows `%APPDATA%\npm` prefix) — and publishes `PI_TASKFLOW_PI_ENTRY` for every child. Set it
yourself only when the launch says it cannot resolve:

```powershell
$env:PI_TASKFLOW_PI_ENTRY = "$env:APPDATA\npm\node_modules\@earendil-works\pi-coding-agent\dist\cli.js"
```

## During the campaign

- **A red gate is a repair obligation, not a dead leaf.** `gates.mjs full` records the failure in
  `.taskflow-mvp/gates.log` and prints `{"needsRepair": true, "reason": "..."}`; the `gates-repair`
  agent gets that log as its blocker input, and `gates.mjs retry` decides: green → the leaf proceeds,
  still red → the leaf stops with `GATES FAIL`. This exists because a genuine worker error used to
  kill the leaf with no repair attempt (br pi-agile-r44).
- **One full suite at a time, machine-wide** (`TF_MVP_TEST_LOCK`, re-entrant via an owner token):
  two suites at once starve the tests that spawn child processes and turn a green leaf red.
- **The suite sees an operator's environment**, not the leaf's: `TF_MVP_*`, `TASKFLOW_*`,
  `PI_TASKFLOW_*`, `NODE_TEST*` and `NODE_V8_COVERAGE` are stripped, keeping only the lock
  handshake. Otherwise the suite inherits the outer campaign identity — or, worse, a test runner
  marker that makes a nested `node --test` exit 0 without running anything.
- **Do not commit to the base repo while a campaign runs.** Operator commits landing mid-run failed
  a concurrent leaf's preflight (`Base repo must be clean`). Fix the pipeline first, then relaunch.

### Post-merge gate baseline (`.taskflow/gate-baseline.json`)

The post-merge gate compares its failing test names against the repo-root `.taskflow/gate-baseline.json`
(`{"failingTests": ["..."]}`) and fails only on names absent from it; a missing or malformed baseline keeps
the strict any-failure behavior. Regenerate the baseline after the known-failure set changes — one gate-command
run at repo root, no lock taken, refused on a silent crash (baseline left unchanged):

```powershell
$env:TF_MVP_REPO = '.'; $env:TF_MVP_GATE_COMMAND = 'npm run test:gate'
node docs/plans/taskflow-pilot/mvp/scripts/post-merge-gate.mjs --refresh-baseline
```

## After the campaign

`.pi/taskflows/results/campaign-<name>.json` is the verdict: `status: merged` requires every leaf
merged with `brClosed: true`. It also carries the `campaign-integration` outcome — the RPC/live suite
run once on the merged result. A green `merged` summary over a red integration suite is a lie by
omission, which is why it is a field, not a footnote.

### Live automatic gates-repair exercise (2026-12-02)

- **Run:** `agile-campaign-pi-agile--mx68wgoj-478200`. Its run record is preserved in this diff at `docs/evidence/redgate-exercise/run-mx68wgoj.json` (copied from the host repository run artifact). The earlier attempt `mx68v3h0-40051e` stopped at preflight with `Base repo must be clean` after an owner `br` edit left `.beads` dirty; the owner resolved that condition before relaunch.
- **RED:** seed commit `b1dfc03` introduced `tests/redgate-exercise.test.mjs` with the deliberately failing assertion `2 + 2 === 5`. The preserved run record names that test file.
- **REPAIR + GREEN RETRY:** the automatic `gates-repair` → `gates-retry` phases ran. Merge commit `406e6fa490ccb5f783c617963c0b5f00af49b759` (`Merge branch 'tf-campaign/pi-agile-8ef.1'`) changes that same test file to repair the assertion. The pipeline merges only after a green retry gate.
- **MERGED RESULT:** `docs/evidence/redgate-exercise/leaf-result.json` reports `{"status":"merged","merged":true,"brClosed":true,"commit":"406e6fa490ccb5f783c617963c0b5f00af49b759"}`. `docs/evidence/redgate-exercise/campaign-result.json` reports `{"status":"merged"}` and integration `{"ok":true,"exitCode":0,"failedTests":[]}` (3/3 tests passed). Both are exact copies of the corresponding host-repository result artifacts.
- **Evidence limitation:** leaf worktree cleanup removed raw pre- and post-repair `.taskflow-mvp/gates.log` snapshots; they are not claimed here. The run record, preserved result artifacts, seed and merge commits, and merge-after-green pipeline ordering provide the available checkable evidence.
- **Quoted planner instructions:** `run-mx68wgoj.json` preserves the campaign engine's original planner task text, including quoted `br ready`, `br create`, `br label add`, and `br dep add` strings. They are recorded orchestration text, not commands invoked by this leaf; the evidence file is an exact copy of the host artifact and was not edited. This worker made no `br` calls or `.beads/` changes.

### Detached Taskflow wake reservation (owner follow-up)

A terminal detached-view notice can collide in Pi's async prompt-preflight gap with a wake from another extension, losing one notice (`Agent is already processing a prompt` was observed once). The fork-side fix is **deferred**: the fork is a separate repository and is not present in this pi-agile leaf worktree. Do not edit the external fork from a campaign leaf. The fork change, rebuilt package, vendor artifacts, and version bump must move together; a partial pi-agile dependency bump would reference tarballs that do not exist, while running `npm install` during a campaign would replace shared `node_modules` beneath other leaves' merge gates.

Run the complete sequence outside any live campaign:

1. In the fork working tree (`D:\\Documents\\Repositories\\taskflow`; see [WORKSPACE.md](WORKSPACE.md)), edit `packages/pi-taskflow/src/detached-view.ts` so terminal notification consults the shared `Symbol.for("pi.idle-wake.v1")` reservation (the `{ sessionId, sentAt }` shape and 10-second expiry used by `extensions/pi-agile/leaf-wake.ts`). When idle and free, reserve before `sendUserMessage`; if busy or already reserved, preserve the machine-visible terminal result and use `sendMessage(..., { triggerTurn: false })` rather than starting a competing turn. Release/clear the reservation on `agent_start`, idempotently.
2. In the fork, run `corepack pnpm --filter taskflow-core --filter taskflow-mcp-core --filter pi-taskflow run build`, then the fork's `pnpm test` gates. Push the fork commit to remote `fork` (never `origin`).
3. In pi-agile, run `npm run vendor`, then `npm install` to refresh the tarballs and install. Bump the fork and pi-agile versions together and add the matching `CHANGELOG.md` entry, following [RELEASE.md](RELEASE.md).
4. Run `./release.ps1 -Sync` and verify it succeeds. Keep this entire vendor/install/sync operation outside live campaigns.

This leaf documents the operator recipe only. The fork implementation, build, vendor refresh, install/sync, and atomic version bump remain deferred to the owner-run follow-up; no package or vendor files were changed here.

## agile_fast: the plan-less one-task focus path

`agile_focus` runs seven phases; the two plan phases (plan-author → plan-review) that
`agile_focus` runs first are absent from `agile_fast`. They measured a **median 32% of leaf
wall time, median 542 s absolute** (range 13%-62% over 16 focus runs whose state files were
read from `.pi/taskflows/runs/agile-focus/`; one aborted 100% run excluded from the median).
`agile_fast` is the short path for tasks whose acceptance criteria are already written into the
task text — mechanical fixes, renames, doc edits, anything where the design is not in question:
work-author → work-gates → work-review → persist-verdict → final, with the plan stage skipped.

**Use `agile_focus`** when the task needs a plan (design decisions, ambiguous requirements,
architecture). **Use `agile_fast`** when `taskText` already carries the acceptance criteria
and the work is mechanical — it saves roughly nine minutes per leaf.

**Risk of the short path:** dropping plan-review moves design errors into work-review, where
they surface as blockers after the work is done — one extra correction round can cost more
than the whole saving. The mode is opt-in and never the default: the plan stage stays cheap
insurance when the design is genuinely in question.

The fast def (`docs/plans/taskflow-pilot/agile-fast.json`) is **generated** from the
hand-written `agile-focus.json` by `scripts/build-agile-fast-def.mjs`, and
`tests/agile-fast-drift.test.mjs` regenerates-and-compares the two — the hand-written file is
the single source of truth for prompt text. `agile-fast.json` must never be hand-edited: a
prompt-text fix belongs in `agile-focus.json` and lands in both modes on regeneration. Every
`{steps.plan-*}` reference becomes an explicit skip marker naming the task text as the
requirements/authorization source, and the `final` JSON keeps its `planReview` key with a
`"skipped"` verdict marker.

Operator-side prerequisites for a live launch (outside this repo):

1. `taskflow save` the generated def as the user-scope flow `agile-fast` (the documented
   recipe in `skills/agile-solve/SKILL.md`) — the host resolves the launch by saved-flow name.
2. Enable the tool once: `pi_extension_manager({ action: "enable", target: "tool", name: "agile_fast" })`
   — new tools are not auto-enabled (see "Before the launch" item 8).

## Tool argument reference (pinned by tests/docs-drift-pin.test.mjs)

`tests/docs-drift-pin.test.mjs` extracts every argument name from the `pi.registerTool` schemas in
`extensions/pi-agile/index.ts` (source-text parsing — `@sinclair/typebox` does not resolve from this
repo's `node_modules`) and requires each name to be mentioned whole-word and case-sensitively in
this file and in `skills/agile-solve/SKILL.md`. The extraction is the single source of truth:
removing or renaming a schema argument without a doc mention in the same pass turns the full
suite (`npm run test:unit`) red. The change-based leaf gate selects the pin only when the change
set also touches a doc-pinned file (CAMPAIGN.md or SKILL.md); a schema-only edit does not select
it, so schema-drift enforcement rides on the full-suite runs (release gate, integration, manual
`npm test`), not on the leaf gate.

The registered surface (measured when the pin was introduced):

- `agile_run`: `action`, `attachUi`, `epic`, `tasks`, `testCommand`, `cwd`, `sprintTasks`,
  `maxSprints`, `maxParallel`, `mergeApproval`, `workModels`, `reviewModels`, `mergeModel`,
  `bundleScript`, `debug`, `launchTimeoutMs`, `endGate`, `orchestratorTarget`
- `agile_taskflow`: `flow`, `cwd`, `args`, `ownership`, `action`, `runId`, `timeoutMs`
- `agile_campaigns`: `action`, `cwd`, `status`, `limit`, `taskId`, `lines`, `runId`
- `agile_status`: `runId`, `cwd`
- `agile_focus`: `taskText`, `cwd`, `gateCommand`, `planSeed`, `openspecSlug`
- `agile_fast`: `taskText`, `cwd`, `gateCommand`, `openspecSlug`

The fifteen-argument worktree-def table above stays the pinned surface for the
`agile-focus-worktree` path; this section pins the tool schemas, a different argument source.

## Child session transcripts

Every agent phase runs a real `pi` child with a synthesized `--session-id` prefixed `tf-`
(fork `taskflow-core/src/exec/session.ts`), so each phase writes a transcript under
`~/.pi/agent/sessions/<cwd-slug>/<timestamp>_tf-<runId>-<phase>-<...>.jsonl`. Those files are the
only record of what a child actually did — which tools it called, which prompt text it was given —
which is why they exist and why debugging a misbehaving agent starts there.

Cleanup has two layers:

1. **The run reaps its own children.** The fork calls `cleanupRunSessions` on every terminal state,
   in-process (`packages/pi-taskflow/src/index.ts`) and in the detached runner
   (`packages/taskflow-core/src/detached-runner.ts`, fork `652af44`). `TASKFLOW_DEBUG=1` or
   `TASKFLOW_KEEP_SESSIONS=1` retains them; a cleanup error is logged, never fails the run.
2. **`npm run session:gc` is the backstop.** A runner that dies before reaching a terminal state
   leaves its transcripts behind, and the pile is real: 592 files / 269 MB accumulated on the owner
   machine before the fix. The GC is dry-run by default (`--apply` deletes, `--days N` sets the age
   threshold, default 7) and refuses anything whose filename does not carry a `tf-` child session id
   or whose first JSONL line is not `type: "session"` with a matching id — interactive sessions carry
   uuid ids and are never touched. It never deletes through a symlink.

Interactive sessions in the same directory are the operator's own history. Never point the GC at
`~/.pi/agent/sessions` with `--apply` as a first action: run it dry, read the candidate count, then
apply.
