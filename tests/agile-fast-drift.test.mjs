// Drift + shape pins for the generated agile-fast def (OpenSpec change
// agile-fast-one-task-focus-path-without-the-plan-stage, capability agile-fast-runs).
//
// The committed docs/plans/taskflow-pilot/agile-fast.json is a build artifact of
// scripts/build-agile-fast-def.mjs, derived from the hand-written
// docs/plans/taskflow-pilot/agile-focus.json (the single source of truth for prompt text):
// whenever the source changes (phase set, prompt wording, args) the generated copy must be
// regenerated or this file goes red. Style: the saved-copy drift pin in
// tests/agile-focus-worktree-drift.test.mjs.
//
// Run: node --test tests/agile-fast-drift.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyTaskflow } from "taskflow-core/verify";
import {
  buildAgileFastDef,
  PLAN_OWNED_CLAUSES,
  PLAN_TOKEN,
  PROSE_MARKER,
  RUN_SENTINEL,
  SOURCE_FLOW_PATH,
  TARGET_FLOW_PATH,
} from "../scripts/build-agile-fast-def.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = JSON.parse(readFileSync(SOURCE_FLOW_PATH, "utf8"));
const committed = JSON.parse(readFileSync(TARGET_FLOW_PATH, "utf8"));

test("the committed fast def equals the regenerated def (single-source drift pin)", () => {
  assert.deepEqual(buildAgileFastDef(source), committed,
    "agile-fast.json drifts from its generator: run node scripts/build-agile-fast-def.mjs");
});

test("shape pins: no plan-* phase, zero plan tokens, empty work-author deps, surviving order", () => {
  const ids = committed.phases.map((entry) => entry.id);
  assert.deepEqual(ids, ["work-author", "work-gates", "work-review", "persist-verdict", "final"],
    "the five surviving phases in source order");
  for (const id of ids) {
    assert.ok(!id.startsWith("plan-"), `${id}: no plan-* phase id survives`);
  }
  const serialized = JSON.stringify(committed);
  assert.equal((serialized.match(PLAN_TOKEN) || []).length, 0, "zero {steps.plan- occurrences remain");
  const workAuthor = committed.phases.find((entry) => entry.id === "work-author");
  assert.deepEqual(workAuthor.dependsOn, [], "work-author loses both plan dependencies");
  const final = committed.phases.find((entry) => entry.id === "final");
  assert.deepEqual(final.dependsOn, ["work-review", "persist-verdict"], "final keeps its non-plan dependencies");
  // The surviving phase order equals the source order minus the dropped plan phases.
  const sourceOrder = source.phases.map((entry) => entry.id).filter((id) => !id.startsWith("plan-"));
  assert.deepEqual(ids, sourceOrder, "surviving phases keep the source order");
});

test("work-phase prompt text is byte-identical to the source modulo the documented replacements", () => {
  for (const phase of committed.phases) {
    if (typeof phase.task !== "string") continue;
    const original = source.phases.find((entry) => entry.id === phase.id);
    assert.ok(original, `${phase.id}: present in the source`);
    // Clause rewrites first (anchors carry source tokens), token replacement last; nothing else may
    // differ — that ordering is what the generator does, so the pin has to mirror it.
    let expected = original.task;
    for (const clause of PLAN_OWNED_CLAUSES.filter((entry) => entry.phase === phase.id)) {
      assert.ok(expected.includes(clause.find),
        `${phase.id}: the generator clause anchor is stale, update PLAN_OWNED_CLAUSES`);
      expected = expected.replace(clause.find, clause.replace);
    }
    expected = expected.replace(PLAN_TOKEN, PROSE_MARKER);
    assert.equal(phase.task, expected,
      `${phase.id}: prompt text drift beyond the documented replacements`);
  }
  // The script run arrays carry the sentinel, not the prose marker.
  const finalRun = committed.phases.find((entry) => entry.id === "final").run;
  assert.ok(finalRun.includes(`TF_MVP_PLAN_REVIEW_JSON=${RUN_SENTINEL}`),
    "the final phase binds the skip sentinel, not the prose marker");
  assert.equal(finalRun.some((entry) => typeof entry === "string" && entry.includes(PROSE_MARKER)), false,
    "no prose marker leaks into a run array");
});

// The defect this pins: replacing the {steps.plan-*} token left the SENTENCE that consumed it in
// place, so work-author still ordered "FIRST require plan authorization ... stop without editing
// implementation files" while the marker right above it said no agreement exists. Unsatisfiable:
// a literal child had to block every agile_fast run.
test("no unsatisfiable plan-authorization demand survives in the fast def", () => {
  for (const phase of committed.phases) {
    if (typeof phase.task !== "string") continue;
    assert.ok(!/FIRST require plan authorization/.test(phase.task),
      `${phase.id}: must not demand a plan-review verdict that never exists`);
    assert.ok(!/stop without editing implementation files/.test(phase.task),
      `${phase.id}: must not order a stop over a missing plan agreement`);
  }
  const workAuthor = committed.phases.find((entry) => entry.id === "work-author").task;
  assert.match(workAuthor, /No plan authorization is required in this mode/,
    "work-author states the no-agreement rule explicitly");
  assert.doesNotMatch(workAuthor, /board_read\('plan-agreement'\) and read/,
    "work-author must not tell the child to read a plan artifact that is never written");
  // The reviewer used to be sent to the same absent key and survived only on the "equivalent
  // authorization" clause; board_read answers null for an absent key without complaint, so the
  // wasted call and the reliance on inference both disappear with this pin.
  const workReview = committed.phases.find((entry) => entry.id === "work-review").task;
  assert.doesNotMatch(workReview, /board_read\('plan-agreement'\)/,
    "work-review must not query a key this mode never writes");
  assert.match(workReview, /No plan-agreement artifact exists here/,
    "work-review states the no-agreement rule explicitly");
});

test("the generator fails loudly when its clause anchor drifts from the source", () => {
  const drifted = structuredClone(source);
  const phase = drifted.phases.find((entry) => entry.id === "work-author");
  phase.task = phase.task.replace("FIRST require plan authorization", "first require authorization");
  assert.throws(() => buildAgileFastDef(drifted), /PLAN_OWNED_CLAUSES|no longer in/,
    "a stale anchor must fail the build, not ship the stale clause");
});

test("the fast def verifies cleanly: zero blocking issues, only the structural gate-exhaustion advisory", () => {
  const result = verifyTaskflow(committed);
  // Living-spec refinement (reported, not frozen): the spec's "zero issues" clause is
  // unachievable under the spec's own shape requirement — the five-phase def carries a single
  // gate (work-review) feeding final, so verifyTaskflow always emits the gate-exhaustion
  // ADVISORY (severity "warning", ok stays true): a block at work-review halts the flow with no
  // alternative route. That is the intended structure of the fast path; silencing the advisory
  // would need a flow-structure change the shape pins forbid. Repo convention
  // (tests/agile-focus-worktree-drift.test.mjs, taskflow-r0p rule): only error-severity issues
  // block; advisories are documented, not failures. The source flow keeps the strict zero-issue
  // gate at tests/agile-focus-openspec.test.mjs (it has two gate paths into final).
  assert.equal(result.ok, true, "verifyTaskflow must pass");
  const blocking = (result.issues || []).filter((issue) => issue.severity !== "warning");
  assert.deepEqual(blocking, [], "zero blocking (error-severity) issues");
  const advisories = (result.issues || []).filter((issue) => issue.severity === "warning");
  assert.ok(advisories.every((issue) => issue.category === "gate-exhaustion"),
    "the only advisory is the structural gate-exhaustion note (any new warning reddens this pin)");
});

test("the generated def ships with the package (installRoot flowSource resolution)", () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("docs/plans/taskflow-pilot/agile-fast.json"),
    "package.json files must list the generated def (focus-launch resolves flowSource from the install root)");
});

test("CAMPAIGN.md documents the two modes with the measurements and the design-error risk", () => {
  const doc = readFileSync(path.join(repoRoot, "docs", "CAMPAIGN.md"), "utf8");
  assert.ok(doc.includes("agile_fast") && doc.includes("agile_focus"), "both tools are named");
  assert.ok(/32\s?%/.test(doc), "the measured plan-stage share of leaf wall time is documented");
  assert.ok(/542\s?s/.test(doc), "the measured absolute plan-stage cost is documented");
  assert.ok(/design error/i.test(doc), "the design-error risk of dropping plan-review is documented");
});
