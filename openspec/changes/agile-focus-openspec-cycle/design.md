# Design

## Context

See `proposal.md` for motivation. `agile-focus` is a six-phase taskflow: `plan-author → plan-review → work-author → work-gates → work-review → final`. Author phases retain a session; reviewer phases are fresh. Blockers travel through a per-run blackboard with a per-issue file mirror. The flow never commits, pushes or closes an issue. The repository already provides `openspec validate --all --strict`, `openspec instructions <artifact> --json`, `taskflow save/verify` and `verifyTaskflow`; no Taskflow fork change is required.

## Owner decisions (verbatim)

> change `agile-focus` itself; no separate flow; no human approval phase; agent freeze is authoritative; preserve the six phases; do not touch the backup or running-flow artifacts; no commit, push or close

These decisions cover this continuation as well: only the generic flow is generalized, no separate flow is added, and the OpenSpec author/reviewer/worker contract from the L0IS issue stays intact.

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
- No issue-specific path, prohibition or artifact-preservation rule in the generic prompts, saved flow, skill or tests; such rules belong in `planSeed` for that issue.

## Decisions

1. **Six phases, rewritten prompts.** Alternative: add approval/resume phases. Rejected because the owner explicitly forbids a human gate and wants the base flow intact. The phase ids, tools whitelist, `retry.max`, `session.key`, `shareContext` and the `work-gates` script stay unchanged.
2. **Agent freeze is authoritative.** `plan-review` writes `openspec-freeze` and `freeze.json` on PASS with `{valid, slug, sha256, files, repo, recordedBy}`. On BLOCK it clears both to `valid:false`. Downstream phases cross-check this record against the reviewer's JSON output.
3. **Content SHA over every file in the change.** `openspec-freeze.mjs` hashes sorted POSIX-relative paths and raw bytes (`rel + NUL + byteLength + NUL + bytes`) with SHA-256. It rejects symlinks and non-kebab slugs and performs no writes. The SHA plus the recorded file list is the freeze baseline; on a continuation the planner's own uncommitted edits precede that baseline. The helper's git-derived `drift` list is informational, not a blocker by itself. Alternative: hash only the four markdown artifacts; rejected because `.openspec.yaml` and any future delta file also belong to the frozen contract.
4. **No checkbox mutation.** `openspec instructions apply` may suggest ticking boxes, but the frozen SHA must remain byte-identical. Completion evidence lives in the worker report/blackboard and is mapped by `work-review`. This issue asks for no amendment.
5. **Save/verify owned by work-author, with a portable source path.** The `taskflow` tool stays in `work-author.tools`; the prompt contains the two exact calls, with `defineFile` taken from an explicit `flowSource` argument (or a documented repo-relative source path) and `scope:"user"`. No machine-specific `D:/Documents/Repositories/pi-agile` literal remains in the generic prompt or its test. `work-review` verifies read-only with a local `verifyTaskflow` fallback and needs no `taskflow` tool.
6. **Release ownership.** `test:unit` pins only the source skill contract; installed/source equality is proven by the owner-run `release.ps1 -Sync -SkipTests` layer 4 after commit, because layer 1 requires a clean tree.
7. **Issue-derived slug.** `<slug>` is `{args.openspecSlug}` when supplied; otherwise it is `{args.issue}` lowercased with every run outside `[a-z0-9]` replaced by `-`, trimmed at the ends. The planner must not reuse a fixed slug; `agile-focus-openspec-cycle` appears only as an example of a previously frozen change. Continuation of an existing change for the same issue still wins over creating a second one. Alternative: a constant generic slug; rejected because two issues would then share one frozen spec.
8. **Portable helper and source arguments.** `freezeScript` has no default and must be supplied as an absolute path by the caller (a default derived from `issueCwd` plus a known repo-relative layout is the accepted alternative, but must not embed one machine's repo path). `flowSource` likewise names the source `agile-focus.json`. Source flow, saved flow, skill and tests state this same contract.
9. **Issue-specific constraints come from `planSeed`.** The generic prompts do not mention the backup directory, `agile-focus-worktree/**` or another issue's artifacts. A run that needs those constraints carries them in `planSeed`; the owner seed for this continuation does exactly that.

## Risks / Trade-offs

- Frozen SHA can be invalidated by a harmless edit to `tasks.md` → workers are explicitly forbidden from touching the change directory; reviewer checks SHA and file set against the freeze, and treats git diff/status against HEAD as informational for the planner's pre-freeze edits.
- `taskflow` in a worker tool whitelist could drift from the saved copy → the prompt calls save first, then verify, and the reviewer compares saved/source JSON deeply.
- Integration tests spawn real `pi` processes → they run serially only after the other active run reaches a terminal state; it is never stopped.
- Installed copy can be stale until the owner syncs → documented as owner-run, not a in-flow unit assertion.
- Missing `freezeScript` or `flowSource` argument → the generic flow fails at interpolation/goal setup instead of silently using another machine's path; the test asserts absent machine-specific defaults.
- `openspecSlug` override collides with an existing change → the planner continues only a change belonging to this issue and otherwise uses the derived slug; the test proves two issue ids derive two slugs.

## Migration Plan

No data migration. Existing saved flows need new `freezeScript` and `flowSource` arguments after the source JSON changes; `agile-focus` must be re-saved to user scope, and the installed skill is refreshed by owner-run `release.ps1 -Sync`. Existing runs and other issues' changes are left untouched.

## Open Questions

None.
