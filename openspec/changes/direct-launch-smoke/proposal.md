# Proposal

## Why

The direct-launch smoke run (br campaign `pi-agile-wxym`) needs the smallest end-to-end proof that the `agile-focus` direct-launch path can carry a task from plan to merge without touching product code: one docs file created by the worker, gated, and merged to the trunk. A single-line docs artifact is the minimal change that exercises the whole path.

## What Changes

- Add `docs/direct-launch-smoke.md` containing exactly one explanatory line describing this smoke run. The acceptance contract is "one non-empty line" (wording not pinned); suggested line: `This file is the smoke artifact of the direct-launch run (br pi-agile-wxym).` (76 chars; 77 bytes with the single trailing newline — script-computed, not estimated).
- No product-code, test, config or engine changes; the full gate `npm run test:unit` is a regression check only (`grep -rln direct-launch-smoke tests/ docs/ scripts/` → 0 matches today, verified this session).

### Owner decisions (verbatim)

- change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from `direct-launch smoke: one trivial doc file, no code`.

## Capabilities

### New Capabilities

- `direct-launch-smoke-artifact`: the smoke artifact produced by the direct-launch run — its content contract (present on the trunk after merge, exactly one non-empty line) and the machine checks that gate it. `openspec list --specs` returns "No specs found.", so no existing capability covers or near-duplicates this.

### Modified Capabilities

- None. No existing spec's requirements change (there are no registered specs yet).

## Impact

- New file: `docs/direct-launch-smoke.md` (the `docs/` directory already exists). No inbound references exist (new file); no call sites.
- Gate `npm run test:unit` (`node --test --test-concurrency=4 "tests/!(pi-rpc-*).test.mjs"`) must be green at the leaf's gates — regression only; the leaf adds no test-visible behavior. Verified this session from the worktree root: exit 0, 793 tests / 793 pass / 0 fail (~212 s); `node scripts/vendor-taskflow.mjs --check` → "vendor-check OK" (the stale-vendor red recorded by the sibling smoke change earlier today is no longer present in this worktree; no owner-run precondition remains).
- Branch-name note: the task acceptance text says "master"; this repository has no `master` branch (verified: `git rev-parse --verify master` → fatal) and its trunk is `main`. The acceptance check therefore runs against `main`; the acceptance semantics (file on the trunk after merge, one non-empty line) are unchanged.
- Merge (`focus-merge`) and `br close` are engine/orchestrator-owned per the owner decisions ("no commit, push or close"); this change introduces no flow changes and preserves the six phases.