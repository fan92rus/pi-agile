# Design

## Context

See proposal.md — Why. Installed tooling: br 0.7.6 (`C:\Users\user\.local\bin\br`, 41 MB PE
binary). Upstream `Dicklesworthstone/beads_rust` declares `version = "0.7.6"` in its
`Cargo.toml` — exact match with the installed binary, so upstream sources are authoritative
for the schema. The gate engine lives in `src/cli/commands/gate.rs`; the policy document and
its typed schema live in `src/close_policy.rs` (`POLICY_FILE_NAME = "policy.yaml"`, loaded
via `close_policy::load_for_beads_dir`). `br config schema` lists every config key br
honors and contains NO `workflow.*` keys — confirming workflow rules live in
`.beads/policy.yaml`, not `.beads/config.yaml`. `br robot-docs guide` points at
`workflow.status_groups.ready` in `.beads/policy.yaml`. pi-agile has no `policy.yaml` today
(verified in both the main checkout's `.beads/` and this worktree's `.beads/`).

## Goals / Non-Goals

**Goals:**
- Exact, source-cited schema for `workflow.gates` on br 0.7.6.
- A DRAFT `policy.yaml` (report-only, plus the scratch workspace) covering the required
  named gates and transitions.
- Executable proof (success AND failure transcripts) in a scratch DB.
- Evidence that the `no_automatic_git_operations` guarantee holds for this configuration.

**Non-Goals:**
- Installing the policy into `pi-agile/.beads/` — that is a separate consensus-gated change
  (issue `pi-agile-phnm` is labelled `consensus-pending`).
- Changing agile-focus flow files, product code, or tests; preserving the six phases of
  the base flow is a campaign-level owner decision untouched by this research change.
- Any commit, push, or `br close`.

## Decisions

### D1 — Schema source of truth
Use upstream v0.7.6 sources (`src/close_policy.rs`, `src/cli/commands/gate.rs`) as the
schema authority, cross-checked against the installed binary's behavior in the scratch
proof. Evidence already gathered (planner pass, read-only):

- `workflow.gates` is `BTreeMap<String, GateRule>` keyed by `"from -> to"` transition
  strings; the key is parsed leniently (split on the first `->`, whitespace trimmed) and
  matched case-insensitively against the actual status change. An empty/absent `gates` map
  disables gate enforcement entirely (backward compatible).
- `GateRule { require_all: Vec<GateSpec>, require_if: Vec<ConditionalGate> }` — every
  `require_all` gate is required unconditionally; each `require_if` entry (`label`
  and/or `priority` condition) adds its gate only when the condition matches the issue.
- `GateSpec` has exactly two YAML shapes: a bare string naming an external gate (satisfied
  by a recorded `pass` from a provider of the SAME name:
  `br gate report <id> --provider <name> --status pass`), or the single-key mapping
  `{ min_reviewers: N }` for the built-in reviewer-count gate.
- `br gate report` signature: `br gate report --gate <GATE> --provider <PROVIDER>
  --status pass|fail [--to <STATUS>] [--note <NOTE>] <ID>`; `--to` may be omitted only when
  the policy has exactly one matching gated target from the issue's current status for
  that gate.
- Working example from the upstream test suite (`gate.rs`, `write_gate_policy`):

  ```yaml
  workflow:
    strict: true
    gates:
      "open -> closed":
        require_all:
          - ci_green
  ```

- Full `workflow` field set (from `close_policy.rs`): `strict` (gates enforcement of
  `statuses` and `transitions`), `statuses` (allowed set, canonical-or-custom),
  `transitions` (`from -> [to...]`; reserved keys `any` = wildcard source, `initial` =
  no-recorded-current-status), `class_transitions`, `entry_routes`, `gates`,
  `gate_policies` (per-gate reporter binding; non-empty policies require `strict: true`),
  `required_fields`, `status_groups.ready` (defaults to `[open]`).
- Doctor fixtures confirm detection behavior: `policy.unknown_keys` warns on keys the
  typed schema does not recognize (typo safety), `policy.workflow_statuses` audits
  out-of-set statuses under `workflow.strict: true`.

Alternative considered: `strings` on the br binary as the first source — rejected; kept as
last resort only. Note for the worker: `rg -a` fails on the PE with `os error 2` (both
MSYS-style and Windows-style paths); if the strings probe is ever needed, use `grep -a` or
a Python scan instead.

### D2 — Draft mapping of the required transitions
The task lists: open→(plan-pass/blocked), open/in_progress→(gate-pass/fail),
in_progress→(review-pass/fail), gate-pass→merged, merged→closed. The schema has no
automatic fail-routing: a gate only AUTHORIZES its transition; the failure route is an
UNGATED edge — a failed verdict simply never unlocks the gated move, and the agent moves
the issue to `blocked` through an edge that requires no verdict. Draft:

```yaml
# DRAFT — target: pi-agile/.beads/policy.yaml. NOT installed by this change.
workflow:
  strict: false
  statuses: [open, in_progress, blocked, merged, closed]
  transitions:
    open: [in_progress, blocked, closed]
    in_progress: [open, blocked, merged, closed]
    blocked: [open, in_progress, closed]
    merged: [closed]
    closed: []
  gates:
    "open -> in_progress":
      require_all:
        - plan-pass
    "open -> merged":
      require_all:
        - gate-pass
    "in_progress -> merged":
      require_all:
        - gate-pass
        - review-pass
```

Rationale: `plan-pass` guards the open→in_progress move; `gate-pass` guards moves into
`merged` from both open and in_progress; `review-pass` additionally guards the
in_progress→merged move; `merged`→`closed` stays a plain edge. Failure routes
(`open -> blocked`, `in_progress -> blocked`) are deliberately ungated. `strict: false`
keeps `statuses`/`transitions` advisory so no running campaign status can be rejected
(issue constraint: "do not break existing workflows of running campaigns"). Because
`gate-pass` guards two transitions, `br gate report` for it MUST pass `--to merged`
(the single-target omission rule fails). The scratch proof exercises every gate name and
records the observed behavior; any disagreement with this mapping is reported in the
report, not silently patched.

### D3 — Proof isolation
`mkdir -p D:/tmp/phnm-scratch`, cd into it, `br init --prefix phnm` creates the disposable
workspace (br auto-discovers `.beads/` from cwd; `br where` confirms it). The draft is
written there as `.beads/policy.yaml` — never into `pi-agile/.beads/`. The proof creates one
test issue (`br create "<title>"`), then runs `br gate report` per gate (success), plus
deliberate failure cases (unconfigured gate name; gated transition with no recorded pass;
ungated `blocked` edge still succeeding after a failed verdict), followed by
`br gate list <id>` readback. Full transcripts — command, stdout, stderr, exit code — go
into the report.

### D4 — Constraint check method
Quote `br capabilities` (Safety section), verified present on the installed binary:
`no_automatic_git_operations: br never commits, pushes, pulls, or installs hooks
automatically.` Supporting argument: `policy.yaml` is read by
`close_policy::load_for_beads_dir` at report/list/transition time — passive configuration
with no side effects beyond the beads storage write lock — and `br vcs-status` exists
precisely because br keeps git visibility explicit. The report must also show that the
proof transcripts contain no `git` write commands.

## Risks / Trade-offs

- [Upstream HEAD could drift from the installed 0.7.6] → Cargo.toml version match verified
  (0.7.6 = 0.7.6); the scratch proof against the installed binary is decisive regardless.
- [`merged` is a non-canonical status] → with `strict: false` it is advisory; if the proof
  shows rejection, the report documents the observed behavior instead of a silent fix.
- [Ambiguity in the "gate-pass→merged" mapping] → D2 states the chosen interpretation and
  the proof exercises each gate name explicitly; disagreement is reported, not patched.
- [Binary strings probe tooling] → `rg -a` fails on the PE (os error 2); fallback
  `grep -a`/Python if upstream sources ever prove insufficient.
- [Scratch DB left behind] → kept under `D:/tmp/phnm-scratch` for audit until the report is
  written; deletion is a manual follow-up, never part of any gate.

## Migration Plan

None — nothing is installed. Follow-up (separate change, after the `consensus-pending`
verdict on `pi-agile-phnm`): install the accepted draft into `pi-agile/.beads/policy.yaml`
and re-run the roundtrip proof against the real workspace.

## Open Questions

- Whether the campaign ultimately prefers `strict: true` with an explicit status set
  (write-side enforcement) over the advisory draft — deferrable: it changes only the
  draft's `strict` flag, not the spec or the task breakdown; the report documents both
  options with their trade-offs.