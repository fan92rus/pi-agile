# Tasks

## 1. OpenSpec artifacts for this change

- [ ] 1.1 Create `openspec/changes/agile-focus-openspec-cycle/` with `proposal.md`, `design.md`, `specs/agile-focus-spec-cycle/spec.md` and `tasks.md` from the `spec-driven` templates; verify with `openspec status --change agile-focus-openspec-cycle --json` reporting planning complete and `openspec validate --all --strict --no-interactive --json` exiting 0.
- [ ] 1.2 Freeze the artifacts by recording their slug and content SHA; verify that `openspec-freeze.mjs sha` prints the same SHA emitted by the planner.

## 2. Flow prompts and arguments

- [ ] 2.1 Add `args.freezeScript` with the absolute path to the helper and rewrite `plan-author` to author OpenSpec artifacts and emit the fingerprint; verify that the phase prompt contains `openspec new change`, all four artifact kinds and strict validation.
- [ ] 2.2 Rewrite `plan-review` to validate strictly, check coverage and write the freeze only on PASS; verify that the reviewer JSON contract and informational-field wording are unchanged.
- [ ] 2.3 Rewrite `work-author` to consume the frozen spec, forbid writes under the frozen change and whitelist `taskflow`; verify that the prompt contains both exact save/verify calls with `scope:"user"`.
- [ ] 2.4 Rewrite `work-review` to compare before/after SHA, prove no frozen drift, rerun both gates and map tasks to evidence; verify that it needs no `taskflow` tool.
- [ ] 2.5 Update `final.task` to report slug, SHA, both validations, save/verify and both verdicts; verify that it states no commit, push or issue close occurred.

## 3. Freeze helper

- [ ] 3.1 Implement `docs/plans/taskflow-pilot/openspec-freeze.mjs` with `sha` and `check`, sorted raw-byte hashing, symlink and slug rejection, no writes; verify with a temp-repo test that two identical trees hash equally and a one-byte change hashes differently.
- [ ] 3.2 Verify that `check --expected` with a wrong SHA exits 1 and reports drift, and that a traversal slug is refused.

## 4. Source skill

- [ ] 4.1 Document the OpenSpec author/reviewer/freeze/apply cycle, `freezeScript`, agent-only freeze, no human approval, absolute `issueCwd`/`blockerDir`/`gateCommand`, `ctx_*` whitelist rationale, search-tool rule, pre-launch `reset-blockers.mjs`, `taskflow` save/verify whitelist and owner-run release sync in `skills/agile-solve/SKILL.md`; verify that the source-skill contract test passes and installed copies are not hand-edited.

## 5. Regression coverage

- [ ] 5.1 Add `tests/agile-focus-openspec.test.mjs` with the ten named tests for phase shape, plan authoring, strict validation, freeze handoff, worker edit ban, reviewer SHA checks, helper determinism/drift, source-skill contract, saved/source equality and save/verify call site; verify that no test asserts installed-copy equality.
- [ ] 5.2 Run targeted contract tests and the full `npm run test:unit` gate; verify both exit 0 and record pass/fail numbers in the worker report.

## 6. Save, verify and owner follow-up

- [ ] 6.1 Save the source flow to user scope with the `taskflow` tool and verify it; verify saved/source JSON deep equality and zero verification issues.
- [ ] 6.2 Run integration tests serially after the other run is terminal; verify `npm run test:integration` exits 0.
- [ ] 6.3 Hand the release check to the owner after commit/push; verify with `release.ps1 -Sync -SkipTests` that layer 4 proves installed/source skill equality (owner-run, outside this flow).

## Workflow follow-up

- Owner commits the focused diff, pushes it, runs release sync and closes the issue after review; the flow itself performs none of those actions.
