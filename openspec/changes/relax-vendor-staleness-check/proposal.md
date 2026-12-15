# Proposal

## Why

The vendor freshness gate refuses on commit **identity**: `scripts/vendor-taskflow.mjs` (stamp block, L118-136) reads
`packages/taskflow-core/dist/build-info.json`'s `gitCommit` and exits 1 whenever it differs from the fork's `HEAD`.
A `br` bookkeeping commit moves `HEAD` without changing one packed byte, so the campaign/release gate goes red for a
commit that cannot affect the artifact. Measured in the fork (`D:/Documents/Repositories/taskflow`):

- `5fea6ac chore(br): close taskflow-krt` — 8 files, **all** under `.beads/` (`.beads/issues.jsonl`, `.br_history/*`).
- `ec57961 fix(pi-taskflow): request a TUI render…` — `packages/pi-taskflow/src/detached-view.ts` + its test + `.beads/issues.jsonl`.

`scripts/release-check.mjs` L259-262 runs `vendor-taskflow.mjs --check` and keys off the exit status, so the spurious
refusal also reddens release layer 7. The check must ask *"did the content the build consumes change?"*, not *"is the
stamp equal to HEAD?"*. Note the literal reading of the ticket — hash the packed `dist` files at the stamped commit and
at `HEAD` — is not implementable: `dist/` is gitignored in the fork (`.gitignore:2`), so no historical `dist` content
exists in git. The executable equivalent is a **content comparison of the tracked fork inputs between the stamped commit
and HEAD** (net diff, so a reverted edit nets to no difference), keeping the existing per-file digest comparison of the
packed output as the other half of the contract.

## What Changes

- Replace the identity comparison in the pre-pack stamp gate with a range content decision: enumerate the fork paths
  whose content differs between the stamped commit and `HEAD`; refuse only when at least one of them can alter the
  content of a packed dist file. Bookkeeping-only ranges (initially `.beads/**`) pass; every other changed path is a
  build input, so the denylist default keeps drift loud for fork workspace/compiler configuration, build scripts and
  even the fork's root `README.md` (the fork build copies it into every package) — the digest layer cannot backstop
  those, because `--check` packs the *current* dist and compares it against tarballs packed from that same dist.
- Keep the loud-failure contract: code drift, an unresolvable/placeholder stamp, and a missing stamp keep refusing with
  the existing diagnostic shape; the `head.status === 0` guard (no stamp refusal when git cannot report HEAD) stays.
- Keep the digest layer untouched: fresh-pack vs committed-tarball per-file digests and the `package-lock.json`
  integrity check remain the authority on whether `vendor/` is stale.
- Add a pin that proves both directions on a synthetic fork: a bookkeeping-only range passes the gate, a
  code-changing range fails it.
- Update the two operator docs that state the old contract (`docs/RELEASE.md:49`, `docs/WORKSPACE.md:100`).

## Capabilities

### New Capabilities
- `vendor-staleness-gate`: the contract of the pre-pack decision that decides whether the fork's current state may be
  vendored — which fork changes count as build inputs, which are bookkeeping, what an unverifiable stamp does, and how
  the verdict is reported to callers. No existing spec covers it (`openspec list --specs` → 7 specs:
  agile-focus-spec-cycle, agile-run-orchestration, br-gates-policy, isolated-focus-runs, taskflow-pilot-evidence,
  taskflow-pilot-incident-records, worktree-launch-recipe; none about vendoring or release integrity).

### Modified Capabilities
<!-- none: no existing spec owns the vendor gate; verified via `openspec list --specs` and grep over openspec/specs -->

## Impact

- `scripts/vendor-taskflow.mjs` — the stamp block only (L118-136: `stampFile`, the `stamped !== headCommit` comparison,
  the two `console.error` refusals, `process.exit`). The dist-presence checks (L104-112), the pack loop, the digest
  comparison and the lock-integrity check are unchanged.
- `tests/vendor-taskflow.test.mjs` — new two-directional pin; the existing pins `a dist that was not rebuilt is refused
  before anything is packed` (regex `/dist was built from 0000000|not in the build/i`, L114) and
  `--check fails loudly when vendor/ is stale` must stay green unmodified.
- `docs/RELEASE.md:49` and `docs/WORKSPACE.md:100` — wording that today promises "refuses unless the stamp matches
  HEAD"; documentation only.
- Unchanged consumers: `scripts/release-check.mjs` (exit-status contract), `release.ps1`, the campaign pipeline.
- Untouched (owner do-not-touch): `vendor/*.tgz` tarballs, `.beads` history files, `extensions/pi-agile/index.ts`.
  Also out of scope: the fork itself and its `scripts/stamp-build-info.mjs --check`, which still enforces
  stamp == its own HEAD (informational: a different tool, a different gate).
- **Pre-existing red baseline (measured by the planner, deliberately not fixed here):** `npm run test:unit` at HEAD is
  852 pass / 1 fail / 2 skipped, and the single failure is unrelated to this change —
  `tests/agile-focus-work-review-artifact.test.mjs:26` *"work-review writes the verdict through the ctx surface, not
  native write"* asserts `!workReview.tools.includes('write')`, while commit `1481f4d` reverted
  `docs/plans/taskflow-pilot/agile-focus.json` to the native surface (`tools: [read, write, bash, ctx_read, ctx_write]`).
  Deterministic standalone; different field; resolving it is an owner decision about the agent tool surface. This change
  is therefore judged as *no new failure relative to that baseline*, and must not patch that pin to go green.