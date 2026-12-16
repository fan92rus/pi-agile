# Proposal

## Why

The se8c audit remainder (split from pi-agile-se8c so the merge.mjs family stays one writer) found six defects in the campaign pipeline that fail in the same direction: a guard or evidence path degrades silently instead of naming what is missing. The model-pin guard in `buildCampaignDef` swallows its own read/parse errors and passes models through unvalidated (F6); epic-land's no-evidence path logs an info line instead of a warning naming the missing artifacts (N1); cleanup's evidence export omits the worktree-gate artifacts the pre-merge gate writes (N2); the resume module carries a "resume must never weaken a gate" invariant no production path enforces (N3); epic-prepare spawns git with no timeout at all (N4); and the workspace-prepare lock budget carries an audited zero-margin finding that two already-merged fixes superseded (F5).

## What Changes

- **F6** — the model-pin guard in `extensions/pi-agile/campaign.ts` (`buildCampaignDef`) fails loud on its own errors: a missing or malformed `agile-focus.json` refuses the build with a diagnostic naming the pin source instead of passing `workModels`/`reviewerModel` through. Pinned by a test that a guard parse error does not pass models through.
- **N1** — `epic-land.mjs` no-evidence path emits a loud warning naming the missing artifacts (results dir scanned, expected run-scoped `post-merge-gate` artifact pattern, run id) and still proceeds; the landing is not stalled on an export failure. Pinned.
- **N2** — `cleanup.mjs` evidence export includes `worktree-gate.json` and `worktree-gate.log` (written by `worktree-gate.mjs` into the leaf worktree), under the same run-scoped names, byte-verification and absent-skip logging as the existing evidence list. Pinned.
- **N3** — the `lib/resume-plan.mjs` "resume must never weaken a gate" claim is removed or wired into the production resume path with a pin; dead comments are drift.
- **N4** — `epic-prepare.mjs` `run`/`runAllow` carry explicit bounded spawn timeouts (per-call git budget for ordinary calls; the worktree-add budget for the `worktree add` call so a legitimate long add is not killed), failing loudly with the timeout named. Pinned.
- **F5** — documentation only: a supersession note at the prepare-lock budget site in `workspace-prepare.mjs` citing 0kl5 (junction skip, commit `8085952`) and ljvj (merge-lock budget raise, commit `c1d44fe`) as the evidence that closed the cascade. The existing budget formula and its pins stay unchanged; the budget is NOT re-raised.

No flow-definition changes and no user-scope copy changes in this leaf. `merge.mjs` is out of scope (leaf A owns it).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `isolated-focus-runs`: six added requirements — model-pin guard fail-loud, epic-landing no-evidence loudness, worktree-gate evidence export, resume gate invariant wired-or-removed, epic-prepare bounded spawns, prepare-lock budget supersession note.

## Impact

- `extensions/pi-agile/campaign.ts` (F6 guard body; the launch path in `launch.ts` calls `buildCampaignDef`, so the refusal covers launches too).
- `docs/plans/taskflow-pilot/mvp/scripts/`: `epic-land.mjs` (N1), `cleanup.mjs` (N2), `lib/resume-plan.mjs` (N3), `epic-prepare.mjs` (N4), `workspace-prepare.mjs` (F5 comment only).
- Tests: `campaign-builder.test.mjs` (F6), `agile-focus-worktree-apply-evidence.test.mjs` (N1), `cleanup-blocked-leaf-export.test.mjs` (N2), resume/epic-prepare pins (N3/N4); `workspace-prepare-lock.test.mjs` budget pins must stay green (F5).
- Risk (accepted): F6 fail-loud on a missing pin source would refuse launches from any deployment that does not carry `docs/plans/taskflow-pilot/agile-focus.json`. The live install (`~/.pi/agent/git/github.com/fan92rus/pi-agile`) is a full clone and carries it (verified), so no live launch regresses; a partial-copy deployment would now surface the defect instead of silently passing models.