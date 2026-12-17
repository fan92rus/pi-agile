# Proposal

## Why

`tests/workspace-prepare-lock.test.mjs:200` ("a slow dependency setup does not queue concurrent prepares behind the lock") fails intermittently under full-suite load: the wall-clock overlap assertion `starts[1] < ends[0]` holds only when the second prepare's serialized `git worktree add` (inside the lock) finishes within the first setup's 3 s sleep window. The 2026-12-17 gate run shows `start[1] − start[0] ≈ 3577 ms > 3000 ms` setup window, so the two setups no longer overlap even though the invariant holds — this is an over-tight timing proxy, not a serialization regression: `workspace-prepare.mjs` runs `finishWorkspace` (the `.taskflow/setup.sh` step) after the `withLock` block, and the source-shape test in the same file pins that placement. The test passes in isolation; intermittent red in `test:unit` trains operators to ignore the leaf/merge gate.

## What Changes

- Replace the wall-clock overlap proxy in the "slow dependency setup" test with a load-robust causal-ordering assertion: per-prepare tagged setup events, and a test-only, env-gated lock-release stamp at the `withLock` boundary in `workspace-prepare.mjs` (written only when the test env var is set; byte-identical behavior when unset). The assertion becomes: each prepare's setup start is not earlier than its own recorded lock release — no timing margin, pure same-clock ordering.
- Keep the regression guard intact: if setup is ever moved back inside the lock (the awxt.2 cascade regression, commit 1959900's subject), the release stamp is written after setup completes, so `setup_start >= release` fails for that prepare. The existing source-shape pins (same file, third test) remain as the second line of defense. No skip, no deleted assertion.
- Tag setup events per prepare (env passthrough: `phase-runner.mjs` already turns any `NAME=value` argument into child env, line 18; the `SETUP_LOG` precedent proves the path reaches the bash child), so the log proves per-prepare ordering instead of two anonymous intervals.
- Do not touch the acquisition-serialization test (first test in the file): its hook-log ordering assertion is already load-robust. Do not change the post-checkout hook log format (that test parses it positionally).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `isolated-focus-runs`: adds a requirement that dependency setup is not queued behind the prepare lock (the owner decision 2026-12-15 contract of commit 1959900, previously only pinned in tests), with the load-deterministic causal-ordering proof as its scenario evidence. Existing requirements ("Concurrent worktree prepares are serialized", budget derivation, timeout override) keep their behavior unchanged.

## Impact

- `tests/workspace-prepare-lock.test.mjs` — the "slow dependency setup" test: tagged setup events, release-stamp parsing, causal-ordering assertion replacing line 200.
- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` — one env-gated stamp statement at the lock boundary (after `await withLock(...)` resolves, before `finishWorkspace`); must not disturb the pinned source shape (`prepareWaitMs` derivation, `{ waitMs: prepareWaitMs }`, `finishWorkspace` outside the lock block).
- No product behavior change when the env var is unset; no public signature changes; no change to `merge-lock.mjs`, preflight, or the suite runner.
- Pre-existing and unrelated: the block-partition refactor (commit 5041aca); the ambient-PATH fixture flake owned by change `stabilize-flaky-worktree-tests-setup-sh-path`.