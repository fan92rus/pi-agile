# Proposal

## Why

The k2eg.10 dogfood run exercises the adopted nine-phase `agile-focus-worktree` path end-to-end on a disposable br issue (`pi-agile-6rkv`) inside the isolated worktree `dogfood-k2eg.10`. The pilot keeps a durable record of what such a run proved: that a disposable br issue was processed in an isolated worktree, that the full unit gate passed there, and that the result landed via a two-parent merge commit. Without the note, the run's evidence exists only in transient run logs.

## What Changes

- Add `docs/plans/taskflow-pilot/dogfood-k2eg-10.md`: a short note (<= 20 lines) stating the three facts above for the k2eg.10 run.
- Add the OpenSpec change artifacts for slug `dogfood-k2eg-10` (this change).
- No product-code change: this is a verification-only change. The planner does not write product code; the note is authored by the implementation phase of this change.

## Capabilities

### New Capabilities
- `taskflow-pilot-evidence`: the taskflow pilot keeps per-run merge-evidence notes under `docs/plans/taskflow-pilot/` that record how a disposable leaf was processed in an isolated worktree, which gate proved it, and how it merged.

### Modified Capabilities
<!-- none: no existing capability requirements change; `openspec list --specs` shows an empty inventory -->

## Impact

- Docs only: one new file under `docs/plans/taskflow-pilot/` plus this change's artifacts under `openspec/changes/dogfood-k2eg-10/`. No runtime code, no test changes, no builder changes.
- Full unit gate `npm run test:unit` must stay green; baseline measured at HEAD `1af9f42` in this worktree: 784 pass, 0 fail, exit 0, ~173 s.
- Preservation: the nested flow must not commit, push, or close br — the outer phases do that. The base `agile-focus` flow, other br leaves, peer worktrees, and ReLampa are untouched; only the pinned nine-phase builder is used, model pin `vllm-router/qwen4-35b-a3b`.