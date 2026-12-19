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

// Launch-time prune hook stub: the default script scans real worktree roots, tests stay hermetic.
const NOOP_PRUNE = path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
// Group 5 (task 5.1) additions: the detached worktree launch entry, the terminal failure notice
// builder and the base-flow invariants. Fixture pattern stays tests/launch-via-host.test.mjs.
import { FOCUS_WORKTREE_FLOW_PREFIX, formatTerminalFailureNotice, isFocusWorktreeFlow, taskflowLaunchTool } from "../extensions/pi-agile/taskflow-launch.ts";

// A detached launch resolves the Pi CLI entry before spawning (br pi-agile-tn2). Inside `node --test`
// argv[1] is this test file, so pin the entry (same pin as tests/launch-via-host.test.mjs).
process.env.PI_TASKFLOW_PI_ENTRY ||= "/test/pi-coding-agent/dist/cli.js";
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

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
  const opts = { cwd: process.cwd(), run, ui: { setWidget() {} }, pruneScript: NOOP_PRUNE, getHost: (cwd) => (roots.push(cwd), host) };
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

// --- group 5 (task 5.1): detached worktree launch entry, terminal failure notice, base flow ---

// Saved-flow launch through the existing adapter: host.launch records the request it receives.
function launchToolFixture() {
  const launches = [];
  const ui = { setWidget() {}, setStatus() {} };
  const host = {
    listRuns() { return []; },
    async launch(request) {
      launches.push(request);
      return { runId: "run-wt-1", state: { runId: "run-wt-1", status: "running" } };
    },
    async attach() { return { attached: true }; },
    status(runId) { return { runId, status: "running" }; },
  };
  const run = taskflowLaunchTool("pi-facade", { cwd: process.cwd(), ui }, () => host);
  return { launches, ui, run };
}

test("a detached agile-focus-worktree launch forwards the saved flow, args, ownership and the live UI", async () => {
  const { launches, ui, run } = launchToolFixture();
  const args = { issue: "pi-agile-worktree-impl-k2eg.10", taskText: "one task", push: false };
  const result = await run({ flow: "agile-focus-worktree", args, ownership: "detached" });
  assert.equal(result.ok, true);
  assert.equal(launches.length, 1, "exactly one host launch");
  assert.deepEqual(launches[0], { flow: "agile-focus-worktree", args, ownership: "detached", attachUi: ui });
  assert.deepEqual(Object.keys(launches[0]).sort(), ["args", "attachUi", "flow", "ownership"],
    "no worktree bindings and no inline define are forwarded");
  assert.ok(!("define" in launches[0]) && !("defineFile" in launches[0]), "the saved flow is launched by name only");
});

test("isFocusWorktreeFlow matches both worktree flow names and never the base flow", () => {
  assert.equal(FOCUS_WORKTREE_FLOW_PREFIX, "agile-focus-worktree");
  assert.equal(isFocusWorktreeFlow("agile-focus-worktree"), true);
  assert.equal(isFocusWorktreeFlow("agile-focus-worktree-focus-only"), true);
  assert.equal(isFocusWorktreeFlow("agile-focus"), false);
  assert.equal(isFocusWorktreeFlow("agile-campaign-E1"), false);
  assert.equal(isFocusWorktreeFlow(undefined), false);
});

test("the terminal failure notice keeps the campaign leaf text byte-identical", () => {
  const notice = formatTerminalFailureNotice({
    runId: "campaign-run-42",
    state: { flowName: "agile-campaign-E1", phases: { "leaf-A": { id: "leaf-A", status: "failed", error: "gate red" } } },
  });
  assert.equal(notice, "Campaign campaign-run-42: leaf phase failed\nPhase: leaf-A\nError: gate red");
  const noLeaf = formatTerminalFailureNotice({
    runId: "campaign-run-9", error: "runner died",
    state: { flowName: "agile-campaign-E2", phases: { plan: { id: "plan", status: "completed" } } },
  });
  assert.equal(noLeaf, "Campaign campaign-run-9: leaf phase failed\nPhase: unknown\nError: runner died");
});

test("the terminal failure notice names the first failed phase of a direct run", () => {
  const notice = formatTerminalFailureNotice({
    runId: "run-wt-7",
    state: {
      flowName: "agile-focus-worktree",
      phases: {
        "worktree-prepare": { id: "worktree-prepare", status: "completed" },
        focus: { id: "focus", status: "failed", error: "blocked by plan-review" },
        cleanup: { id: "cleanup", status: "pending" },
      },
    },
  });
  assert.equal(notice, "Run run-wt-7: agile-focus-worktree phase failed\nPhase: focus\nError: blocked by plan-review");
});

test("the terminal failure notice degrades to unknown without a failed phase", () => {
  const empty = formatTerminalFailureNotice({ runId: "run-x", state: { flowName: "agile-focus-worktree", phases: {} } });
  assert.equal(empty, "Run run-x: agile-focus-worktree phase failed\nPhase: unknown\nError: phase failed");
  const withDiagnostics = formatTerminalFailureNotice({
    runId: "run-y", diagnostics: ["line one", "line two"],
    state: { flowName: "agile-focus-worktree-focus-only", phases: {} },
  });
  assert.equal(withDiagnostics, "Run run-y: agile-focus-worktree-focus-only phase failed\nPhase: unknown\nError: line one\nline two");
});

test("agile_taskflow binds the failure watcher for detached worktree starts before the dedupe record", () => {
  const source = fs.readFileSync(path.join(repoRoot, "extensions", "pi-agile", "index.ts"), "utf8");
  const bindIdx = source.indexOf("await bindFailureWatcher(runCwd(params.cwd, params.runId, ctx.cwd))");
  const dedupeIdx = source.indexOf("attachedViews.add(detachedViewKey(ctx.sessionManager.getSessionId(), result.result.runId))");
  assert.ok(bindIdx !== -1, "the watcher bind for worktree starts exists");
  assert.ok(dedupeIdx !== -1 && bindIdx < dedupeIdx, "the watcher bind precedes the pinned dedupe record");
  assert.match(source, /if \(isFocusWorktreeFlow\(params\.flow\?\.trim\(\)\)\) await bindFailureWatcher/);
  assert.match(source, /const notice = formatTerminalFailureNotice\(\{/);
  assert.equal(source.includes("Campaign ${event.runId}: leaf phase failed"), false, "the inline campaign notice is gone");
  const launch = fs.readFileSync(path.join(repoRoot, "extensions", "pi-agile", "taskflow-launch.ts"), "utf8");
  assert.match(launch, /export const FOCUS_WORKTREE_FLOW_PREFIX = "agile-focus-worktree"/);
  assert.match(launch, /export function isFocusWorktreeFlow\(/);
  assert.match(launch, /export function formatTerminalFailureNotice\(/);
});

test("a direct saved agile-focus launch forwards only flow, args, ownership and the live UI", async () => {
  const { launches, ui, run } = launchToolFixture();
  const result = await run({ flow: "agile-focus", args: { taskText: "one task" }, ownership: "detached" });
  assert.equal(result.ok, true);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0], { flow: "agile-focus", args: { taskText: "one task" }, ownership: "detached", attachUi: ui });
  assert.equal(isFocusWorktreeFlow("agile-focus"), false, "the base flow is not a worktree flow");
});

test("the base agile-focus flow stays seven-phase with its negative statement and inherited log example", () => {
  const base = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json"), "utf8"));
  assert.equal(base.name, "agile-focus");
  assert.deepEqual(base.phases.map((entry) => entry.id),
    ["plan-author", "plan-review", "work-author", "work-gates", "work-review", "persist-verdict", "final"],
    "seven phases: no worktree, no commit, no push, no issue close");
  const workAuthor = base.phases.find((entry) => entry.id === "work-author");
  assert.ok(workAuthor.task.includes("D:/tmp/<name>.log"), "the inherited log example stays in work-author");
  const final = base.phases.find((entry) => entry.id === "final");
  assert.equal(final.type, "script", "the final summary phase is a script");
  const summaryScript = fs.readFileSync(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "final-summary.mjs"), "utf8");
  assert.ok(summaryScript.includes("no commit, push, `br close` or human approval was performed by the flow"),
    "the final-phase negative statement is unchanged (carried by the summary script's printed output)");
});