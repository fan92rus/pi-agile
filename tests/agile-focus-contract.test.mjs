import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contractShapeErrors, contractViolations } from "taskflow-core/contract";

const flowPath = new URL("../docs/plans/taskflow-pilot/agile-focus.json", import.meta.url);
const flow = JSON.parse(readFileSync(flowPath, "utf8"));
const phase = (id) => flow.phases.find((p) => p.id === id);

test("agile-focus review gates keep only verdict and blockers in the output contract", () => {
  for (const id of ["plan-review", "work-review"]) {
    const expect = phase(id).expect;
    assert.deepEqual(contractShapeErrors(expect), [], `${id}: expect shape`);
    assert.deepEqual(Object.keys(expect.properties).sort(), ["blockers", "verdict"], `${id}: informational fields are not validated`);
    assert.deepEqual(expect.required, ["verdict", "blockers"], `${id}: required fields unchanged`);
    assert.equal(expect.properties.blockers.items.type, "object", `${id}: blockers remain structured`);
    assert.deepEqual(expect.properties.blockers.items.required, ["item"], `${id}: blocker item remains required`);
  }
});

test("agile-focus review gates accept object and string minors/checks without weakening blockers", () => {
  for (const id of ["plan-review", "work-review"]) {
    const expect = phase(id).expect;
    const objectForm = {
      verdict: "pass",
      blockers: [],
      minors: [{ item: "citation", evidence: "file:12" }],
      checks: [{ name: "unit", ok: true }],
    };
    const stringForm = { verdict: "pass", blockers: [], minors: ["citation"], checks: ["unit ok"] };
    assert.deepEqual(contractViolations(objectForm, expect), [], `${id}: object informational fields`);
    assert.deepEqual(contractViolations(stringForm, expect), [], `${id}: string informational fields`);

    const stringBlocker = { verdict: "block", blockers: ["not structured"] };
    assert.ok(contractViolations(stringBlocker, expect).length > 0, `${id}: string blockers must still fail`);
  }
});

test("agile-focus reviewer prompts say informational fields are unvalidated", () => {
  for (const id of ["plan-review", "work-review"]) {
    const task = phase(id).task;
    assert.match(task, /`minors` and `checks` are informational only and may be strings or objects/, `${id}: prompt documents unvalidated fields`);
    assert.match(task, /blockers.*MUST contain objects/, `${id}: prompt still requires structured blockers`);
  }
});
