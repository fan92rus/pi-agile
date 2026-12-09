# Proposal

## Why

`agile-focus` currently asks its planner for an arbitrary implementation plan, so the work half has no contract that can be checked byte-for-byte after implementation. The owner decided to fix the base flow itself (no separate flow) and to trust the agent freeze without a human approval gate. This change turns the six-phase focus run into an OpenSpec author/reviewer/freeze/apply cycle whose frozen artifacts are verifiable by every downstream phase. The L0IS implementation landed in commit `9c2e49c` but encoded this one issue into the generic flow; this continuation of the same change removes those hardcodes before release sync.

## What Changes

- `plan-author` explores the issue and repository, creates or updates an OpenSpec change with `proposal.md`, delta specs, `design.md` and `tasks.md`, runs strict validation and emits the change slug plus a content fingerprint; it writes no product code.
- `plan-review` independently validates strictly, checks requirement/scenario and owner-decision coverage, and records the frozen slug and SHA in the per-run blackboard and file mirror only on PASS.
- `work-author` consumes `openspec instructions apply`, implements only the frozen change, and is forbidden from writing under `openspec/changes/<slug>/` or ticking its checkboxes.
- `work-author` gains the `taskflow` tool so that saving the source flow to user scope and verifying it are executable calls inside the flow.
- `work-review` compares the freeze SHA before and after implementation, proves there is no frozen-artifact drift, independently reruns the full gate and strict validation, and maps every task to worker evidence.
- A deterministic, read-only helper computes and checks the content SHA of a change.
- The source skill documents the contract; installed copies remain derived through release sync. Regression tests pin the flow, helper, skill source and saved/source equality.
- The change slug is derived from `{args.issue}` or an explicit `openspecSlug` argument; `agile-focus-openspec-cycle` is only an example, never the slug every future run uses.
- The generic prompts and skill carry no issue-specific paths or prohibitions: no backup directory path, no `agile-focus-worktree` ban and no requirement to preserve another issue's artifacts. Such constraints enter only through `planSeed` for that issue.
- `freezeScript` and the source flow path used by `work-author`'s save call are supplied as arguments or derived from a repo-relative layout; no generic default embeds a machine-specific absolute path.

## Capabilities

### New Capabilities

- `agile-focus-spec-cycle`: Behavior of the `agile-focus` taskflow when it authors, freezes, consumes and verifies an OpenSpec change for one br issue.

### Modified Capabilities

- None.

## Impact

- `docs/plans/taskflow-pilot/agile-focus.json` (all four OpenSpec-aware prompts, `args.freezeScript`, `args.openspecSlug`, `args.flowSource`, work-phase tool whitelist, final summary).
- Read-only `docs/plans/taskflow-pilot/openspec-freeze.mjs`; `tests/agile-focus-openspec.test.mjs` gains slug-derivation, no-hardcode and portability coverage, including two different issue ids.
- `skills/agile-solve/SKILL.md` (source documentation only).
- `openspec/changes/agile-focus-openspec-cycle/*` (this change's own planning artifacts).
- Derived copies: saved user-scope flow via `taskflow` save, installed skill via owner-run `release.ps1 -Sync`. The previous issue's `FOCUS-L0IS-SUMMARY.md`, the running `agile-focus-worktree` change, the backup directory and run artifacts are read-only.
