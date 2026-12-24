# Proposal

## Why

Taskflow child transcripts (session ids minted by `synthesizeChildSessionId`, prefix `tf-`) accumulate under the Pi
agent sessions tree and are removed only by the fork's in-process terminal cleanup (`cleanupRunSessions` in the
`runFlow` finally), which never runs for a detached campaign whose runner process dies early — orphaned transcripts
grow without bound. Separately, the `agile_run` `debug` option description claims "default false; normal runs delete
them", which is false for detached campaigns and misleads operators about what `debug: true` actually buys.

## What Changes

- Add `scripts/session-gc.mjs`: an age-based GC for Taskflow child transcripts. Dry-run by default, `--apply` to
  delete, `--days N` (default 7), `--dir` override. The discriminator is the session id embedded in the transcript
  filename after the timestamp: only ids starting with `tf-` are eligible; interactive sessions carry uuid ids and
  are never touched. Per-file safety re-check (filename pattern + first JSONL line `type === "session"` with a
  matching id), never follows symlinks, reports counts. Modeled on the existing `scripts/pool-gc.mjs` contract
  (exported pure function, dry-run-safe CLI, exit codes 0/1/2).
- Correct the `agile_run` `debug` parameter description in `extensions/pi-agile/index.ts` (line 164): transcript
  cleanup depends on the fork's run-lifecycle wiring (best-effort, in-process); `scripts/session-gc.mjs` exists as a
  backstop for orphaned child transcripts.
- Unit tests pinning the discriminator (tf- child deleted, uuid untouched, fresh file untouched, malformed line
  skipped) and the corrected description.

## Capabilities

### New Capabilities
- `session-gc`: age-based collection of orphaned Taskflow child session transcripts — tf-/uuid discriminator, per-file
  safety re-check, dry-run default, count reporting.

### Modified Capabilities
- `agile-run-orchestration`: the `agile_run` `debug` option's schema description must state the transcript-cleanup
  contract accurately (fork-wiring dependence + GC backstop) instead of claiming normal runs delete transcripts.

## Impact

- New file `scripts/session-gc.mjs` — operator-run CLI; no campaign launch wiring, no scheduling.
- `extensions/pi-agile/index.ts` line 164 — description string of the `debug` parameter only; no behavior change,
  no schema shape change.
- New test file `tests/session-gc.test.mjs` — enters `npm run test:gate` through the standard change-based selection
  (imports of `scripts/session-gc.mjs` and a path literal to `extensions/pi-agile/index.ts` create both gate edges).
- No Taskflow fork change, no vendor bump, no run-state (`.pi/taskflows`) or worktree changes.