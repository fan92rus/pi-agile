# Design

## Context

See proposal.md — Why. Current state: no incident record exists for the 2026-12-10 chain; `openspec/specs/` is empty; the in-progress change `agile-focus-worktree-docs` targets a different document (`agile-focus-worktree.md`) and is not this task. All seven incident facts and the five lessons are already verified by the caller and are cited as facts — no re-investigation. The gate test `tests/agile-focus-worktree-contract.test.mjs` (281 lines) imports `buildAgileFocusWorktreeDef` from `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (line 12) — the same builder the recovery used — and pins its contract; it contains no reference to the incident doc, so it functions purely as a regression gate.

## Goals / Non-Goals

**Goals:**

- One durable, dated record at the pinned path, structured as: incident chain (facts 1–7) → recovery procedure → verification runs → Lessons L1–L5.
- Machine-checkable acceptance: every verified fact reduces to a grep-able pinned token (run ids, branch, commit hashes, store paths, fork issue ids), so verification is `grep -q` per token plus the regression gate plus strict OpenSpec validation.
- Hard scope preservation: only the record file changes; every other path is read-only.

**Non-Goals:**

- No fix to the taskflow fork (gate advisory `taskflow-r0p`, loader robustness `taskflow-m54` are upstream-tracked; the record references them, does not patch them).
- No store edits, no def rebuild, no flow changes, no test changes.
- No commit, no push, no `br close` (owner decision, verbatim in proposal.md).

## Decisions

- **D1 — one Markdown record, not a directory of files.** The task names a single path (`docs/plans/taskflow-pilot/stale-def-incident-20261210.md`) and says "Do not touch any other file". Alternative (index + per-incident files) rejected: no other file may be created.
- **D2 — verification-only delta spec.** Docs-only change with no runtime behavior to specify; the spec pins presence of the file and the presence of the verified facts/lessons as greppable content requirements (each Requirement → Scenario with WHEN/THEN). Alternative (`skip_specs: true`) rejected: the task explicitly requires delta specs at `specs/<capability>/spec.md`, and the facts are checkable behavior of the document.
- **D3 — capability `taskflow-pilot-incident-records`.** Durable boundary (incident/lesson records for the taskflow pilot), not a task name; `openspec list --specs` shows no existing capability to modify, so it is ADDED. Alternative (reusing `worktree-launch-recipe`) rejected: that capability belongs to a different in-progress change and a different document.
- **D4 — gate is `node --test tests/agile-focus-worktree-contract.test.mjs`, run read-only.** Justified by call site: the test imports `buildAgileFocusWorktreeDef`/`buildWorktreeFocusDef` from `docs/plans/taskflow-pilot/agile-focus-worktree.ts` and asserts the nine-phase contract, arg table, strict-interpolation residue and verify behavior. Since this change touches none of those files, the gate proves the doc-only change broke nothing. Alternative (skip the gate because no code changes) rejected: the task mandates running it as the full gate.
- **D5 — scope enforcement by `git status --porcelain` allowlist.** The task's preservation rule ("Do not touch any other file") is checked mechanically: allowed paths = the record file + `openspec/changes/stale-def-incident-record/**`.
- **Owner decisions (verbatim, from the task assignment):** "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from ``." Applied here as: the flow-structure clauses describe the broader `agile-focus` program the record documents and impose no file edits from this change; "no commit, push or close" binds this change; the plan seed is empty, so path/preservation decisions come only from the task text.

## Risks / Trade-offs

- [Doc drift] The record is a dated snapshot; the flow contract may evolve later. → Mitigation: the record is explicitly dated (20261210) and the lessons are stated as general rules (L1–L5), not as current-state claims.
- [Token-grep brittleness] Grepping prose is fragile. → Mitigation: acceptance greps only exact pinned tokens (ids, hashes, paths), not sentences; wording is free.
- [`--all` validation includes other in-progress changes] `openspec validate --all` also validates pre-existing changes (`agile-focus-worktree`, `agile-focus-worktree-docs`, etc.); a red there is pre-existing, not caused by this change. → Mitigation: report both the `--all` result and the change-scoped `openspec validate stale-def-incident-record --strict --no-interactive --json` result separately.
- [Facts taken on faith] The caller states all facts are verified. → Accepted per task ("cite them as facts"); the record marks them as verified facts rather than re-deriving them.

## Migration Plan

Not applicable — additive documentation only. Rollback = delete `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` (and this change's artifacts).

## Open Questions

None — the task text fixes the path, the fact set, the lesson set, and the scope; no deferrable unknowns remain.