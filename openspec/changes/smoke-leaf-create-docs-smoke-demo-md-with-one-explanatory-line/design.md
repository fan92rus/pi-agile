# Design

## Context

See proposal.md — Why. Current state at HEAD `f277457` (all verified this round): `docs/` exists; `docs/smoke-demo.md` absent; `grep -rn smoke-demo tests/` → 0 matches; `openspec list --specs` → "No specs found."; gate script `npm run test:unit` = `node --test --test-concurrency=4 "tests/!(pi-rpc-*).test.mjs"` (package.json); br issue `pi-agile-0y1w.1` open (P3, title verbatim-equal to the requirement source, parent epic `pi-agile-0y1w`); task 6.3 anchor at `openspec/changes/agile-focus-worktree/tasks.md` line 67; flow `docs/plans/taskflow-pilot/agile-focus.json` has exactly six phases: plan-author, plan-review, work-author, work-gates, work-review, final. The prior round's change directory is absent from this worktree (not archived); this round recreates it via `openspec new change`, and the slug derivation reproduces the same slug, so no duplicate change exists. Gate state verified this round: `npm run test:unit` → exit 1, `# tests 793`, `# pass 792`, `# fail 1`; the single failure is `tests/vendor-taskflow.test.mjs` "--check fails loudly when vendor/ is stale, and passes on the committed tarballs" (stale `vendor/*.tgz` vs the fork) — pre-existing and independent of this change.

## Goals / Non-Goals

**Goals:**

- One deterministic file with a byte-exact content contract.
- A targeted check that is green on the exact content and red on every mutation class (proven, not assumed).
- Keep the six-phase flow and engine-owned merge/close untouched.

**Non-Goals:**

- No product code, test, engine or flow changes; artifacts are verification-only.
- No commit/push/close by the flow (owner decision: engine/orchestrator owns them).
- No human approval phase (planner+reviewer agreement on the change is authoritative).

## Decisions

1. **Contract line** (script-verified with Python, not estimated): `This file is a demo artifact of the campaign smoke run (task 6.3).` — 66 chars; file = line + one trailing `\n` = 67 bytes. The check compares the whole file by exact equality, pinning content and trailing newline. Alternative considered: "file contains the line" — rejected because it passes two-line and no-newline mutations.
2. **Targeted check** — a node one-liner run from the repo root: read `docs/smoke-demo.md`, compare against the contract string including `\n`, exit 1 on mismatch. Mutation-proof verified in a throwaway dir (`D:/tmp/planner-smoke-targeted`): exact → 0; two-line → 1; wrong content → 1; missing trailing newline → 1; missing file → 1 (throws).
3. **Capability `smoke-demo-artifact`** introduced as a new spec capability (no specs exist yet); the delta stays verification-only — the requirement IS the content contract plus check behavior, with no implementation details.
4. **Merge/close ownership** — the `focus-merge` merge and `br close pi-agile-0y1w.1 --comment ...` are engine/orchestrator actions with evidence bound to task 6.3 (`status: merged`, leaf merge commit, `brClosed: true`); this change adds no flow logic and preserves the six phases.
5. **Gate precondition (blocker fix, option (a) of the review blocker)** — `npm run test:unit` is red on the current tree for a pre-existing reason (stale `vendor/*.tgz`; verified: exit 1, 793 tests / 792 pass / 1 fail). The plan adds an owner-run precondition before work-author — exact command `node scripts/vendor-taskflow.mjs` (npm alias `npm run vendor`) from the worktree root, then re-run the gate to exit 0 — so acceptance A3 stays strictly green. Alternative considered: rewording A3 to admit the documented pre-existing red — rejected because it weakens the gate signal, against the project rule that stale `vendor/` is a red gate and that a gate which reds for unrelated reasons trains the operator to ignore it.

## Risks / Trade-offs

- [Prior-round change dir vanished from this worktree] → recreated via `openspec new change` this round; identical slug derivation prevents a duplicate change.
- [Trailing-newline ambiguity] → pinned by byte-exact equality and the mutation test above.
- [Gate is red before the leaf runs (pre-existing vendor staleness)] → owner-run precondition before work-author re-vendors (`node scripts/vendor-taskflow.mjs`) and the gate must be re-verified green (exit 0) before the worker starts; 0 test references to `smoke-demo` mean the leaf itself cannot affect the suite.
- [Re-vendor leaves `vendor/*.tgz` dirty in the worktree] → the leaf's change set stays exactly `docs/smoke-demo.md`; committing the re-vendored tarballs is a separate owner/orchestrator decision outside this change (the flow does no commit/push/close).