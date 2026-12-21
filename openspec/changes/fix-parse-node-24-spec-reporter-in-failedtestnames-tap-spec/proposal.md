# Proposal

## Why

Node 24 `node --test` emits the **spec reporter** when stdout is piped (verified on this
machine, Node v24.22.3: `✖ name (ms)` / `✔ name (ms)` result lines, `ℹ pass N` summary), but
the merge gate's test-result parser (`workflows/merge-branch.mjs` `failedTestNames()` /
`passedTestNames()`) understands TAP only. A red gate therefore yields zero failing names, the
`--known-flakes` targeted retry never runs (tests/agile-loop.test.mjs E0.2), and two gate
contract tests pin TAP-only markers (`# pass 1`, `not ok 1 - leaf`). Three tests are red on
clean main (209 pass / 3 fail, verified 2026-12-21), which blocks pi-agile-4hm4.8 — its review
correctly refused "test:gate green".

## What Changes

- `workflows/merge-branch.mjs`: `failedTestNames()` / `passedTestNames()` parse **both**
  formats — TAP (`not ok <n> - <name>` / `ok <n> - <name>`) and the spec reporter
  (`✖/✔ <name> (<duration>)`) — stripping the trailing `(…ms)` duration from spec names.
  The TAP `subtestsFailed` suite exclusion is kept, and spec suite-level status markers are
  excluded with the same intent (a suite result is not a test result). Repeated failure
  entries (the spec reporter repeats them under "✖ failing tests:") are deduplicated.
- `tests/gates-changed-tests.test.mjs`: the two assertions that pinned TAP markers (the
  `# pass 1` run-proof and the `not ok 1 - leaf` failure-name proof) accept either reporter
  format.
- A parser pin asserts a failing name is detected from **both** a TAP sample and a spec
  sample (new assertion; E0.2 keeps covering the spec path end-to-end via a real piped
  `node --test` run).
- No gate selection, retry policy, or any other behavior changes.

## Capabilities

### New Capabilities
- `gate-test-result-parsing`: the merge gate's interpretation of `node --test` output (TAP and
  spec reporters) into failing/passing test names that drive the `--known-flakes` targeted
  retry decision. No existing spec capability covers this parsing (the flake-retry contract is
  not yet specced anywhere under `openspec/specs/`).

### Modified Capabilities

(None.)

## Impact

- Code: `workflows/merge-branch.mjs` (the two parser functions; consumed by `runGate`).
- Tests: `tests/gates-changed-tests.test.mjs` (two assertions), `tests/agile-loop.test.mjs`
  (parser pin; its E0.2 fixture runs a real `node --test`, which is the spec-format source).
- Unblocks pi-agile-4hm4.8 (pre-existing red gate on main).
- Explicitly NOT touched: gate selection (`scripts/run-gate.mjs`, `tests/gate-select.mjs`),
  retry policy (`runGate` decision logic), the TAP-only parsers and synthetic TAP probes under
  `docs/plans/taskflow-pilot/mvp/scripts/` (`worktree-gate.mjs`, focus-merge path) and their
  tests (`tests/agile-focus-worktree-apply-gates.test.mjs`,
  `tests/agile-focus-worktree-gate.test.mjs`).