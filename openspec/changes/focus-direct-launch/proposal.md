# Proposal: focus-direct-launch

## Why

A single (non-parallel) task today needs either a campaign (`agile_run`, with worktree,
merge-agent and br phases that a one-issue iteration does not need) or a hand-assembled
launch of the saved `agile-focus` flow (`issueCwd`, `flowSource`, `scriptCwd`, `blockerDir`,
`gateCommand` wired by the caller, no single-writer guard). The owner directive of
2026-12-18: «давай сделаем запуск agile_focus так же как agile_run ... чтобы для задач
непаралельных можно было проще» — one-call launch for single tasks, prompts fixed where
they assume a worktree.

## What Changes

1. **New launch entry `agile_focus`** (tool in extensions/pi-agile): arguments `taskText`
   (required), `cwd` (default session cwd), `gateCommand` (default `npm run test:unit`),
   `planSeed`, `openspecSlug`. The entry assembles the remaining flow args (`issueCwd`,
   `flowSource`, `scriptCwd`, `blockerDir`), **hosts the run at the target cwd** (host launch
   option `cwd`, host.ts:172/242) so phases without an explicit `cwd` inherit the target
   checkout (runtime.ts:877), launches the saved `agile-focus` flow detached and returns its
   runId. `blockerDir` lands **outside** the target checkout, in a siblings directory keyed by
   the target repo name (campaign.ts:292 precedent: the blocker mirror lives beside the
   workspace, never inside it).
2. **Guards on the new entry.** Refuse the launch while another live run whose flow name starts
   with `agile-focus` or `agile-campaign-` exists for the same repo: liveness per the existing
   probe semantics (status running + signal-0 probe, EPERM counts alive, freeze-zombie predicate
   as tie-breaker), repo scoping via the run-state `cwd` field with the baked `repoCwd` arg as
   fallback for external-repo campaigns (taskflow-launch.ts:622). Warn, not refuse, on a dirty
   tree — naming the consequence (the work-review diff and the owner's landing would include
   pre-existing changes) — and on missing `.taskflow-mvp` / `.pi/taskflows` ignore entries in the
   target repo (direct launch has no br-export dirt guard).
3. **Prompt rewrite in the source `docs/plans/taskflow-pilot/agile-focus.json`** — the
   worktree-assumption sentences in plan-author, plan-review, work-author and work-review
   become mode-neutral workspace sentences (campaign leaf: isolated worktree; direct launch:
   the repository checkout). The saved user-scope copy is regenerated through the save
   mechanism; the existing source-vs-saved drift pin stays green.
4. **Docs.** `docs/CAMPAIGN.md` and `skills/agile-solve/SKILL.md` register the tool and its
   arguments (the docs-drift pin requires whole-word mentions in both).

## Architectural invariants (expensive to change)

- **Worker never commits.** Unchanged contract: landing is a separate step — the campaign merge
  stage for leaves, the owner's verdict for direct launches. The rewrite keeps ONE shared
  no-commit sentence naming both landing steps; no per-mode prompt variants.
- **The run is hosted at the target cwd.** Phases without an explicit `cwd` inherit the run cwd,
  so plan-review, work-review and the script phases resolve to the target checkout in direct
  launches exactly as the wrapper's `cwd` binding does in campaign mode.
- **The blocker mirror lives outside the target checkout**, in a siblings directory keyed by the
  target repo name (campaign.ts:292 invariant: focus must not mutate its own workspace through
  the mirror).
- **Artifact path stays `{issueCwd}/.taskflow-mvp/`** (gate-verdict pin); the launcher
  warns instead of relocating, because path pins and the worktree mode depend on it.
- **One base flow for both modes.** Campaign leaves keep consuming the same saved
  `agile-focus` flow via `use:`; no second flow copy is introduced, so every rewritten
  prompt must stay correct in worktree mode. The worktree wrapper and campaign prompt texts are
  NOT rewritten (their worktree sentences are true there).
- **Single writer per repo on the new entry**: the guard lands on `agile_focus` only; the
  `agile_taskflow`, wrapper and campaign launch paths stay unguarded in this change.
- **Gate contract unchanged**: in-round work-review owns the single full gate run;
  default `npm run test:unit`.

## Acceptance criteria

- `agile_focus` with `taskText` + `cwd` launches the saved flow hosted at that cwd (launch
  opts.cwd equals the target; run-state `cwd` equals the target) with the assembled args and
  returns a runId; `blockerDir` is outside the target checkout (path pin).
- The single-writer guard refuses base-vs-base and focus-vs-campaign collisions, naming the
  live run; an unrelated flow name or a dead run does not refuse.
- Dirty-tree and missing-ignore warnings appear in the launch result notes, naming the
  consequence and the cure.
- No phase task of the base flow asserts a worktree that a direct launch does not have
  (pins replaced in the same increment); the no-commit sentence is one shared sentence naming
  both landing steps; saved copy == source (existing drift pin green).
- `npm run test:unit` green; `openspec validate --all --strict` green; docs-drift pin green.

## Out of scope

- Removing or changing the worktree path; worker auto-commits; automatic `.gitignore`
  edits in the target repo; the fork heartbeat (pi-agile-ffxb); end-gate changes.
- Rewriting the worktree wrapper or campaign prompt texts: their worktree sentences are true
  in those modes and must not be touched.

## Impact

- extensions/pi-agile: new tool registration + launch module; extensions/pi-agile/index.ts.
- docs/plans/taskflow-pilot/agile-focus.json prompt rewrite + saved-copy regen.
- tests: new launch pins, prompt pins updated; docs-drift-pin corpus extended.
- docs/CAMPAIGN.md, skills/agile-solve/SKILL.md.