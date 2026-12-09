# Design

## Context

See `proposal.md` for motivation. `agile-focus` is a six-phase taskflow: `plan-author → plan-review → work-author → work-gates → work-review → final`. Author phases retain a session; reviewer phases are fresh. Blockers travel through a per-run blackboard with a per-issue file mirror. The flow never commits, pushes or closes an issue. The repository already provides `openspec validate --all --strict`, `openspec instructions <artifact> --json`, `taskflow save/verify` and `verifyTaskflow`; no Taskflow fork change is required.

## Goals / Non-Goals

**Goals:**

- Preserve all six phase ids, the reviewer JSON contract, `retry.max`, `session.key`, `shareContext` and the `work-gates` script.
- Give the work half a frozen, content-addressed spec that can be checked independently before and after implementation.
- Make the save/verify call site executable and keep derived copies out of hand edits.

**Non-Goals:**

- No separate flow, no human approval phase and no approval blocker.
- No amendment or checkbox changes under `openspec/changes/<slug>/` during implementation.
- No edits to `agile-focus-worktree`, the backup directory or another issue's blockers.
- No in-flow commit, push or issue close; no unit assertion of installed-skill equality.

## Decisions

1. **Six phases, rewritten prompts.** Alternative: add approval/resume phases. Rejected because the owner explicitly forbids a human gate and wants the base flow intact.
2. **Agent freeze is authoritative.** `plan-review` writes `openspec-freeze` and `freeze.json` on PASS with `{valid, slug, sha256, files, repo, recordedBy}`. On BLOCK it clears both to `valid:false`. Downstream phases cross-check this record against the reviewer's JSON output.
3. **Content SHA over every file in the change.** `openspec-freeze.mjs` hashes sorted POSIX-relative paths and raw bytes (`rel + NUL + byteLength + NUL + bytes`) with SHA-256. It rejects symlinks and non-kebab slugs and performs no writes. Alternative: hash only the four markdown artifacts; rejected because `.openspec.yaml` and any future delta file also belong to the frozen contract.
4. **No checkbox mutation.** `openspec instructions apply` may suggest ticking boxes, but the frozen SHA must remain byte-identical. Completion evidence lives in the worker report/blackboard and is mapped by `work-review`. This issue asks for no amendment.
5. **Save/verify owned by work-author.** The `taskflow` tool is added to `work-author.tools`; the prompt contains the two exact calls with the absolute source `defineFile` and `scope:"user"`. `work-review` verifies read-only with a local `verifyTaskflow` fallback and needs no `taskflow` tool.
6. **Release ownership.** `test:unit` pins only the source skill contract; installed/source equality is proven by the owner-run `release.ps1 -Sync -SkipTests` layer 4 after commit, because layer 1 requires a clean tree.

## Risks / Trade-offs

- Frozen SHA can be invalidated by a harmless edit to `tasks.md` → workers are explicitly forbidden from touching the change directory; reviewer checks diff and untracked paths.
- `taskflow` in a worker tool whitelist could drift from the saved copy → the prompt calls save first, then verify, and the reviewer compares saved/source JSON deeply.
- Integration tests spawn real `pi` processes → they run serially only after the other active run reaches a terminal state; it is never stopped.
- Installed copy can be stale until the owner syncs → documented as owner-run, not a in-flow unit assertion.

## Migration Plan

No data migration. Existing flows continue to work; `agile-focus` must be re-saved to user scope after its source JSON changes, and the installed skill is refreshed by `release.ps1 -Sync`. Existing runs are left untouched.

## Open Questions

None.
