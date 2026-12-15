# Proposal

## Why

Long `agile-focus` agent phases emit long narrative finals, and the routed model
caps output (recorded in `pi-agile-j00h`: 2048 tokens including reasoning), so a
narrative final hits `finish_reason=length`, the split-turn compaction path exits
without a terminal event, and the phase's final message arrives empty — the phase
dies and the retry round is spent against the same cap. The flow already demands
rich reports (increment lists, red/green command output, evidence mapping) without
bounding their size, so the prompt is the cheapest remaining lever: bound what an
agent is allowed to emit.

## What Changes

- Add a compact-output rule to the `work-author` worker report contract: the final
  report carries key numbers, file lists and commands, narrative prose kept out.
- Add the same rule to `plan-author` plan authorship: the plan summary stays inside
  the same compact budget.
- Record the rule in every phase that carries a prompt (`plan-author`,
  `plan-review`, `work-author`, `work-review`, `final`) so phase outputs are
  required to stay under a compact budget.
- Resync the user-scope saved flow copy so it stays content-equal to the source.
- Pin the wording in the OpenSpec pin suite so a missing rule fails a named test.
- Repair the stale tool-surface pin in `tests/agile-focus-work-review-artifact.test.mjs`
  so the acceptance gate is reachable. Commit `1481f4d` ("revert agent phases to
  native tool surface") restored native `write` to the phase tools but updated only
  `tests/agile-focus-openspec.test.mjs`, leaving
  `assert.ok(!workReview.tools.includes('write'))` red at HEAD. `npm run test:unit`
  cannot go green while that pin contradicts the surface the flow declares.

No runtime change: no engine, script, extension or vendor file is touched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agile-focus-spec-cycle`: adds a normative compact-output requirement for phase
  reports and a tool-surface pin requirement that keeps every `tools` pin in agreement
  with the flow. No existing requirement changes behavior; the worker report contract
  keeps every item it requires today and only loses the narrative around them.

## Impact

- `docs/plans/taskflow-pilot/agile-focus.json` — prompt wording only.
- `~/.pi/agent/taskflows/agile-focus.json` — user-scope copy resync (pinned
  content-equal by `tests/agile-focus-openspec.test.mjs`).
- `tests/agile-focus-openspec.test.mjs` — pin assertion for the new wording.
- `tests/agile-focus-work-review-artifact.test.mjs` — the ctx-only assertion at line
  29 is red at HEAD and blocks the acceptance gate; that single assertion is inverted
  to match the declared `work-review` tools, which include native `write`. The `ctx_write`
  artifact assertion and the `expect.required` assertion stay, both still true.
- No engine/runtime change. `verifyTaskflow` must still return no issues. The test-set
  composition is unchanged: the one test red at HEAD is repaired by the bullet above,
  so the gate goes from one known failure to green.