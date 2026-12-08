# Focus run summary — `pi-agile-attach-default-dwmh`

**Analysis-only issue** (`br show`: P2, type task, label `analysis`, status **OPEN**):
"Анализ: attach-by-default для detached taskflow-ранов" — map where runs become
session-owned/detached, compare options (a)/(b)/(c), respect repo rules, cover the 4 risks,
recommend one option. Code must not change.

**Flow outcome: both reviews PASS, 0 blockers.** The flow produced exactly one new file —
`docs/evidence/attach-default-analysis/report.md` (12,389 chars).

> **Explicitly: no commit, no push, and no `br close` were performed by the flow.**
> HEADs are unchanged (pi-agile `8065f4b`, taskflow `628d3de`); the issue is still OPEN.
> Integration (commit / br close / push) is left to the operator — see "Remaining integration steps".

## Approved plan

Analysis-only scope, verified anchor-by-anchor before approval (plan review re-dumped every C3
anchor):

1. **Ownership/detached map** of the taskflow fork (`host.ts`, `index.ts`) — state-level detached
   (`host.ts:285`) vs process-level ownership (`host.ts:254–265`, `unref()` at :262,
   `ownedChildren` at :264).
2. **Restart-restore gap** in `pi-agile/extensions/pi-agile/index.ts` — the `session_start` handler
   (:81) restores only the failure watcher; no attach re-happens after restart.
3. **Options comparison** — (a) pi-agile-only auto-attach at `session_start` with
   `emitResult:false` (recommended), (b) status quo, (c) fork-level default (out of scope:
   `RunState` schema change in taskflow-core).
4. **Risks R1–R4** — duplicate terminal messages, scheduler starvation, session_start/host-load
   race, foreign/stale runs in the same cwd.
5. **Gate** — `npm run test:unit` must stay green; no fork diff, no `npm run vendor`, no `-Sync`.

## Implemented diff

**Zero production diff** (check C2, independently re-verified). The only change:

- New file `docs/evidence/attach-default-analysis/report.md` — 9 sections: sources table with
  `wc -l` line counts; ownership/detached map; launch-time attach chain
  (`host.ts:348`, `taskflow-launch.ts:202`, fork `index.ts:1340`); restart gap
  (`pi-agile index.ts:97–118`); options (a)/(b)/(c) with (c) scoped out; repo rules; risks R1–R4;
  recommendation **Option (a)** + 5-step rollout; verification numbers.
- `git status --porcelain`: pi-agile shows only untracked `docs/evidence/attach-default-analysis/`;
  taskflow shows only untracked `.beads/` runtime locks. No tracked file modified.

## Verification commands and numbers

| Check | Command / method | Result |
|---|---|---|
| C1 report exists | file size | PASS — 12,389 chars, matches worker claim |
| C2 zero production diff | `git status --porcelain` (both repos) | PASS — only the untracked report dir |
| C3 content pins | independent 52-point anchor script | PASS — 51/52 exact, 1 adjacency nit (`host.ts:255` vs `:256`) |
| C4 gate (worker) | `npm run test:unit` | exit=0, **tests 675, pass 675, fail 0**, 139276.3452 ms (`D:/tmp/pi-agile-test-unit-work.log`) |
| C4 gate (reviewer re-run) | `npm run test:unit` | exit=0, **tests 675, pass 675, fail 0**, 147681 ms (`D:/tmp/pi-agile-test-unit-review.log`) |
| Baseline | planner baseline log | 675/675/0 confirmed (plan-review cites baseline 137010.8471 ms) |
| C5 no VCS/br side effects | `git rev-parse`, `br show` | PASS — HEADs unchanged (`8065f4b` / `628d3de`), issue OPEN |

## Review verdicts

### Plan review — **PASS**, 0 blockers, 5 minors

| Minor | Substance |
|---|---|
| `isLiveCampaignRun` anchor misattributed | Plan cites `index.ts:102–104 + 127–141`; actual location is `taskflow-launch.ts:127–137`. Worker's read step self-corrected. |
| async IIFE anchor off by 3 lines | Plan cites `index.ts:94`; IIFE actually starts at `:97`. |
| File-length headers off by +1 | Plan claims 2241/426/237; `wc -l` gives 2240/425/236 (trailing newline). Content anchors exact. |
| Placeholder command + dangling section ref | Step 3 references "checks (S5)" (plan has sections 1–4); `node -e "<C1/C3 checker>"` placeholder, derivable from C1/C3. |
| C3 basename ambiguity | Two files named `index.ts` (taskflow :641/:1340, pi-agile :81/:102); report must use full paths — the report does. |

### Work review — **PASS**, 0 blockers, 4 minors

| Minor | Substance |
|---|---|
| `host.ts:255` anchor nit | Report says :255 registers the shutdown hook; :255 is the guard line, `pi.on("session_shutdown", ...)` is :256. Claim content accurate. |
| R3 phrasing nit | Tolerance for older builds is the runtime guard `typeof host.attach !== "function"` (`taskflow-launch.ts:74`), not the type Pick at :39. No acceptance impact. |
| Fork `session_start` enumeration incomplete | Report §4 omits the upgrade-hint marker block (`index.ts:657+`); the load-bearing claim (no re-attach there) holds. |
| Blackboard records 4 of 5 applied minors | The "concrete checker" minor is unlisted in `attach-default-analysis.result` although the worker report claims all 5; C3 re-verified independently regardless. |

All 5 reviewer minors from plan review were confirmed applied in the report text and sources.

## Remaining integration steps

The flow is done up to "GOДЕН"; everything after the verdict is unexecuted:

1. **Commit the report** — targeted `git add docs/evidence/attach-default-analysis/`,
   Conventional Commits message (e.g. `docs(agile): attach-by-default analysis report …`).
   Note the summary file itself is part of this commit.
2. **Close the issue** — `br close pi-agile-attach-default-dwmh --comment <verdict summary>`
   (plan PASS + work PASS, 0 blockers, minors recorded above), then
   `br sync --flush-only && git add .beads/ && git commit -m "chore: sync beads data"`.
3. **Push** — `git pull --rebase && git push`; verify "up to date with origin".
4. **Follow-up implementation task** (future, per the report's rollout): implement Option (a) in
   `pi-agile/extensions/pi-agile/index.ts` only — attach surviving same-cwd campaign runs with
   `isLiveCampaignRun` filtering and `{ emitResult: false }`, inside the existing async IIFE
   (`index.ts:97`) with the existing retry (`index.ts:107–118`); gate `npm run test:unit`.
   This is new work, not part of this issue's analysis-only scope.