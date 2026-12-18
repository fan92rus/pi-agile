# Tasks: focus-direct-launch

## 1. Prompts (source of truth: docs/plans/taskflow-pilot/agile-focus.json)

- [x] 1.1 Rewrite the worktree-assumption sentences in plan-author, plan-review, work-author,
      work-review to mode-neutral workspace sentences; keep ONE shared no-commit sentence naming
      both landing steps (campaign merge stage / owner verdict). Do not touch the worktree
      wrapper or campaign prompt texts. Update the prompt pins in tests/agile-focus-* in the
      same increment.
- [x] 1.2 Regenerate the saved user-scope copy through the save mechanism (never hand-edit);
      the source-vs-saved drift pin must be green.

## 2. Launch entry

- [x] 2.1 Add the `agile_focus` tool: schema in extensions/pi-agile/index.ts as a flat
      `Type.Object` (docs-drift extraction shape), handler module assembling args (issueCwd,
      flowSource, scriptCwd, blockerDir outside the target checkout in a siblings dir keyed by
      the repo name) and launching the saved flow detached HOSTED AT the target cwd (launch
      opts.cwd = target; run-state cwd = target); pins for the assembled args, the returned run
      id and the blockerDir path pin.
- [x] 2.2 Single-writer guard: refuse while a live run whose flow name starts with
      `agile-focus` or `agile-campaign-` exists for the same repo (liveness per existing probe
      semantics incl. freeze-zombie tie-breaker; repo scoping via run-state cwd with baked
      repoCwd fallback), naming the live run; pins for base-vs-base refusal, focus-vs-campaign
      refusal, and non-refusal for dead/foreign/other-repo runs.
- [x] 2.3 Hygiene warnings: dirty tree (names the consequence: work-review diff and owner
      landing include pre-existing changes) and missing `.taskflow-mvp` / `.pi/taskflows` ignore
      entries (names the cure) appear as notes; pin the warning text presence.

## 3. Docs and gates

- [x] 3.1 Register the tool and arguments in docs/CAMPAIGN.md and skills/agile-solve/SKILL.md
      (docs-drift pin whole-word; schema must be the flat Type.Object shape or its args slip
      past the pin silently).
- [x] 3.2 `openspec validate --all --strict --no-interactive` green; full `npm run test:unit`
      green; fresh reviewer verdict before commit.