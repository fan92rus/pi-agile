# Attach-by-default analysis — `pi-agile-attach-default-dwmh` (analysis-only)

**Scope:** analysis-only deliverable. No production edits, no commits, no `br` mutations.
The only file created by this task is this report (`docs/evidence/attach-default-analysis/report.md`).
All four sources below were read read-only; every cited anchor was verified against the live files.

## 1. Sources (allowlisted, read-only)

| File | Path | Lines (wc -l) |
|---|---|---|
| taskflow host | `D:/Documents/Repositories/taskflow/packages/pi-taskflow/src/host.ts` | 425 |
| taskflow extension entry | `D:/Documents/Repositories/taskflow/packages/pi-taskflow/src/index.ts` | 2240 |
| pi-agile launch helpers | `D:/Documents/Repositories/pi-agile/extensions/pi-agile/taskflow-launch.ts` | 236 |
| pi-agile extension entry | `D:/Documents/Repositories/pi-agile/extensions/pi-agile/index.ts` | 193 |

Note: both extension entries are named `index.ts`; every citation below uses the full path to
disambiguate. Out-of-allowlist and therefore not analyzed: `extensions/pi-agile/launch.ts`
(`runLaunch`) and taskflow-core (`RunState` schema) — Option (c) would require a taskflow-core
schema change and is reported out-of-scope below rather than expanded silently.

## 2. Ownership / detached map (taskflow fork)

"Detached" is two orthogonal things in the fork, and conflating them is the root of the confusion
this analysis resolves:

1. **State-level detached** — `host.ts:285` sets `state.detached = true` unconditionally inside
   `launch()`. Every run started through `host.launch()` is state-detached regardless of process
   ownership.
2. **Process-level ownership** — `host.ts:228` defaults ownership to `"session"`;
   `host.ts:254` (`start(runnerScript, contextFile, env, owner = ownership)`) branches on it:
   - `owner === "session"`: `host.ts:255` registers the `session_shutdown` hook once
     (`shutdownRegistered`), and `host.ts:264` adds the child to `ownedChildren` (with a `close`
     cleanup at `host.ts:265`). `stopOwnedChildren` (`host.ts:232`) kills the tree at session end.
   - `owner === "detached"`: `host.ts:262` calls `child.unref()` — the child outlives the host and
     the Pi session; nothing tracks it for shutdown.

Other load-bearing anchors:

- `host.ts:226` — `attachedRuns` is a **per-host-instance** `Set<string>` (created inside
  `createTaskflowHost`). A new Pi session means a new host instance and an empty set.
- `host.ts:383–396` — the `attach(runId, ui, options)` API. `host.ts:388` computes
  `isFirstAttachment = !attachedRuns.has(runId)`; `host.ts:395` defaults
  `emitResult: options.emitResult ?? isFirstAttachment`. Consequence: on a fresh host instance the
  first attach of any run always emits the result again.
- `host.ts:406` — `wait(runId, intervalMs = 250)` polls `publish()` until the run leaves
  `"running"`; it takes no deadline (second arg is a poll interval).
- `host.ts:422` — `list()` returns `listRuns(cwd)`, i.e. runs recorded for that cwd on disk.

## 3. Attach is already de-facto at launch time

The launch chain auto-attaches whenever a UI is present:

- `taskflow-launch.ts:202` — the `agile_taskflow` start branch passes `attachUi: ctx.ui` into
  `host.launch(...)`.
- `taskflow/packages/pi-taskflow/src/index.ts:1340` — the fork's own taskflow tool likewise passes
  `attachUi: ctx.ui` into `createTaskflowHost(...).launch(...)`.
- `host.ts:348` — after the spawn handshake (`await once(child, "spawn")`, pid recorded),
  `if (request.attachUi) api.attach(state.runId, request.attachUi);` attaches the detached-run view
  before `launch()` returns.
- `taskflow-launch.ts:72` — `attachLaunchedRun` retries a transient attach failure once
  (2 attempts, lines 72–88); freshness is contractual: a campaign must never be returned silently
  detached when the caller asked for attachment.
- `taskflow-launch.ts:210` — manual re-attach path (`agile_taskflow action=attach`) calls
  `host.attach(runId, ctx.ui)` after a `status` existence check.

So attach-at-launch already exists; the gap is **restart**, not launch.

## 4. The restart-restore gap (pi-agile extension)

`pi-agile/extensions/pi-agile/index.ts:81` registers the `session_start` handler (lines 81–121).
On every session start it:

1. Restores Taskflow assets with a retry (`index.ts:87–96`, double-attempt pattern at `index.ts:88–93`).
2. Runs a **non-blocking** async IIFE (`index.ts:97`, `void (async () => { ... })()`): loads the host
   (`index.ts:100`), lists runs, filters active campaign runs (`index.ts:102–104`: status `running`
   + `agile-campaign-` prefix + same resolved cwd), records them in `campaignCwds` (`index.ts:105`),
   and binds the leaf-failure watcher (`index.ts:106`). A retry block (`index.ts:107–118`) repeats
   the host load + watcher binding once on failure, then diagnoses.

What is restored: the leaf-failure watcher. What is **not** restored: the detached-run UI view.
After a Pi restart, a still-running campaign is invisible in the UI until the operator manually
calls `agile_taskflow action=attach` (`taskflow-launch.ts:210`). The fork's own `session_start`
(`taskflow/packages/pi-taskflow/src/index.ts:641`) only registers saved-flow commands and syncs
built-in agents; it does not re-attach runs either. There is no second attach site anywhere in the
allowlisted sources.

Related wait semantics: `taskflow-launch.ts:213–226` — waiting on a state-detached run returns a
warning instead of blocking (`taskflow-launch.ts:222`: "wait on a detached run starves
contact_supervisor asks (idle-watchdog kills workers)..."). Because `host.ts:285` marks every
launched run state-detached, this guard fires for **every** launched campaign, not only
unref()-detached ones. Session-owned-style waits instead go through `waitForRun`
(`taskflow-launch.ts:165+`) with a deadline cap (`DEFAULT_WAIT_TIMEOUT_MS` = 4 h).

## 5. Options

### Option (a) — pi-agile-only auto-attach at `session_start` (recommended)

Extend the existing async IIFE in `pi-agile/extensions/pi-agile/index.ts:97–119` so that, after the
active-run filter (`index.ts:102–104`), each surviving campaign run is attached with
`host.attach(runId, ctx.ui, { emitResult: false })`. Reuses the existing retry block
(`index.ts:107–118`) and the already-loaded host; runs inside the non-blocking IIFE, so session
startup never waits on it. **Zero fork diff** — no rebuild, no `npm run vendor`, no derived-copy
sync; gate is `npm run test:unit`. `attachLaunchedRun` (`taskflow-launch.ts:72–88`) stays untouched.

### Option (b) — keep status quo ("already de-facto at launch")

Launch-time attach already exists (`host.ts:348` via `taskflow-launch.ts:202` and
`taskflow/packages/pi-taskflow/src/index.ts:1340`). But this option does **not** close the
restart-restore gap of section 4: after a restart nothing re-attaches until a human acts. It is the
current behavior, not a fix.

### Option (c) — fork-level attach-by-default (out of scope)

Making attach the default inside the fork would require a taskflow-core/fork schema change
(`RunState`/launch request semantics), which is outside the allowlist. Per the accepted plan this is
reported out-of-scope, not expanded silently. It would also force the full fork pipeline: rebuild →
`npm run vendor` → `npm install` → `-Sync`.

## 6. Repository rules that constrain any implementation

- **Change the fork → rebuild → `npm run vendor` → `npm install`.** A stale `vendor/` is a red gate.
  Option (a) avoids this entirely by touching only `pi-agile/extensions/pi-agile/`.
- **Never hand-edit derived copies** (`~/.pi/agent/git/...`, `~/.agents/skills/agile-solve`,
  `.pi/taskflows/tf`): fix the source, then `release.ps1 -Sync`. This task created no such files.
- Gate for a pi-agile-only change: `npm run test:unit` (release layer 3 runs `npm run test:serial`).

## 7. Risks

### R1 — duplicate terminal messages

`host.ts:395` defaults `emitResult` to `isFirstAttachment`, and `attachedRuns` (`host.ts:226`) is
per host instance — after a restart every run looks "first attached", so the restored view would
re-emit the run's result message to an operator who already saw it. A second duplicate surface is
the wait broker (`host.ts:358–364`): `emitWaitEvent` queues up to 100 events when no listeners are
registered, and the attached view's `onTerminal` feeds `emitWaitEvent` again. Mitigation: Option (a)
must pass `{ emitResult: false }` explicitly, and must hand the host the shared
`pi.idle-wake.v1` surfaces (already done via `wakeSurfaces()`), so the leaf-failure watcher and the
restored view share one reservation namespace and cannot double-wake.

### R2 — scheduler starvation

The starvation guard (`taskflow-launch.ts:218–226`, message at `taskflow-launch.ts:222`) exists
because a blocking `wait` on a detached run starves `contact_supervisor` asks (idle-watchdog kills
workers). The restore must keep that semantics: attach happens in the non-blocking async IIFE
(`pi-agile/extensions/pi-agile/index.ts:97`), never in a tool-call path, and no new blocking wait is
introduced. `host.wait()` itself (`host.ts:406`) has no deadline — anything that calls it directly
would reintroduce the starvation risk.

### R3 — session_start / host-load race

`getTaskflowHost` (`taskflow-launch.ts:53`) caches the host promise per
`(pi, root, sessionId)` and deletes the entry on rejection, so a concurrent `session_start` and a
tool call can share one promise that may reject; older builds may lack `attach` entirely (the
`TaskflowHost` Pick at `taskflow-launch.ts:39` tolerates that). Mitigation: keep the restore
best-effort exactly like the asset-restore pattern (`index.ts:88–93`: try, retry, then
`diagnose(...)`), and reuse the existing watcher retry block (`index.ts:107–118`) instead of adding a
new failure path — a failed attach must never block session startup or the watcher binding.

### R4 — foreign runs in the same cwd

The restore filter (`pi-agile/extensions/pi-agile/index.ts:102–104`) matches any `running`
`agile-campaign-*` run whose recorded cwd equals the session cwd, but its liveness test is
status-only: a crashed run left `running` on disk (its `__detach__` failure not yet written) in the
same cwd would be re-attached, showing a stale view. The pid-liveness helper `isLiveCampaignRun`
lives in `taskflow-launch.ts:127–137` (status + `agile-campaign-` prefix + `process.kill(pid, 0)`
with `EPERM` = alive) and is currently used only for duplicate-run protection at launch
(`taskflow-launch.ts:198`). Limitation: it is campaign-only (the prefix check), so non-campaign
flows cannot be liveness-checked this way. Mitigation: apply `isLiveCampaignRun` to the attach
filter as well, accepting the campaign-only scope; a stale view is cosmetic, a double terminal
message is not.

## 8. Recommendation and Rollout

**Recommendation: Option (a)** — pi-agile-only auto-attach in the `session_start` handler of
`pi-agile/extensions/pi-agile/index.ts`, attaching surviving same-cwd campaign runs with
`{ emitResult: false }` inside the existing non-blocking IIFE, reusing the existing retry block.
It closes the restart gap with zero fork diff, no vendor rebuild, and no derived-copy churn.

**Rollout** (future pi-agile-only implementation task; this task ships analysis only):

1. Implement in `pi-agile/extensions/pi-agile/index.ts` only; `attachLaunchedRun`
   (`taskflow-launch.ts:72–88`) and the fork stay untouched.
2. Add liveness filtering via `isLiveCampaignRun` (`taskflow-launch.ts:127–137`) to the attach set.
3. Pass `{ emitResult: false }` to `host.attach` to suppress duplicate terminal messages.
4. Keep everything inside the async IIFE (`index.ts:97`) with the existing retry
   (`index.ts:107–118`); failures degrade to `diagnose(...)`, never throw into startup.
5. Gate: `npm run test:unit` (exit 0 required); no fork rebuild, no `npm run vendor`, no `-Sync`.

## 9. Verification numbers (this task)

- Gate `npm run test:unit` (log `D:/tmp/pi-agile-test-unit-work.log`): exit=0, tests 675, pass 675,
  fail 0, cancelled 0, skipped 0, todo 0, duration 139276.3452 ms — matches the planner baseline
  (675/675/0, `D:/tmp/pi-agile-test-unit-baseline.log`).
- Zero production diff: `git status --porcelain` in pi-agile shows only the untracked
  `docs/evidence/attach-default-analysis/` path; the taskflow repo shows nothing for its two src files.
- No commits, pushes, or `br` mutations were made.