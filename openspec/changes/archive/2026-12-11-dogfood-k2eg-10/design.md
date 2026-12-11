# Design

## Context

See proposal.md — Why. Facts verified in this worktree before authoring: branch `tf-focus/pi-agile-6rkv`; HEAD `1af9f42` ("chore(br): file disposable dogfood issue"); disposable br issue `pi-agile-6rkv` ("Dogfood k2eg.10 worktree merge evidence note", open, P4, source repo pi-agile); the pinned nine-phase builder is `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (`buildAgileFocusWorktreeDef`, companion `agile-focus.json`); the unit gate script `test:unit` is `node --test --test-concurrency=4 "tests/!(pi-rpc-*).test.mjs"`; no existing test references the dogfood note, so the gate does not depend on the doc's content.

## Goals / Non-Goals

**Goals:**
- Produce the evidence note and OpenSpec artifacts with a machine-checkable contract: file exists, <= 20 lines, three required statements, scope-limited diff, green gate, green strict validation.
- Keep the change verification-only: no product code is written by the planner or required by the gate.

**Non-Goals:**
- No change to the base `agile-focus` flow or to the pinned nine-phase builder; no other br leaves, peer worktrees, or ReLampa.
- No commit, push, or br close inside the nested flow; the outer phases own those.

## Prior-review owner decisions (verbatim)

- "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close"
- Task-specific path and preservation decisions come only from: "Disposable dogfood for the adopted nine-phase agile-focus-worktree path. Do not commit, push or close br inside the nested flow — the outer phases do that. Keep the worktree edit small: one new doc plus the OpenSpec change artifacts for dogfood-k2eg-10. Run npm run test:unit with a 600 s timeout. Use only the pinned nine-phase builder; do not touch the base agile-focus flow, other br leaves, peer worktrees or ReLampa. Model vllm-router/qwen4-35b-a3b."

## Decisions

1. **Verification-only change.** The task's file list is one new doc plus this change's artifacts; no call site or gate requirement needs product code. Alternative considered: none — a product edit would violate the acceptance scope.
2. **Capability name `taskflow-pilot-evidence`.** A durable behavior (per-run evidence notes) rather than the work of this change; `openspec list --specs` returned an empty inventory, so there is no existing path to reuse.
3. **Note format.** Plain Markdown, <= 20 lines, three required statements (isolated-worktree processing of the disposable issue, passing full unit gate, two-parent merge commit). Machine checks: existence, `wc -l` <= 20, keyword grep for the three statements.
4. **Slug derivation.** `dogfood-k2eg-10` lowercased, every run outside `[a-z0-9]` replaced with `-`, leading/trailing `-` trimmed -> `dogfood-k2eg-10`. No existing change matches this task (the two listed changes belong to other tasks), so `openspec new change dogfood-k2eg-10 --schema spec-driven --json` created it. The OpenSpec root already existed in the worktree (`openspec list --json` resolved root by nearest), so no `openspec init` was run.
5. **Gate.** `npm run test:unit` with a 600 s timeout; baseline measured green at HEAD `1af9f42`: 784 pass, 0 fail, exit 0, 172.8 s.

## Risks / Trade-offs

- [Note drifts past 20 lines during implementation] -> machine check in task 2.1 (`wc -l` <= 20) plus content grep.
- [Nested flow commits or closes br by accident] -> outer phases own commit/push/br-close; task 2.4 checks HEAD unchanged and diff scope.
- [Edit widens beyond the allowed paths] -> `git status --porcelain` limited to the note and `openspec/changes/dogfood-k2eg-10/`.