# Tasks

## 1. Schema confirmation (read-only probes)

- [ ] 1.1 Re-confirm the installed toolchain and error text: run `br --version`,
  `br gate --help`, `br gate report --help`, `br gate list --help`, `br config schema`,
  `br robot-docs guide`, `br capabilities` from the worktree. Verify: `br config schema`
  lists no `workflow.*` keys; the "no configured transition ... add a workflow.gates rule"
  string is the gate engine's rejection text; outputs are captured for the report's schema
  section.
- [ ] 1.2 Confirm the schema against upstream v0.7.6 sources: fetch `src/close_policy.rs`
  and `src/cli/commands/gate.rs` from `Dicklesworthstone/beads_rust` (Cargo.toml version
  verified 0.7.6, matching the installed binary); extract the `Workflow`, `GateRule`,
  `GateSpec`, `ConditionalGate` definitions and the inline policy.yaml test example.
  Verify: the report's schema section cites file and line for every field. Only if sources
  prove insufficient, run a strings probe on the br binary (`grep -a` or Python; `rg -a`
  fails on the PE with os error 2).

## 2. Draft policy.yaml (report-only)

- [ ] 2.1 Write the DRAFT `policy.yaml` from design.md D2 — covering plan-pass, gate-pass,
  review-pass and the merged/closed edges with ungated failure routes to `blocked` — into
  `D:/tmp/phnm-scratch/policy-draft.yaml` (scratch only, NOT any `.beads/`) and embed the
  same content in the report. Verify:
  `node -e "const YAML=require('yaml');YAML.parse(require('fs').readFileSync('D:/tmp/phnm-scratch/policy-draft.yaml','utf8'));console.log('parse ok')"`
  run from the worktree prints `parse ok` (the repo's node_modules has the `yaml` package).

## 3. Scratch-database proof (D:/tmp/phnm-scratch)

- [ ] 3.1 Create the throwaway workspace: `mkdir -p D:/tmp/phnm-scratch`, cd into it,
  `br init --prefix phnm`, copy the draft to `.beads/policy.yaml` THERE ONLY, create one
  test issue with `br create "gate proof scratch"`. Verify: `br where` inside the scratch
  dir points at `D:/tmp/phnm-scratch/.beads`, and `git status` in the worktree shows no
  changes under `.beads/`.
- [ ] 3.2 Run the success roundtrip for every gate name:
  `br gate report <id> --gate plan-pass --provider plan-pass --status pass --to in_progress`,
  `br gate report <id> --gate gate-pass --provider gate-pass --status pass --to merged`,
  `br gate report <id> --gate review-pass --provider review-pass --status pass --to merged`
  (issue moved to the matching status between reports as the draft requires), then
  `br gate list <id>` readback. Verify: transcripts (command, stdout, stderr, exit code)
  for each gate are captured in the report.
- [ ] 3.3 Run the failure cases: (a) an unconfigured gate name reproduces "no configured
  transition ... add a workflow.gates rule"; (b) a gated transition attempted with no
  recorded pass verdict is rejected; (c) an ungated `blocked` edge still succeeds after a
  failed verdict. Verify: failure transcripts with non-zero exit codes are in the report.

## 4. Report and constraint check

- [ ] 4.1 Write `docs/plans/taskflow-pilot/br-gates-policy-research.md` with four sections:
  schema (cited to file+line), draft policy.yaml content, proof transcripts (success AND
  failure), and the constraint check quoting `br capabilities` →
  `no_automatic_git_operations: br never commits, pushes, pulls, or installs hooks
  automatically.` plus the passive-config argument (policy.yaml read at transition time;
  no git write commands in any transcript). Verify: the file exists and contains all four
  sections.
- [ ] 4.2 Preservation audit: `git status --porcelain` in the worktree lists only
  `openspec/changes/br-gates-policy-research/` and
  `docs/plans/taskflow-pilot/br-gates-policy-research.md` as new paths (plus pre-existing
  tree state); `pi-agile/.beads/` untouched in both the main checkout and the worktree.
  Verify: recorded output in the report.

## 5. Integration checks

- [ ] 5.1 Run the full gate `node --test tests/agile-focus-worktree-contract.test.mjs`
  (timeout 120s) from the worktree. Verify: exit 0 — the doc-only change leaves the flow
  contract green.
- [ ] 5.2 Run `openspec validate --all --strict --no-interactive --json`. Verify: exit 0
  with no errors for `br-gates-policy-research`.

## Workflow follow-up

- No commit, no push, no `br close` in this change (owner decision, verbatim in
  proposal.md).
- Installation of the accepted draft into `pi-agile/.beads/policy.yaml` is a separate
  consensus-gated change (issue `pi-agile-phnm` is labelled `consensus-pending`).