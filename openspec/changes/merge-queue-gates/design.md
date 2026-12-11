# Design

## Context

See proposal.md — Why. Current state (verified against the tree at plan time):

- `phase-runner.mjs` wraps every phase named in `BASE_REPO_PHASES = new Set(['preflight', 'merge-gate', 'merge', 'focus-merge', 'post-merge-gate', 'br-owner', 'br-export', 'cleanup'])` in `withLock(process.env.TF_MVP_MERGE_LOCK, ...)` when the variable is set. The def binds `TF_MVP_MERGE_LOCK` on `focus-merge`, `post-merge-gate`, `br-owner`, `br-export` and `cleanup`.
- `post-merge-gate.mjs` verifies cwd == repo, the worktree-cwd refusal, the `merge-commit.txt` handoff, the SHA shape, `HEAD == handoff SHA`, then ALWAYS runs `TF_MVP_GATE_COMMAND` through `parseCommand` + `suiteEnv`, writes `post-merge-gate.log`/`post-merge-gate.json` (`status: "ok"`), and prints `POST-MERGE GATE OK <sha>`.
- `focus-merge.mjs` requires `<worktree>/.taskflow-mvp/base-sha.txt` (stamped by workspace prepare via `preflight.mjs` `prepareWorkspace`) and fails `base-moved` if master moved after the decision; it always writes `merge-commit.txt` with the post-merge HEAD. When the leaf carries no new commits, `git merge --no-ff` reports "Already up to date" and master does not move — the handoff SHA then equals the base SHA.
- `br-owner.mjs` performs read-only git shape checks (commit identity, two-parent shape, ancestor of HEAD) and closes through `lib/br-boundary.mjs` `runBr`; br serializes its own writes with its storage write-lock.
- Only one external parser of the `BASE_REPO_PHASES` literal exists: `tests/agile-focus-worktree-apply.test.mjs` (line 62-67), whose loop asserts `br-owner` IS locked. The mandated phase-runner change turns that assertion red, so that file joins the field by call graph.
- `tests/agile-focus-worktree-docs.test.mjs` pins strings in `docs/plans/taskflow-pilot/agile-focus-worktree.md` (phase chain, one arg-list block, `TF_MVP_PUSH=0/1`, `TF_MVP_KEEP_WORKTREE=1`, `60000`, no `D:/tmp`, no stale scope statement); the doc edit must preserve them.
- The named full gate is `node --test tests/agile-focus-worktree-contract.test.mjs` (13 tests at baseline).

**Scope note:** the planner session authors only the OpenSpec artifacts (this change directory); it does not write product code. Implementation happens downstream per `tasks.md`.

## Goals / Non-Goals

**Goals:**

- New invariant: **full gate on the merged master SHA, once per moved-main** — zero gate runs when the merge did not move main, exactly one gated run (bounded retries) when it did.
- `br-owner` out of the repository merge lock, on br's own storage write-lock, read-only git checks unchanged.
- Pipeline stays toolchain-agnostic: `TF_MVP_GATE_COMMAND` is the only gate-command source.
- Def builder, saved def, taskflow fork and `vendor/` untouched; no new def-level env binding.

**Non-Goals:**

- No cross-run dedupe store of gated SHAs (see Decision 5).
- No change to `merge-lock.mjs` defaults (pinned by the existing `isolated-focus-runs` requirement "Shared lock defaults stay unchanged for the other callers").
- No change to `br-owner.mjs`, `focus-merge.mjs`, `report.mjs` (report does not read `post-merge-gate.json`; verified), the campaign builder, or `agile-focus.json`.

## Decisions

1. **Moved-main detection compares the two existing artifacts.** `post-merge-gate.mjs` reads `<worktree>/.taskflow-mvp/base-sha.txt` (prepare-time stamp) and the existing `merge-commit.txt` handoff. Moved-main ⟺ handoff SHA ≠ base SHA (both non-empty). Alternative considered: parsing `git merge` output or counting parents — rejected; both files already exist on every real run (focus-merge requires base-sha.txt) and need no new artifact. Missing/empty base-sha.txt is treated as moved-main (fail-safe: the gate is never skipped without positive evidence), which also preserves behavior for direct callers that lack the stamp.
2. **Skip path.** When handoff SHA == base SHA: write `post-merge-gate.json` = `{...stamp, status: "skipped", sha, reason: "main-not-moved", cwd}`, print `POST-MERGE GATE SKIPPED <sha> (main-not-moved)`, exit 0. The gate command runs zero times and no gate lock is acquired. The existing precondition order is unchanged (cwd checks, handoff presence, SHA shape, `HEAD == sha` all run before the skip decision), so the apply test's worktree-cwd refusal and HEAD-drift failures keep their exact messages.
3. **Separate gate lock, derived — no new env surface.** Moved-main runs wrap the gate execution in `withLock(<repo>/.git/tf-agile-focus-worktree-gate.lock, ...)` imported from `merge-lock.mjs` (reuse; same stale-eviction and wait semantics, default 5-minute budget unchanged). The path is derived from `TF_MVP_REPO` so the def builder and saved def stay untouched. It is separate from the merge lock so gate runs serialize on a named resource independent of the merge lock's lifecycle (direct invocations without `TF_MVP_MERGE_LOCK`, tests, future flows). Nesting order is merge lock (phase-runner) → gate lock (script), consistent everywhere, so no deadlock; `post-merge-gate` stays in `BASE_REPO_PHASES` (the task text removes only `br-owner`), which keeps the apply test's "another leaf cannot merge while the post-merge gate holds the lock" scenario true.
4. **Bounded retries: `GATE_MAX_ATTEMPTS = 3` (1 initial + 2 retries), a named constant, no env override.** Only the gate-command spawn is retried on non-zero exit; precondition failures (cwd mismatch, missing handoff, HEAD drift, lock timeout) fail immediately without retry — they are contract violations, not transient faults. The log accumulates per attempt with an attempt header; the final failure keeps the exact existing message `gate command failed (<status>)` plus the failing-test lines and log path (the apply test pins that format); success output/artifact shapes are unchanged. Deterministic red gates consume the cap before failing — accepted bounded waste, mitigated by the cap of 3 and the per-attempt log.
5. **"Once per moved-main" is a per-run invariant, not a cross-run dedupe store.** Each moved-main merge is gated exactly once by its own run against its own merged SHA; the retry loop retries the SAME SHA within one run; the gate lock serializes concurrent gate runs per repository. A persistent "already gated SHAs" store was rejected as speculative scaffolding: distinct `--no-ff` merge commits carry distinct committer timestamps, so two runs cannot legitimately hand off the same SHA, and phase retries re-run the script in a fresh process where the skip path already covers the no-op case. Flagged here so the reviewer can challenge the interpretation.
6. **br-owner out of the lock.** Remove `'br-owner'` from `BASE_REPO_PHASES` with a comment naming br's own storage write-lock as the serialization for br writes and noting the read-only git checks stay. `br-owner.mjs` is not edited. The def's br-owner phase keeps its now-inert `TF_MVP_MERGE_LOCK` binding deliberately: the builder and the saved def stay byte-stable (the task forbids touching the saved def), and phase-runner simply ignores the binding for this phase.
7. **Toolchain-agnostic pipeline.** No npm/yarn/pnpm literals anywhere in `phase-runner.mjs` or `post-merge-gate.mjs`; the gate command arrives only via `TF_MVP_GATE_COMMAND` through the existing `parseCommand`. The contract test pins the absence (source scan) so the invariant cannot regress silently. `node:` builtin imports are runtime imports, not toolchain selection.
8. **Test strategy.** The contract test (the named full gate) gains one behavior test built on a throwaway git fixture with a counting gate command: not-moved → 0 gate runs + `status: "skipped"` artifact + SKIPPED line; moved → exactly 1 gate run + `POST-MERGE GATE OK <sha>` + `status: "ok"`; red → exit 1, `gate command failed (3)`, exactly 3 attempts. The existing lock-set pin moves into the apply test (the only external parser of the literal) as: locked set = preflight, merge-gate, merge, focus-merge, post-merge-gate, br-export, cleanup, with an explicit `br-owner`-absent assertion. Contract-test count goes 13 → 14; the live `worktree-launch-recipe` spec's fixed-13 scenario is updated by this change's delta.
9. **Doc wording.** The launch recipe gains: the launcher selects the fast, deterministic gate subset for the target repo's ecosystem (the existing `npm run test:unit` example stays as THIS repo's example), the pipeline is toolchain-agnostic, and one sentence stating the new gate invariant. Every docs-test-pinned string is preserved; `skills/agile-solve/SKILL.md` and `docs/CAMPAIGN.md` are not edited (they pin only the phase chain, which does not change).

## Risks / Trade-offs

- [Deterministic red gates now cost 3 attempts instead of 1] → cap of 3, per-attempt log keeps every attempt's output; the failure message and exit semantics are unchanged.
- [A second lock resource per repo] → repo-scoped under `.git`, reuses merge-lock stale eviction; a waiter's timeout message names the gate lock path.
- [Skip hides the gate signal for no-op merges] → skip requires positive evidence (handoff == non-empty base SHA) and writes a durable `skipped` artifact; the tree is provably unchanged from the base the focus cycle already gated.
- [Inert `TF_MVP_MERGE_LOCK` binding on br-owner may confuse readers] → phase-runner comment + this design note; the binding is def-level and ignored for this phase.
- [Field widened beyond the four named files] → `tests/agile-focus-worktree-apply.test.mjs` is required by call graph: its assertion literally enumerates `br-owner` as a locked phase and would go red; it is the only external parser of the literal (verified repo-wide).
- [Gate lock contention is rare under the def (merge lock already serializes)] → accepted: the gate lock's value is the named, merge-lock-independent resource for direct invocations and tests; no behavior regression results.

## Migration Plan

None — no data or saved-def migration. The saved `agile-focus-worktree` def stays valid: the builder is untouched, so the saved copy remains in sync. Rollback = revert the five field files (phase-runner, post-merge-gate, contract test, apply test, reference doc); no state to undo.

## Open Questions

None blocking. Decision 5's per-run interpretation of "once per moved-main" is the one judgment call; it is stated explicitly above so the review cycle can refute it.