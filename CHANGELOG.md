# Changelog

## 0.2.10

### Fixed
- Detached run failures now propagate phase id, error/stopReason and diagnostic output to the launching session.
- Synchronous Taskflow campaign execution was retired after a post-reload smoke failure showed that supervisor escalation is unavailable; campaigns must use detached execution with `detach: true`.
- Dynamic campaign worktrees are scoped by campaign name; preflight rejects stale worktrees from another repository or branch with a recovery hint.
- Epic planner now commits the br sync --flush-only before dynamic leaf preflight; created children no longer leave the base repo dirty and fail with `Base repo must be clean`.
- Epic planner prompt forbids creating repo-root scratch files such as `-`, which previously broke the clean-base gate.
- Epic planner output contract no longer constrains optional `learned`/`leadQuestion` fields to strings.

### Changed
- `agile_run` no longer accepts `brBin`, and the legacy inline-leaf engine (`buildLeaf`/`buildQueuedLeafDef`/`loadTemplates`, `prepare-slot.mjs`, `queue-init.mjs`) is removed; leaf phases use the default `br` via `br-boundary` (openspec task 7.2, commit 84903ec).

## 0.2.9

### Added
- Optional `--planEpic true` campaign mode: a deterministic epic context reader and trusted `epic-plan` agent decompose an epic into eligible br leaves before dynamic slots run.
- Deterministic `epic-plan-apply` gate validates created ids, labels them `tf-queued` and appends them to the campaign queue without duplicates.

## 0.2.8

### Changed
- Trusted planner escalates important decisions and unclear task wording to the launching session via `contact_supervisor` with `need_decision`.

## 0.2.7

### Changed
- Give the leaf planner trusted Bash/br access to create and link follow-up tasks directly; remove plan-apply.
- Reuse the planner session across rounds and feed achieved-work context through round digests.

## [0.2.6] - 2026-11-29

### Changed
- Dynamic campaigns now generate a task-specific leaf def at runtime and execute it via `flow{def}` with `defTrusted: true`; pre-generated generic slot flows are no longer used.

## [0.2.5] - 2026-11-29

### Fixed
- Dynamic campaign slots now use pre-generated generic leaf flows with runtime task args; taskflow freezes saved-flow definitions for a run, so rewriting slot flows mid-run never took effect.
- Dynamic queue preparation deduplicates ids and rejects out-of-range slots.

### Changed
- Seeded property tests now use fast-check with a fixed seed and explicit scenario/action coverage.

## [0.2.4] - 2026-11-29

### Docs
- `agile-solve` and the campaign README now describe dynamic queue mode, `tf-queued`/`tf-needs-lead` labels and the lead-decision file contract.

## [0.2.3] - 2026-11-29

### Added
- Deterministic seeded property tests for dynamic campaign queue conservation, report status/reason cleanliness and planner non-mutation invariants (24 cases per property, no external dependency).
- Dynamic report now names failed leaf results when the queue itself is clean.

## [0.2.2] - 2026-11-29

### Fixed
- Dynamic campaign queue now records unusable ids as skipped, fails closed on non-empty pending/active/skipped, finalizes merged active tasks, and checks every br label/update command.

## [0.2.1] - 2026-11-29

### Added
- Leaf flows now include a read-only planning phase after gates and before review; it can create follow-up br tasks only through a validating script, with `needsLeadDecision` parked for the leading agent.
- Campaign generator supports `--mode dynamic`: a static slot chain re-reads the br queue each slot, so tasks created during a run can be executed without mutating the Taskflow DAG.

## [0.2.0] - 2026-11-29

### Added
- Packaged tf campaign/mvp assets are installed into `<project>/.pi/taskflows/tf/` on session start; a version marker refreshes them after a plugin update.
- `agile-solve` now runs the installed tf generator path and treats `agile_run`/`agile-loop.js` as legacy.

### Changed
- `package.json` ships the tf asset trees and installs them with the plugin.

## [Unreleased]

### Breaking
- The sprint loop moved out of the extension into the workflow script `workflows/agile-loop.js` (run by pi-subagents). The extension is now a thin harness with two tools.
- Removed the 8 old tools: `agile_run` (old sprint-loop implementation), `agile_discover`, `agile_investigate`, `agile_start_sprint`, `agile_delegate_task`, `agile_merge_task`, `agile_retrospective`, `agile_knowledge`. `agile_run` is re-registered with a new meaning (launch station); the other seven names are gone.
- Removed the `/agile` slash command (setup, run, status, stop, config, observer).
- Removed the `parallel/` helper modules, `observer.ts`, `config-ui.ts` and the `agile-setup` skill.
- Removed `docs/PRD.md` and `docs/TZ.md` (still available in git history).

### Added
- `agile_run`: read-only launch station for a br epic campaign (checks the epic in br, snapshots open leaves, returns the engine path, args and a copyable `subagent` call; starts nothing).
- `agile_status`: read-only progress of a launched campaign (state, result, checkpoint, last settled children).
- `workflows/agile-loop.js`: the campaign engine, now in this repository.

### Changed
- README rewritten for the new form (two tools, engine in `workflows/`, quick start).

## [0.1.0] - 2026-07-27

### Added
- Initial pi-agile extension scaffold
- Sprint lifecycle state machine (planning → active → retrospective → done)
- Knowledge base persistence (.agile/knowledge.jsonl)
- Multi-source discovery (lint, coverage, complexity, TODOs, security, scout)
- Deep review delegation (6 dimensions: architecture, correctness, security, performance, tests, constraints)
- Observer for sprint health monitoring (stagnation, blocked, constraint spam)
- Setup skill wizard (/agile setup)
- Commands: /agile run, status, stop, config, observer
- System prompt injection (goal + constraints + knowledge)
- br CLI integration layer
- Stop-check message builder (agent decides, not automated)
- Technical specification (docs/TZ.md) and PRD (docs/PRD.md)

### Architecture
- Agent decides, extension runs
- Constraints as text in prompts, not programmatic checks
- Stop criteria checked by agent, not automated function
- No SimHash — agent recognizes duplicates via context
- Discovery returns raw output — agent parses, not code
