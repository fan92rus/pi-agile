// agile-focus-worktree group 4 (task 4.5): mergeModel in the agile_run/launch schema is validated
// against the live registry before any launch work — an unknown id fails before any br read and
// before the host launch (no run, hence no worktree creation). Fixture pattern:
// tests/launch-via-host.test.mjs (stubbed br run recording calls, in-memory host, getHost
// recorder, modelProbe { list: () => string }).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runLaunch } from "../extensions/pi-agile/launch.ts";

// A detached launch resolves the Pi CLI entry before spawning (br pi-agile-tn2). Inside `node --test`
// argv[1] is this test file, so pin the entry (same pin as tests/launch-via-host.test.mjs).
process.env.PI_TASKFLOW_PI_ENTRY ||= "/test/pi-coding-agent/dist/cli.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = { epic: "E", testCommand: "npm test" };

function fixture() {
  const epic = { id: "E", title: "Campaign", status: "open" };
  const blocker = { id: "A", title: "Blocker", status: "open", description: "Файлы: a.js\nAcceptance: gate passes" };
  const dependent = {
    id: "B", title: "Dependent", status: "open", description: "Files: b.js\nAcceptance: gate passes",
    dependencies: [{ id: "A", dependency_type: "blocks" }],
  };
  const run = async ([command, ...args]) => {
    if (command === "show") return JSON.stringify(args.slice(0, -1).map((id) => ({ E: epic, A: blocker, B: dependent })[id]));
    if (command === "list" && args[0] === "--all") return JSON.stringify([{ ...dependent, parent: "E" }, { ...blocker, parent: "E" }]);
    assert.fail(`unexpected read: ${command} ${args.join(" ")}`);
  };
  const launches = [];
  const attaches = [];
  const roots = [];
  const state = { runId: "campaign-run-42", status: "running" };
  const host = {
    listRuns() { return []; },
    async launch(request) {
      launches.push(request);
      const child = {};
      child.self = child; // A child handle must not leak into JSON.
      return { runId: state.runId, state, child };
    },
    async attach(runId, ui) {
      attaches.push([runId, ui]);
      return { attached: true };
    },
    status(runId) { return runId === state.runId ? state : undefined; },
  };
  const opts = { cwd: process.cwd(), run, ui: { setWidget() {} }, getHost: (cwd) => (roots.push(cwd), host) };
  return { launches, attaches, roots, opts, state, host };
}

test("an unknown mergeModel rejects naming mergeModel and the id, before any br read or host launch", async () => {
  const { opts, roots, launches } = fixture();
  const reads = [];
  const baseRun = opts.run;
  const recording = { ...opts, run: async (argv) => { reads.push(argv); return baseRun(argv); } };
  await assert.rejects(
    runLaunch({ ...base, action: "start", mergeModel: "no-such/merge-model" },
      { ...recording, modelProbe: { list: () => "zcode/glm-5.4" } }),
    (error) => {
      assert.match(error.message, /mergeModel/, "the error names mergeModel");
      assert.match(error.message, /no-such\/merge-model/, "the error names the missing id");
      return true;
    },
  );
  assert.deepEqual(reads, [], "no br read happens before the mergeModel check");
  assert.deepEqual(roots, [], "getHost is never called: no run, hence no worktree creation");
  assert.deepEqual(launches, []);
});

test("a known mergeModel launches normally", async () => {
  const { launches, attaches, opts } = fixture();
  const model = "zcode/glm-5.4";
  const result = await runLaunch({ ...base, action: "start", mergeModel: model }, { ...opts, modelProbe: { list: () => model } });
  assert.equal(result.action, "start");
  assert.equal(launches.length, 1, "the launch proceeds exactly as without it");
  assert.equal(attaches.length, 1);
  assert.ok(launches[0].define.phases.length > 0);
});

test("an absent mergeModel introduces no registry probe failure", async () => {
  const { launches, opts } = fixture();
  const result = await runLaunch({ ...base, action: "start" }, {
    ...opts,
    modelProbe: { list: () => { throw new Error("registry must not be probed without a model"); } },
  });
  assert.equal(result.action, "start");
  assert.equal(launches.length, 1, "the launch behaves as before this requirement");
});

test("the plan action forwards mergeModel into the args snapshot", async () => {
  const { opts } = fixture();
  const plan = await runLaunch({ ...base, action: "plan", mergeModel: "zcode/glm-5.4" }, opts);
  assert.equal(plan.args.mergeModel, "zcode/glm-5.4", "the dry-run snapshot never silently drops it");
  const without = await runLaunch({ ...base, action: "plan" }, opts);
  assert.equal(Object.hasOwn(without.args, "mergeModel"), false, "absent stays absent");
});

test("the agile_run schema registers mergeModel beside workModels/reviewModels", () => {
  const source = fs.readFileSync(path.join(repoRoot, "extensions", "pi-agile", "index.ts"), "utf8");
  const work = source.indexOf("workModels: Type.Optional");
  const review = source.indexOf("reviewModels: Type.Optional");
  const merge = source.indexOf("mergeModel: Type.Optional");
  assert.ok(work >= 0 && review >= 0 && merge >= 0, "all three schema fields are registered");
  assert.ok(merge > review, "mergeModel sits beside workModels/reviewModels");
});