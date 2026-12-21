# Proposal

## Why

Campaign epic `pi-agile-4hm4` (board_* rename + lean-ctx in children) reached S4.1: the S3.1
probe (`scripts/probe-lean-ctx-child.mjs`, closed `pi-agile-4hm4.7`) proved a taskflow child
spawned with fork dist + pi-fff + pi-lean-ctx starts conflict-free and executes
`board_read`/`ctx_read`/`ctx_grep` correctly. The enablement now lands: child sessions must
actually load pi-lean-ctx (settings `taskflow.piChild.extensions`) and the four agile-focus
agent phases must whitelist `ctx_read`/`ctx_grep` with wording that names the registered
surface, so planner/worker/reviewer sessions read files with `ctx_read` and search with
`ffgrep`/`fffind` instead of burning context on bash grep/cat.

## What Changes

- Verify `~/.pi/agent/settings.json` `taskflow.piChild.extensions` contains the pi-lean-ctx
  entry `C:/Users/user/.pi/agent/npm/node_modules/pi-lean-ctx/extensions/index.ts` (present at
  plan time, line 70; the implementation verifies and adds it only if absent).
- `docs/plans/taskflow-pilot/agile-focus.json`: the four prompt-bearing phases
  (`plan-author`, `plan-review`, `work-author`, `work-review`) retain their existing tools and
  add `ctx_read` + `ctx_grep` (NOT `ctx_shell`/`ctx_edit`/`ctx_ls`/`ctx_find`); their task
  wording changes to: enforcement header states `ctx_read` and `ctx_grep` ARE registered (the
  pi-lean-ctx extension is loaded into child sessions) and whitelisted for the phase, and
  `ctx_shell`/`ctx_edit`/`ctx_ls`/`ctx_find`/codemode are NOT registered; tool-choice guidance
  reads file contents with `ctx_read` and searches with `ffgrep`/`fffind`. The saved
  user-scope copy `~/.pi/agent/taskflows/agile-focus.json` already carries this exact target
  state (updated out-of-band 2026-12-21 21:17); the source catches up so the content-equality
  pin goes green.
- Pins updated: `tests/agile-focus-openspec.test.mjs` (the `ctx_grep` absence pin flips to
  inclusion, its stale comment updated, positive/negative pins added for the four phases) and
  `tests/agile-focus-worktree-drift.test.mjs` (`ctx_grep` removed from `BLACKLISTED` — it is
  registered now — and the comment updated).
- No change to the outer worktree def: `merge-agent` stays native-only (the task scopes the
  whitelist to the four focus phases; its builder comment naming ctx_grep as unregistered is
  stale-but-comment-only and stays out of this change).

## Capabilities

### New Capabilities
- `lean-ctx-child-tool-surface`: which ctx tools taskflow child sessions register (via
  pi-lean-ctx in `taskflow.piChild.extensions`) and which the agile-focus agent phases
  whitelist, plus the enforcement-wording contract that names registered vs unregistered tools.

### Modified Capabilities
- None. The phase contracts in `agile-focus-spec-cycle` are unchanged; no existing requirement
  covers the child tool surface, so no near-duplicate path is introduced.

## Impact

- Files: `docs/plans/taskflow-pilot/agile-focus.json` (four phases),
  `tests/agile-focus-openspec.test.mjs`, `tests/agile-focus-worktree-drift.test.mjs`, and
  `~/.pi/agent/settings.json` (verify only — entry already present).
- Runtime consumer (verified at plan time): `node_modules/pi-taskflow/dist/runner.js` —
  settings `piChild.extensions` → `canonicalAllowlistedExtensions` (line 325: absolute path,
  must exist, must be a file) → `--extension` flags (lines 466-475); phase `tools` array →
  `--tools` (line 419); `CTX_TOOL_NAMES = board_read/board_write/board_report/board_spawn`
  (line 23, post-rename — no `ctx_read` collision).
- Gate: `npm run test:gate` must stay green.
