import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { runLaunch } from "../extensions/pi-agile/launch.ts";

// Launch-time prune hook stub: the default script scans real worktree roots, tests stay hermetic.
const NOOP_PRUNE = path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

const epic = { id: "E", title: "Campaign", status: "open" };
const leaves = [
  { id: "A", title: "First", status: "open", description: "Файлы: a.js\nAcceptance: passes" },
  { id: "B", title: "Second", status: "open", description: "Файлы: b.js\nAcceptance: passes" },
];
const run = async ([command, ...args]) => {
  if (command === "show") return JSON.stringify(args.slice(0, -1).map((id) => ({ E: epic, A: leaves[0], B: leaves[1] })[id]));
  if (command === "list" && args.includes("--all")) return JSON.stringify([...leaves.map(({ id }) => ({ id, parent: "E" }))]);
  assert.fail(`unexpected br read: ${command}`);
};

test("start result stays compact and reports run status, leaf progress, and errors", async () => {
  const state = {
    runId: "run-compact",
    status: "running",
    // Deliberately mimic the large inline Taskflow definition on the host state.
    def: { phases: [{ id: "large", prompt: "campaign definition ".repeat(12_000) }] },
    phases: {
      "leaf-A": { status: "done" },
      "leaf-B": { status: "failed", error: "review failed" },
    },
  };
  const host = { listRuns: () => [], launch: async () => ({ runId: "run-compact", state }) };
  const result = await runLaunch({ epic: "E", testCommand: "npm test", attachUi: false }, {
    cwd: process.cwd(), run, pruneScript: NOOP_PRUNE, getHost: () => host,
  });

  const serialized = JSON.stringify(result);
  assert.ok(serialized.length < 2_000, `payload was ${serialized.length} chars`);
  assert.equal(result.runId, "run-compact");
  assert.equal(result.status, "running");
  assert.deepEqual(result.leaves, [
    { id: "A", status: "done" },
    { id: "B", status: "failed", error: "review failed" },
  ]);
  assert.deepEqual(result.errors, ["B: review failed"]);
  assert.deepEqual(result.state, { runId: "run-compact", status: "running" });
  assert.equal(serialized.includes("campaign definition"), false);
  assert.equal(serialized.includes('"def"'), false);
});
