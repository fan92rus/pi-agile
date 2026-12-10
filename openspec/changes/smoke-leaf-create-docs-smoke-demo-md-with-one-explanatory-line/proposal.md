# Proposal

## Why

The smoke campaign (task 6.3, `openspec/changes/agile-focus-worktree/tasks.md` line 67; br issue `pi-agile-0y1w.1`, parent epic `pi-agile-0y1w`) needs one minimal, mechanically verifiable leaf that proves the end-to-end `agile-focus-worktree` leaf path: br issue → worktree → worker writes the file → targeted check → focus-merge → br close. A single-line docs artifact is the smallest change that exercises the whole path without touching product code.

## What Changes

- Add `docs/smoke-demo.md` containing exactly one line: `This file is a demo artifact of the campaign smoke run (task 6.3).` (66 chars; 67 bytes with the single trailing newline — script-verified, not estimated).
- No product-code, test, config or engine changes; the full gate `npm run test:unit` is a regression check only (`grep -rn smoke-demo tests/` → 0 matches today).

### Owner decisions (verbatim)

- change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from ``.

## Capabilities

### New Capabilities

- `smoke-demo-artifact`: the demo artifact produced by the smoke-campaign leaf — its exact content contract and the exact-match check that gates it. `openspec list --specs` returns "No specs found.", so no existing capability covers or near-duplicates this.

### Modified Capabilities

- None. No existing spec's requirements change (there are no registered specs yet).

## Impact

- New file: `docs/smoke-demo.md` (the `docs/` directory already exists). No inbound references exist (new file); no call sites.
- Gate `npm run test:unit` (`node --test --test-concurrency=4 "tests/!(pi-rpc-*).test.mjs"`) must be green at the leaf's gates — regression only; the leaf adds no test-visible behavior. Verified this round: the suite is currently red for a PRE-EXISTING reason (exit 1; 793 tests, 1 fail — `tests/vendor-taskflow.test.mjs` "--check fails loudly when vendor/ is stale, and passes on the committed tarballs"; stale `vendor/*.tgz` vs the fork). Remediation is an owner-run precondition before work-author (`node scripts/vendor-taskflow.mjs`, alias `npm run vendor`) — see tasks.md "Precondition" and design.md Decision 5; the worker field stays exactly `docs/smoke-demo.md`.
- Merge (`focus-merge`) and `br close` are engine/orchestrator-owned per the owner decisions ("no commit, push or close"); this change introduces no flow changes and preserves the six phases.