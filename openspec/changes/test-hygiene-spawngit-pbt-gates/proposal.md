# Proposal

## Why

The r10 audit (C-1..C-4) found that this repo's own test gate proves less than it appears to: the
spawnGit hardening shipped in d029de4 (absolute git.exe resolve + bounded retry on
ENOENT/ETIMEDOUT/EAGAIN/EBUSY/EMFILE/ENFILE) has zero test coverage, so reverting it to bare
`git` spawn keeps the suite green; the suite-env property's key generator (`^[A-Z_]{1,8}$`) can
never draw a real env name (all strip-pattern names exceed 8 chars), leaving its strip branches
dead and a stripping mutant alive; the scoped-paths property's forbidden-bucket correlation can
never be falsified by its generator (`.taskflow-mvp` is 13 chars vs the 12-char segment cap); and
the two slowest unit-gate files (agile-focus-worktree-apply 71s, preflight-worktree 53s) flake
under concurrency-4 load. A gate that greens unchecked behavior teaches the operator to ignore it.

## What Changes

- Add a spawnGit regression pin test (new file under `tests/`, auto-included by the
  `tests/*.test.mjs` glob): runs the real `spawnGit` with PATH stripped of git and fails if
  spawnGit regresses to bare PATH-based spawn; proven red on revert of d029de4.
- Fix the suite-env property generator in `tests/mvp-lib.pbt.test.mjs` to draw real
  leaf-prefixed names (TF_MVP_*/TASKFLOW_*/PI_TASKFLOW_* + random suffix), lock-handshake keys,
  runner-marker keys, and benign non-matching names, so every branch of the property executes.
- Make the scoped-paths property's forbidden-branch correlation non-vacuous: extend its generator
  to draw PIPELINE_FORBIDDEN-prefixed paths (preferred) or drop the correlation assertion with a
  recorded justification — decided during implementation via a mutation probe, not now.
- Split `tests/agile-focus-worktree-apply.test.mjs` and `tests/preflight-worktree.test.mjs` into
  per-file parts under a 30 s standalone budget, or move them to a slower gate tier — chosen
  during implementation from measured timings. Either way, no test may be silently dropped.
- No product-code behavior change. `package.json` gate globs and `stryker.conf.json` commandRunner
  are touched only if the chosen C-4 option or a property relocation requires it.

## Capabilities

### New Capabilities
- `test-suite-hygiene`: contract that the pipeline's own test gate proves what it claims —
  hardened boundaries pinned by tests that fail on regression, property assertions falsifiable by
  their generators, unit-gate files bounded in runtime, and no silent coverage loss.

### Modified Capabilities

(none — no existing capability's requirements change)

## Impact

- Test tree: one new pin file; edits to `tests/mvp-lib.pbt.test.mjs`; split/move of the two named
  slow files (test counts recorded before/after, never decreased).
- Conditional config: `package.json` (only if a moved tier needs a glob change) and
  `stryker.conf.json` commandRunner (only if a property moves out of the two PBT files it names).
- Untouched: `docs/plans/taskflow-pilot/mvp/scripts/**` product code, mutation thresholds
  (break 80), release gates. The mutation score is a gate: it must not decrease.