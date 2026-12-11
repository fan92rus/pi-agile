# Design

## Context

Worktree `tf-focus/pi-agile-wxym` at `D:/Documents/Repositories/.tf-worktrees/pi-agile-wxym` (remote `github.com/fan92rus/pi-agile.git`), clean tree. `docs/` exists with prior artifacts (incl. `smoke-demo.md` from the sibling smoke change). No capability specs are registered yet (`openspec list --specs` → "No specs found."). See proposal.md — Why.

## Goals / Non-Goals

**Goals:**
- One new docs file, `docs/direct-launch-smoke.md`, whose content satisfies the acceptance contract mechanically.
- A machine-checkable acceptance check runnable pre-merge (worker tree) and post-merge (trunk).

**Non-Goals:**
- No product code, tests, configs, or engine/flow changes; no new dependencies.
- No commit, push or close by flow agents (owner decision); merge and br close stay engine/orchestrator-owned.

## Decisions

1. **Single file, no code** — the task pins exactly one deliverable (`docs/direct-launch-smoke.md`). Verified: `grep -rln direct-launch-smoke tests/ docs/ scripts/ openspec/` → no matches, so no existing file references it and no test file needs updating; the gate is regression-only.
2. **Content contract = acceptance contract** — the spec requires exactly one non-empty line (task text: "one explanatory line"); the suggested line wording in tasks.md is guidance, not a byte-exact contract, because the acceptance says "one non-empty line" and does not pin wording. Alternative (byte-exact line like the sibling change) rejected: stricter than the supplied acceptance.
3. **Checks run against `main`, not `master`** — the acceptance text says "master", but the repository has no `master` branch (verified: `git rev-parse --verify master` → fatal); the trunk is `main`. The post-merge check `git cat-file -e main:docs/direct-launch-smoke.md` preserves the acceptance semantics. Alternative (renaming the trunk) rejected: out of scope and engine-owned.
4. **Gate state verified this session** — `npm run test:unit`: exit 0, 793 tests, 793 pass, 0 fail (~212 s); `node scripts/vendor-taskflow.mjs --check` → "vendor-check OK: committed tarballs match a fresh build of the fork". Unlike the sibling smoke change's earlier round, there is no stale-vendor precondition in this worktree.
5. **Merge/close ownership** — `focus-merge` and `br close` are engine/orchestrator actions (owner decision "no commit, push or close" binds the flow agents); evidence bound to the leaf result (`status: merged`) and the trunk commit.

## Risks / Trade-offs

- [Worker writes more than one line] → the targeted check counts non-empty lines and rejects counts ≠ 1 (verified this session with throwaway samples: empty file and two-line file both rejected, single-line file passes).
- [Flaky gate under `--test-concurrency=4`] → AGENTS.md prescribes `npm run test:serial` as the tie-breaker for scheduling-red suites; rerun once before failing the leaf.
- [Acceptance wording "master" vs actual trunk `main`] → documented mapping in Decision 3; if the engine merges to a differently named trunk, only the branch token in the check command changes, not the semantics.