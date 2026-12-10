# br workflow.gates policy research

- **Change:** `br-gates-policy-research` (OpenSpec, spec-driven schema)
- **Date:** 2026-12-10
- **Installed tool:** `br --version` → `br 0.7.6` (`C:\Users\user\.local\bin\br`)
- **Schema authority:** upstream `Dicklesworthstone/beads_rust` tag `v0.7.6` — `Cargo.toml` L3 declares `version = "0.7.6"` (fetched from the tag; exact match with the installed binary). All `file.rs L<n>` citations below refer to the fetched v0.7.6 sources under `D:/tmp/phnm-upstream/`.
- **Scope:** research/verification-only. No product code, no flow files, no tests touched. `pi-agile/.beads/` unmodified in both checkouts. No commit, no push, no `br close`.

---

## 1. Schema of `workflow.gates` in `.beads/policy.yaml`

### 1.1 Policy file location and loading

- File: `.beads/policy.yaml` — `pub const POLICY_FILE_NAME: &str = "policy.yaml";` (`close_policy.rs` L27), resolved against the beads dir (`close_policy.rs` L2930) and loaded via `pub fn load_for_beads_dir` (`close_policy.rs` L2929). Call sites in the gate engine: `gate.rs` L130 (report), L292 (list); in the update path: `update.rs` L733.
- **Negative result (config schema):** `br config schema` lists every config key br honors and contains **no `workflow.*` keys** — probe: `grep -ic "workflow"` over the full output → 0 matches (exit 1). Workflow rules live in `policy.yaml`, not `config.yaml`.
- `br robot-docs guide` L23–24 confirms the file location from the tool itself: *"but projects can widen it via `workflow.status_groups.ready` in `.beads/policy.yaml` (e.g. `[open, rework]`) so review-returned work resurfaces"*.

### 1.2 `Workflow` struct fields (`close_policy.rs`, struct at L155)

| Field | Type | Line | Semantics (from source docs) |
|---|---|---|---|
| `strict` | `bool` | L161 | `true` + non-empty `statuses` → out-of-set status rejected on create/update and flagged by `br doctor`; same flag gates transition enforcement |
| `statuses` | `Vec<String>` | L166 | Allowed set; canonical-or-custom strings; empty disables enforcement even under `strict: true` |
| `transitions` | `BTreeMap<String, Vec<String>>` | L183 | `from -> [to...]`; reserved keys `any` (wildcard source) and `initial` (no recorded current status); case-insensitive; no-op (`from == to`) always allowed; empty map disables transition enforcement |
| `class_transitions` | `Vec<ClassTransition>` | L197 | Per-issue-type exact edges; compose with the global graph under `strict` |
| `entry_routes` | `Vec<EntryRoute>` | L213 | Additive create-time entry routes (label + parent/dependency provenance) |
| `gates` | `BTreeMap<String, GateRule>` | L238 | Per-transition gate rules keyed `"from -> to"` (docs L214–237) |
| `required_fields` | `BTreeMap<String, Vec<TransitionRequiredField>>` | L249 | Fields required per transition/target (`acceptance_criteria`, `transition_comment`, …) |
| `status_groups` | `StatusGroups` | L262 | `ready` group for `br ready`; struct at L810, default `[open]` (`DEFAULT_READY_STATUS`, L818) |
| `capacity` | `CapacityPolicy` | L272 | Workflow capacity management (GitHub #384) |

**`gates` key parsing (docs, `close_policy.rs` L232–237):** *"The transition key is parsed leniently: `from`/`to` are split on the first `->` (surrounding whitespace ignored), matched case-insensitively against the actual `from`/`to` of a status change. An empty map (the default) disables gate enforcement entirely."* Splitting confirmed in code: `gate.rs` L229/L298/L361 `key.split_once("->")`; `close_policy.rs` L1363.

### 1.3 `GateRule`, `GateSpec`, `ConditionalGate`

- `GateRule` (`close_policy.rs` L829–839): `require_all: Vec<GateSpec>` (unconditional) + `require_if: Vec<ConditionalGate>` (added only when `label` and/or `priority` matches the issue; the two lists compose).
- `GateSpec` (`close_policy.rs` L864–874) has exactly two YAML shapes (docs L856–863):
  - bare string — a named gate, *"satisfied by a recorded `pass` result from a provider of the same name (`br gate report <id> --provider <name> --status pass`)"* (docs L867–868);
  - single-key mapping `{ min_reviewers: N }` — built-in reviewer-count gate (`GATE_MIN_REVIEWERS = "min_reviewers"` L965; provider prefix `reviewer` L967). Unknown map keys are rejected at deserialization (`close_policy.rs` L905–935).
- `ConditionalGate` (`close_policy.rs` L943–955): `label: Option<String>`, `priority: Vec<i32>`, `gate: GateSpec`.
- `transitions_enforced()` = `self.strict && !self.transitions.is_empty()` (`close_policy.rs` L1676–1678).
- Upstream test-suite policy example (`gate.rs` L484–495, `write_gate_policy`):

  ```yaml
  workflow:
    strict: true
    gates:
      "open -> closed":
        require_all:
          - ci_green
  ```

### 1.4 Gate engine CLI (`src/cli/commands/gate.rs`)

- Subcommands: `br gate report`, `br gate list` (`br gate --help`).
- Report signature (`br gate report --help`): `br gate report [OPTIONS] --gate <GATE> --provider <PROVIDER> --status pass|fail [--to <STATUS>] [--note <NOTE>] <ID>`. `--to` help text: *"May be omitted only when policy has exactly one matching gated target from the issue's current status for this gate."*
- `--to` resolution (`resolve_gate_target`, `gate.rs` L196–258):
  - explicit `--to` must be gated for that gate from the current status, else exit 4: `workflow does not require gate '<gate>' for transition '<from> -> <to>'` (L213–222);
  - omitted `--to`, zero matches, exit 4: `no configured transition from '<from>' requires gate '<gate>'; add a workflow.gates rule or pass a gate name required by the current workflow` (L244–248) — **this is the original blocker text**;
  - omitted `--to`, multiple matches, exit 4: `gate '<gate>' is required by multiple transitions from '<from>' (...); pass --to <status> to select the intended target` (L251–256).
- **`br gate report` records the verdict only — it never moves the issue** (`execute_report`, `gate.rs` L93–190; `record_scoped_gate_result` call at L150). The status move between reports is `br update <id> --status <STATUS>` (`br update --help`: `-s, --status <STATUS>`; terminal states `closed`/`tombstone` are refused there — use `br close`).
- Verdicts are stored per `(issue_id, gate, provider)`; a re-report from the same provider for the same gate overwrites the prior verdict (`close_policy.rs` docs ~L970–975).

### 1.5 Write-side enforcement (what actually rejects a move)

- `update.rs` L725–752: under `strict: true` with non-empty `statuses`, an out-of-set target status is rejected; with non-empty `transitions`, a `from -> to` change not in the map is rejected. *"Absent/non-strict workflow config is a no-op, so existing repos are unaffected."*
- Gate enforcement on the write side lives below the CLI layer (policy-violation evaluation in `close_policy.rs`, cf. L2396 *"A single policy violation discovered while evaluating gates"*). Observed empirically under `strict: true` (§3.4, probe 3): `Policy violation for <id>: transition 'open' -> 'in_progress' requires gate 'plan-pass' to pass for <id>, but no provider has reported a pass.` Under the draft's `strict: false` no write-side rejection was observed (§3.3(b)) — see §5.

### 1.6 Discrepancies vs the planner's blackboard notes

- The planner's `br-gates-policy.schema` note lists `gate_policies` (and a `GateReporterPolicy` type) among workflow fields. **Neither exists in v0.7.6**: `grep -n "gate_policies\|GatePolic" close_policy.rs` → no matches. The DRAFT does not use them; recorded here as an observed absence, not patched.
- `rg -a` on the br PE fails (`os error 2`, per planner note); not needed — upstream sources were sufficient, so the binary-strings fallback was never run.

---

## 2. DRAFT `policy.yaml` (report-only; NOT installed)

Stored at `D:/tmp/phnm-scratch/policy-draft.yaml` (scratch only) and copied to `D:/tmp/phnm-scratch/.beads/policy.yaml` for the proof. Target (future, consensus-gated): `pi-agile/.beads/policy.yaml`.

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

Parse check (task 2.1), run from the worktree with the repo's `yaml` package:

```
$ node -e "const YAML=require('yaml');YAML.parse(require('fs').readFileSync('D:/tmp/phnm-scratch/policy-draft.yaml','utf8'));console.log('parse ok')"
parse ok
parse-exit=0
```

Mapping rationale (design.md D2): `plan-pass` guards `open→in_progress`; `gate-pass` guards moves into `merged` from both `open` and `in_progress`; `review-pass` additionally guards `in_progress→merged`; `merged→closed` stays a plain edge; failure routes to `blocked` are deliberately ungated. Because `gate-pass` guards two transitions, its reports pass `--to merged` explicitly (safe under either resolution path).

---

## 3. Proof transcripts (scratch DB `D:/tmp/phnm-scratch`, NOT `pi-agile/.beads`)

Transcript format: `=== CMD ===` line, then stdout, stderr, exit code. All commands ran with cwd under `D:/tmp/phnm-scratch*`.

### 3.1 Workspace setup

Pre-reset observation — the scratch dir already contained a workspace from earlier probes (2 issues, prefix `phnm-scratch`); it was discarded (`rm -rf .beads`) and re-initialized to match the task exactly:

```
=== CMD: br list (pre-reset) ===
○ phnm-scratch-eh6 [● P2] [task] - gate proof scratch
? phnm-scratch-q2k [● P2] [task] - gate proof
exit=0

=== br init --prefix phnm ===
Prefix set to: phnm
Initialized beads workspace in .\.beads
exit=0

=== cp -f policy-draft.yaml .beads/policy.yaml ===
exit=0

=== CMD: br create "gate proof scratch" ===
✓ Created phnm-8fx: gate proof scratch
exit=0

=== CMD: br where ===
D:\tmp\phnm-scratch\.beads
  prefix: phnm
  database: D:\tmp\phnm-scratch\.beads\beads.db
  jsonl: D:\tmp\phnm-scratch\.beads\issues.jsonl
exit=0
```

(`br init --prefix phnm` on the pre-existing workspace had exited 2 with `Error: Already initialized at '.\.beads\beads.db'` — observed before the reset.)

### 3.2 Success roundtrip — every gate name (issue `phnm-8fx`, starts `open`)

```
=== CMD: br gate report phnm-8fx --gate plan-pass --provider plan-pass --status pass --to in_progress ===
--- stdout:
✓ Recorded gate 'plan-pass' = pass (provider plan-pass) for phnm-8fx [open -> in_progress, revision 0]
exit=0

=== CMD: br update phnm-8fx --status in_progress ===
--- stdout:
Updated phnm-8fx: gate proof scratch
  status: open → in_progress
exit=0

=== CMD: br gate report phnm-8fx --gate gate-pass --provider gate-pass --status pass --to merged ===
--- stdout:
✓ Recorded gate 'gate-pass' = pass (provider gate-pass) for phnm-8fx [in_progress -> merged, revision 2]
exit=0

=== CMD: br gate report phnm-8fx --gate review-pass --provider review-pass --status pass --to merged ===
--- stdout:
✓ Recorded gate 'review-pass' = pass (provider review-pass) for phnm-8fx [in_progress -> merged, revision 2]
exit=0

=== CMD: br update phnm-8fx --status merged ===
--- stdout:
Updated phnm-8fx: gate proof scratch
  status: in_progress → merged
exit=0

=== CMD: br gate list phnm-8fx ===
--- stdout:
Scoped gate history for phnm-8fx:
  plan-pass [plan-pass]: pass (open -> in_progress, revision 0)
  gate-pass [gate-pass]: pass (in_progress -> merged, revision 2)
  review-pass [review-pass]: pass (in_progress -> merged, revision 2)
exit=0
```

All six commands exit 0. The readback shows each verdict with gate name, provider, verdict, authorized target and revision — spec scenario "Configured gate name roundtrips" satisfied.

### 3.3 Failure cases

Prep — issue 1 moved back to `open` (advisory under `strict: false`; note `merged → open` is NOT in the draft transitions map yet is accepted — observed, see §5):

```
=== CMD: br update phnm-8fx --status open ===
--- stdout:
Updated phnm-8fx: gate proof scratch
  status: merged → open
exit=0
```

Supplementary probe — explicit `--to` that the policy does not gate (expect rejection):

```
=== CMD: br gate report phnm-8fx --gate plan-pass --provider probe --status pass --to merged ===
--- stderr:
Error: Validation failed: to: workflow does not require gate 'plan-pass' for transition 'open -> merged'
exit=4
```

**(a) Unconfigured gate name — reproduces the original blocker text exactly:**

```
=== CMD: br gate report phnm-8fx --gate bogus-gate --provider probe --status pass ===
--- stderr:
Error: Validation failed: to: no configured transition from 'open' requires gate 'bogus-gate'; add a workflow.gates rule or pass a gate name required by the current workflow
exit=4
```

**(b) Gated transition with no recorded pass — a second, verdict-free issue was created so "no recorded pass" is literally true** (the task's setup creates one issue; (b) needs a zero-verdict issue, so `phnm-3ee` was created for this case):

```
=== CMD: br create "gate proof failure-case" ===
✓ Created phnm-3ee: gate proof failure-case

=== CMD: br update phnm-3ee --status merged ===     (open -> merged: gated by gate-pass; ZERO verdicts recorded)
--- stdout:
Updated phnm-3ee: gate proof failure-case
  status: open → merged
exit=0
```

**Observed behavior under the DRAFT's `strict: false`: the write side does NOT reject** — transitions are advisory (`transitions_enforced() = strict && !transitions.is_empty()`, `close_policy.rs` L1676–1678; `update.rs` L725–752: "Absent/non-strict workflow config is a no-op"). The gate engine's rejection point under the draft is `br gate report` itself (cases (a) and the `--to` probe above, both exit 4). The same attempt under `strict: true` IS rejected — see §3.4 probe 3. Per design.md Risks this is reported, not patched: the draft's `strict: false` is the deliberate "do not break running campaigns" choice (design.md D2).

**(c) Failed verdict recorded, then the ungated `blocked` edge succeeds:**

```
=== CMD: br update phnm-3ee --status open ===       (move back for the fail verdict; advisory)
--- stdout:
Updated phnm-3ee: gate proof failure-case
  status: blocked → open
exit=0

=== CMD: br gate report phnm-3ee --gate gate-pass --provider probe --status fail --to merged ===
--- stdout:
✓ Recorded gate 'gate-pass' = fail (provider probe) for phnm-3ee [open -> merged, revision 8]
exit=0

=== CMD: br update phnm-3ee --status blocked ===    (open -> blocked: UNGATED edge)
--- stdout:
Updated phnm-3ee: gate proof failure-case
  status: open → blocked
exit=0

=== CMD: br gate list phnm-3ee ===
--- stdout:
Scoped gate history for phnm-3ee:
  gate-pass [probe]: fail (open -> merged, revision 8)
exit=0
```

Note: an earlier attempt at (c) on issue 2 while it sat at `merged` produced `Error: Validation failed: to: workflow does not require gate 'gate-pass' for transition 'merged -> merged'` (exit 4) — the `--to` validator rejects targets the policy does not gate, independent of `strict`. The corrected run above records the fail verdict from `open` and exercises the ungated edge.

### 3.4 Supplementary: `strict: true` variant (design.md Open Questions — evidence for the trade-off)

Scratch workspace `D:/tmp/phnm-scratch/strict-variant/` (`br init --prefix strict`), identical policy except `strict: true`. Issue `strict-qan`:

```
=== CMD: br update strict-qan --status bogus_status ===   (status outside the set)
--- stderr:
Error: Validation failed: status: status 'bogus_status' is not permitted by the project workflow policy (.beads/policy.yaml workflow.strict). Allowed statuses: open, in_progress, blocked, merged, closed.
exit=4

=== CMD: br update strict-qan --status merged ===         (open -> merged: NOT in the transitions map)
--- stderr:
Error: Validation failed: status: transition 'open' -> 'merged' is not permitted by the project workflow policy (.beads/policy.yaml workflow.transitions). Valid next statuses from 'open': in_progress, blocked, closed.
exit=4

=== CMD: br update strict-qan --status in_progress ===    (gated edge, NO verdict recorded)
--- stderr:
Error: Policy violation for strict-qan: transition 'open' -> 'in_progress' requires gate 'plan-pass' to pass for strict-qan, but no provider has reported a pass. Record a result with `br gate report strict-qan --gate plan-pass --provider <name> --status pass --to in_progress`.
Hint: Fix the violation(s) above. For a transition gate, scope the requirement in .beads/policy.yaml: workflow.required_fields takes "from -> to" and bare target-status keys, ... `br close` additionally accepts --bypass-policy --bypass-reason "<text>" when the policy allows bypass; those flags are close-only.
exit=4

=== CMD: br gate report strict-qan --gate plan-pass --provider plan-pass --status pass --to in_progress ===
--- stdout:
✓ Recorded gate 'plan-pass' = pass (provider plan-pass) for strict-qan [open -> in_progress, revision 0]
exit=0
```

Conclusion: `strict: true` enforces the status set, the transitions map, AND the gates on the write side; `strict: false` (the draft) makes all three advisory while the gate engine (`gate report`/`gate list`) keeps working identically.

---

## 4. Constraint check — `no_automatic_git_operations` holds

From `br capabilities` (Safety section, `D:/tmp/phnm-probes/capabilities.txt` L59):

```
Safety:
  no_automatic_git_operations: br never commits, pushes, pulls, or installs hooks automatically.
  sync_path_allowlist: sync writes stay inside .beads unless an external JSONL path is explicitly allowed.
  write_lock_for_storage_mutations: mutating commands acquire the workspace write lock before storage writes.
  structured_errors: machine-output contexts render structured error envelopes on stdout; stderr carries diagnostics.
```

Passive-config argument:

1. `policy.yaml` is read by `close_policy::load_for_beads_dir` (`close_policy.rs` L2929) at report/list/update time — call sites `gate.rs` L130/L292, `update.rs` L733. Reading it performs no side effects beyond the beads storage write lock (`gate.rs` L114 `acquire_routed_workspace_write_lock`, per the `write_lock_for_storage_mutations` guarantee above).
2. br keeps git visibility explicitly opt-in: `vcs-status` exists as a separate read command (`br capabilities` L53: "Explicitly inspect Git visibility for JSONL or local runtime files").
3. **Transcript audit:** no `git` command appears in any transcript in §3 — every command is a `br` invocation run with cwd under `D:/tmp/phnm-scratch*`. No br command in this session ever opened `pi-agile/.beads/` (br auto-discovers `.beads` from cwd; cwd was never under `pi-agile`).

---

## 5. Observed behavior and discrepancies (design.md Risks routing — reported, not patched)

1. **Advisory vs enforced:** under the draft's `strict: false`, `br update --status` accepts any transition (including edges absent from the map, e.g. `merged → open`, `merged → blocked`) and does not consult gate verdicts — observed in §3.3 prep and (b). Under `strict: true`, all three layers are enforced — §3.4. The draft keeps `strict: false` per D2 ("do not break existing workflows of running campaigns"); switching to `strict: true` changes only that flag (design.md Open Questions).
2. **Failure case (b) expectation vs observation:** the task text expects rejection for a gated transition with no recorded pass; under the advisory draft the move succeeds (exit 0). The rejection is demonstrated under `strict: true` (§3.4 probe 3). Documented per design.md Risks ("the report documents the observed behavior instead of a silent fix").
3. **Second issue for (b):** task 3.1 creates one test issue; case (b) requires a zero-verdict issue, so `phnm-3ee` was created within 3.3 and labeled.
4. **Scratch reset:** the scratch dir pre-existed with two probe issues (prefix `phnm-scratch`); discarded and re-initialized with `--prefix phnm` per the task (§3.1).
5. **Planner-note discrepancy:** `gate_policies` / `GateReporterPolicy` do not exist in v0.7.6 (§1.6).
6. **`merged` is a non-canonical status:** accepted throughout under `strict: false`; under `strict: true` it is legal because it is listed in `statuses` (§3.4 probes confirm the set is enforced as written).

---

## 6. Preservation audit (task 4.2)

- Worktree `git status --porcelain` (after this report was created): see §7 addendum — expected exactly `?? openspec/changes/br-gates-policy-research/` and `?? docs/plans/taskflow-pilot/br-gates-policy-research.md` plus pre-existing tree state.
- Worktree `.beads/config.yaml`: only `issue_prefix: pi-agile`; no `policy.yaml` in the worktree `.beads/` (`ls | grep -c policy.yaml` → 0).
- Main checkout `D:/Documents/Repositories/pi-agile/.beads/`: **no `policy.yaml`** (directory listing captured). It carries PRE-EXISTING changes not introduced by this session: ` M .beads/issues.jsonl` and two untracked `.br_history/issues.20261210_*` files (dated 2026-12-10, before this session). Every `br` invocation in this session ran with cwd under `D:/tmp/phnm-scratch*`, so `pi-agile/.beads/` was never opened by br here.

---

## 7. Integration checks (appended after runs 5.1/5.2)

### 5.1 Full gate (task 5.1)

```
$ node --test tests/agile-focus-worktree-contract.test.mjs     (cwd: worktree, timeout 120s)
exit=0
# tests 13
# pass 13
# fail 0
# cancelled 0 / skipped 0 / todo 0
# duration_ms ~977
```

Matches the pre-change baseline (13 pass / 0 fail) — the doc-only change leaves the flow contract green.

### 5.2 openspec validate (task 5.2)

```
$ openspec validate --all --strict --no-interactive --json    (cwd: worktree)
exit=0
summary.totals: items 6, passed 6, failed 0
br-gates-policy-research: valid=true, issues=[]
```

### Preservation re-check after append

`git status --porcelain` (worktree): exactly `?? docs/plans/taskflow-pilot/br-gates-policy-research.md` and `?? openspec/changes/br-gates-policy-research/`; `git status --porcelain -- .beads/` empty. No commit, no push, no `br close` performed.