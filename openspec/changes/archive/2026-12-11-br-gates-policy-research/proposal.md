# Proposal

## Why

`br gate report` on br 0.7.6 rejects every gate name that is not covered by a
`workflow.gates` rule ("no configured transition from open requires gate X; add a
workflow.gates rule"). pi-agile has no `.beads/policy.yaml` — its `.beads/config.yaml`
carries only `issue_prefix` — so the agile-focus campaign cannot record machine-checkable
gate verdicts (br issue `pi-agile-phnm`, protocol point 3). The exact schema must be
established from authoritative sources and proven on a scratch database before any policy
file is proposed for installation.

## What Changes

Research/verification-only change: no product code, no behavior change in the repository.

- Document the exact `.beads/policy.yaml` schema for `workflow.gates` as implemented by the
  installed br 0.7.6. Probes: `br gate --help`, `br gate report --help`, `br config schema`,
  `br robot-docs guide`, `br capabilities`, upstream `Dicklesworthstone/beads_rust` v0.7.6
  sources (`src/close_policy.rs`, `src/cli/commands/gate.rs`), and — only if those prove
  insufficient — a strings probe on the br binary.
- Produce a DRAFT `policy.yaml` for pi-agile enabling the transitions
  open→(plan-pass/blocked), open/in_progress→(gate-pass/fail), in_progress→(review-pass/fail),
  gate-pass→merged, merged→closed with named gates. The draft stays in the report and in the
  scratch workspace; it is NOT installed into any real `.beads/`.
- Prove the draft on a DISPOSABLE issue in a SCRATCH br database under `D:/tmp/phnm-scratch`
  (throwaway `br init` workspace, NOT `pi-agile/.beads`): create a test issue, run
  `br gate report` with each gate name, and capture full roundtrip output for success AND
  failure cases (`br gate report` / `br gate list` transcripts with exit codes).
- Write findings to `docs/plans/taskflow-pilot/br-gates-policy-research.md`: schema, draft
  policy.yaml content, proof transcripts, and the constraint check that
  `no_automatic_git_operations` guarantees hold (policy.yaml is passive config read at
  transition time; br performs no git ops).

Preservation rules (from the task text): `pi-agile/.beads/` is NOT modified — neither the
main checkout nor this worktree; only the scratch DB and the single report file are
created. No commit, no push, no `br close`.

## Capabilities

### New Capabilities
- `br-gates-policy`: policy-file-driven gate verdicts for the br issue lifecycle — which
  named gates guard which `from -> to` transitions, how verdicts are recorded and read
  back, and the guarantee that this configuration stays passive (no automatic git
  operations).

### Modified Capabilities
- None — `openspec/specs/` is currently empty (verified with `ls openspec/specs`).

## Impact

- New file: `docs/plans/taskflow-pilot/br-gates-policy-research.md` (the only repo file this
  change adds besides its own OpenSpec artifacts).
- Scratch artifacts outside the repository: `D:/tmp/phnm-scratch/` (disposable beads
  workspace).
- No product code, no test fixtures, no flow definitions touched; the full gate
  `node --test tests/agile-focus-worktree-contract.test.mjs` must stay green unchanged.
- Downstream (separate, consensus-gated change, not this one): installing the accepted
  draft into `pi-agile/.beads/policy.yaml`. Issue `pi-agile-phnm` is labelled
  `consensus-pending`, so installation waits for the agreed protocol-change verdict.

## Owner decisions (verbatim)

- change `agile-focus` itself; no separate flow; no human approval phase; planner and
  reviewer agreement on the OpenSpec change is authoritative; preserve the six phases;
  no commit, push or close; task-specific path and preservation decisions come only from
  ``.