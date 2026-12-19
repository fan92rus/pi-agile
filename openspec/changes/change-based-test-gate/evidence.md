# Evidence (spike, 2026-12-17/18, offline clone D:/tmp/smarttest-spike)

Prototype: `spike-selector/proto.mjs` in the clone (graph: tokenize via repo `lib/import-specifiers.mjs`,
four edge classes, reverse BFS, fail-open, gate-scope intersection). Spike artifacts live in the clone;
this file carries the numbers. Reviewer re-verification (2026-12-18, runs spec-review-cbtg-mxsl1w3p-e74658
and spec-review-cbtg-2-mxslippm-416ae7) recomputed the fault injection, shape table, mechanism coverage,
gate-set equality and baselines; findings below include the reviewers' corrections.

## Selection sizes by diff shape (final proto, post-fix)

| shape | selection |
|---|---|
| beads-only | 0 tests |
| docs-only (CAMPAIGN.md) | 7 |
| extensions/pi-agile/launch.ts | 15 raw / 12 after gate-scope intersection (drops release-check + pi-rpc-taskflow-host + pi-rpc-taskflow-supervisor via the index.ts edge) |
| mvp/scripts/merge.mjs | 25 |
| flow def agile-focus-worktree.ts | 27 |
| single test file | 1 |
| tests/blocks.mjs | FULL (fail-open) |

Mechanism coverage: 43 mechanism files. Zero-coverage from test edges in the REPO tree: 6 files —
the spike clone's five names (diff-final, fix-noop, incremental-diff, recheck, snapshot) plus
reviewer-json.mjs (added after the clone). The drift guard excludes its own pin file from coverage
sources so a pin cannot self-cover a mechanism.

## Historical trees (observation, not a miss measurement)

On five historical commit trees the full gate was run: four trees fail only `vendor-taskflow.test.mjs`
(stale vendored tarballs; red on the target tree, fixed later at aed9d90), one tree (97a60fd, beads-only)
is green. No tree went red because of its own change. The miss computation previously reported here was
VACUOUS: the replay TAP parser did not normalize Windows backslashes and returned empty failure sets on
all five TAPs, and the runs used the pre-fix proto (final proto gives sel=42 on 8fe95d9, not 36).

**Re-run (2026-12-18, final library `tests/gate-select.mjs` + wrapper `tapFailures`, task 3.3).**
The parser is proven non-vacuous: a synthetic failing TAP yields exactly `tests/failing.test.mjs`, and the
saved mutation TAPs parse to 17 and 16 files, matching the fault-injection rows above. Replay per tree:
4556e15 sel=3 / miss=[vendor-taskflow]; 642b718 sel=0 / miss=[vendor-taskflow]; 74aa476 sel=0 /
miss=[vendor-taskflow]; 97a60fd green / no miss; 8fe95d9 predates `tests/blocks.mjs`, so the library
cannot load on that tree and the wrapper's `selector-crash` fail-open (full gate) is the correct
behaviour there. All four misses are pre-existing repo-state reds (vendor staleness), not change-induced:
the change sets (5/2/3 files) touch nothing vendor-related. Consequence for shadow recording (task 3.2):
a recorded miss counts toward the switch decision only when the failing file was green in the previous
full-gate baseline; pre-existing reds are classified separately so the metric stays meaningful.
Fault injection below is the load-bearing proof for change-induced misses.

## Fault injection (mutation = module-level throw under TF_MUTATE=1, full gate run; final proto)

First graph had miss=3 on merge.mjs (apply-conflicts, apply-owner, merge-git-error). Causes:
`runPhase('focus-merge')` literals (phase-runner dispatches by runtime path) and relative
`new URL('../docs/.../merge.mjs')` literals. Both rules added; phase-name rule restricted to
`runPhase(` arguments because bare `merge` is a git subcommand (unrestricted match inflated
merge.mjs selection 21→55).

| mutation | failures | selection | miss | wall |
|---|---|---|---|---|
| merge.mjs | 62 tests / 17 files | 25 | 0 | 209s |
| phase-runner.mjs | 16 files | 41 | 0 | 218s |

Reviewer re-ran the miss computation against the saved TAPs and reproduced both rows exactly.

## Measured selection runs (clean tree, concurrency 6; final proto)

| shape | select compute | run |
|---|---|---|
| beads | 0-1 ms | none (zero tests; iteration = wrapper overhead ~1-3s) |
| merge.mjs (25 files) | 1 ms | 93.6s, green |
| launch.ts (15 raw → 12 after intersection) | 0 ms | 127.9s raw (includes release-check ~78s and 2 pi-rpc files); post-intersection wall not measured — shadow mode records it |

The launch leak: raw selection pulled out-of-gate files via path literals (release-check ~78s, excluded
from the gate, plus two pi-rpc integration files) and release-check failed 2 tests in the clone for
environment reasons. Hence the wrapper intersects selection with the gate file set (requirement 2).

## Baseline wall

Observed spread 155-412s across clean `npm run test:unit` runs (reviewer's fresh run at HEAD 5b9ebe3:
412s, 942 tests, 2 skipped; earlier spike runs 155-218s). Wall varies widely with machine state and the
155s floor has no saved-log provenance; wall and test-count figures elsewhere in this file are cited
samples, not constants. The switch decision uses multiple shadow samples (task 3.2), not a single
baseline. The spread strengthens the motivation: the variance itself is evidence that a fixed-cost
assumption is wrong.

## Selection-run walls caveat

The 93.6s / 127.9s / 209s / 218s figures are cited samples from the spike session; no saved logs exist
in the clone. Re-running would not stabilize them under the baseline variance; shadow mode (task 3.2) is
the measurement path for the switch decision.

## Decision record (owner, 2026-12-18)

Options presented: (a) accept the narrowing conditioned on shadow miss=0; (b) leaves stay on the
full gate, wrapper manual-only; (c) restore a per-merge post-merge gate; (d) one blocking full
gate at campaign end. Owner chose **(a) + (d)**: the narrowing is accepted, and the campaign
end gate exists but is **off by default, enabled by flag** (`TF_MVP_END_GATE=1`), with the
enabling conditions written into `docs/CAMPAIGN.md` and the AGENTS.md pipeline table — because
not every project this engine campaigns has change-based selection implemented, so the flag is
per-project opt-in rather than a global posture.

## Rejected alternative

SmartTest 1.2.0 (`@tkmremi/smarttest`): graph resolves the subprocess boundary (merge.mjs → 22
protecting tests), but its selection is invariant to change shape (fixed 46-file set on beads/docs/
br-sync/merge commits, 76% of heavy serial time) because data-literal false positives dominate;
its runners[].patterns cannot express the gate extglob. Custom selector keeps beads-class at 0.

## Review record (campaign-end gate increment, 2026-12-18)

- Reviewer run `endgate-review-mxsqiw49-dc3857` (reviewer agent, vllm-router/qwen4-35b-a3b, 60
  turns): **ГОДЕН / APPROVED, no blockers**. Independently verified: blocking semantics (script
  phase nonzero exit fails the run; stub wrapper exit 7 propagated), topo order in both modes,
  cwd=repo on the merged tree, no env leak into leaf gates (flag is argv-based), timeout headroom
  3.64× vs worst observed gate wall, all three skip paths, docs match the spec requirement, and
  break tests in scratch repos. Gates re-run independently: 960 / 958 pass / 0 fail / 2 skipped.
- Minors fixed in the landing commit: M1 duplicate "3" numbering in CAMPAIGN.md (old items shifted
  to 4-7), M2 flag-on propagation pin added (stub wrapper exit 7), M3 AGENTS.md table command
  wording (phase script spawns the wrapper; not an npm form), M4 epic-mode concurrency note,
  M5 child spawn timeout 1_400_000 < phase timeout 1_500_000.
- Accepted without change: M6 (task mode with all leaves failed runs the gate on the unmerged
  tree — campaign already failed, noise only) and M7 (wrapper present but broken crashes
  cryptically — fail-closed is defensible for a blocking gate).
- Owner follow-up (2026-12-18): the enable channel is the `agile_run` option `endGate` (baked as
  the phase's `--end-gate` argv flag), not a bare env variable; `TF_MVP_END_GATE=1` remains only
  for manual wrapper runs outside a campaign. Spec requirement, CAMPAIGN.md item 3, the AGENTS.md
  table row and the pins were updated in the same pass (schema argument `endGate`, launch plumbing,
  argv enable + env hand-off to the wrapper child).

## Focus-round shadow evidence + deviation record (2026-12-19, owner orchestration directive)

Task 3.2 switch evidence, recorded per the owner orchestration directive of 2026-12-19:

- **Deviation:** the campaign-cycle shadow vehicle (one campaign cycle of `--shadow` rounds) is
  superseded by a focus-round shadow run plus the fault-injection pins. The campaign-cycle vehicle
  was not run for this switch; the F1 focus-round gate ran `npm run test:gate -- --shadow`
  at commit 9505725 instead.
- **F1 focus-round shadow round: 0 misses, green.** Artifact `shadow.jsonl` (this change's
  directory, committed at 9505725): `mode=select`, `selection=11`, `failures=0`, `misses=[]`,
  base `merge-base origin/main@cc091bc`, ts 2026-12-19T08:20:14Z. Green rounds record nothing —
  misses are observable only on red rounds (requirement "Shadow evidence gates the testCommand
  switch").
- **Fault-injection pins (miss=0):** `tests/gate-select.test.mjs` pins the fault-injection miss
  set — a merge.mjs change selects the three historically-missed tests (runPhase dispatch +
  relative URL literals) and stays bounded (≤30); the recorded fault-injection runs keep miss=0
  (merge.mjs: 62 failures / 17 files contained in selection 25; phase-runner.mjs: 16 files
  contained in selection 41 — table above).
- Precondition for the guidance flip (task 3.2) met. The flip lands in this round together with
  the epic-branches task 4.1 scheduling rule (same guidance files: `docs/CAMPAIGN.md`,
  `AGENTS.md`, `skills/agile-solve/SKILL.md`).