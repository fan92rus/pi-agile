// Regression tests for readEpic nonLeaves (2026-12-03): a closed placeholder child under a
// work leaf silently turned the leaf into a non-leaf and the campaign launched without it
// (live: taskflow-bk5.1 excluded taskflow-bk5 from epic taskflow-bza; three launches never
// selected it). readEpic must surface excluded children instead of dropping them silently.
//
import test from "node:test";
import assert from "node:assert/strict";

import { readEpic } from "../extensions/pi-agile/bd.ts";

/** In-memory bd runner: routes show/list calls to a fixture table. */
function fakeBd(issues) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  return async (args, _cwd) => {
    if (args[0] === "show") {
      const ids = args.slice(1).filter((a) => a !== "--json");
      return JSON.stringify(ids.map((id) => byId.get(id)).filter(Boolean));
    }
    if (args[0] === "list") {
      const parent = args[2];
      return JSON.stringify(issues.filter((i) => i.parent === parent).map((i) => ({ id: i.id })));
    }
    return "[]";
  };
}

const leaf = (id, parent) => ({ id, title: id, description: `Files: a.mjs\n\nAcceptance: works`, status: "open", dependencies: parent ? [{ id: parent, dependency_type: "parent-child" }] : [], parent });
const holder = (id, parent) => ({ ...leaf(id, parent), id, status: "closed", description: "x" });

test("readEpic: a leaf with a placeholder child is excluded AND reported in nonLeaves", async () => {
  const run = fakeBd([
    { id: "epic", title: "epic", description: "", status: "open", dependencies: [], parent: undefined },
    leaf("real-leaf", "epic"),
    { id: "work-leaf", title: "work-leaf", description: "Files: b.mjs\n\nAcceptance: works", status: "open", dependencies: [{ id: "epic", dependency_type: "parent-child" }], parent: "epic" },
    holder("work-leaf.1", "work-leaf"),
  ]);
  // child lookup: epic -> [real-leaf, work-leaf]; work-leaf -> [work-leaf.1]; others -> []
  const tree = await readEpic(run, "epic", ".");
  assert.deepEqual(tree.leaves.map((l) => l.id), ["real-leaf"], "work-leaf is not a leaf while it holds a child");
  assert.deepEqual(tree.nonLeaves, ["work-leaf"], "the exclusion is surfaced, not silent");
});

test("readEpic: a clean epic reports empty nonLeaves", async () => {
  const run = fakeBd([
    { id: "epic", title: "epic", description: "", status: "open", dependencies: [] },
    leaf("l1", "epic"),
    leaf("l2", "epic"),
  ]);
  const tree = await readEpic(run, "epic", ".");
  assert.deepEqual(tree.leaves.map((l) => l.id), ["l1", "l2"]);
  assert.deepEqual(tree.nonLeaves, []);
});
