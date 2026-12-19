import test from "node:test";
import assert from "node:assert/strict";
import { isAbsolute, resolve } from "node:path";
import { runLaunch } from "../extensions/pi-agile/launch.ts";
import { taskflowLaunchTool } from "../extensions/pi-agile/taskflow-launch.ts";

// A detached launch resolves the Pi CLI entry before spawning (br pi-agile-tn2). Inside `node --test`
// argv[1] is this test file, so pin the entry: the launch contract under test is the campaign, not
// the lookup itself (tests/pi-entry.test.mjs covers that with injected probes).
process.env.PI_TASKFLOW_PI_ENTRY ||= "/test/pi-coding-agent/dist/cli.js";
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

const base = { epic: "E", testCommand: "npm test" };
// Launch-time prune hook stubs: the default script scans real roots, so tests inject stubs.
const noopPrune = resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
const failPrune = resolve(process.cwd(), "tests/fixtures/fail-prune.mjs");
const slowPrune = resolve(process.cwd(), "tests/fixtures/slow-prune.mjs");

function fixture({ empty = false } = {}) {
  const epic = { id: "E", title: "Campaign", status: "open" };
  const blocker = { id: "A", title: "Blocker", status: "open", description: "Файлы: a.js\nAcceptance: gate passes" };
  const dependent = {
    id: "B", title: "Dependent", status: "open", description: "Files: b.js\nAcceptance: gate passes",
    dependencies: [{ id: "A", dependency_type: "blocks" }],
  };
  const run = async ([command, ...args]) => {
    if (command === "show") return JSON.stringify(args.slice(0, -1).map((id) => ({ E: epic, A: blocker, B: dependent })[id]));
    if (command === "list" && args[0] === "--all") return JSON.stringify(empty ? [] : [{ ...dependent, parent: "E" }, { ...blocker, parent: "E" }]);
    assert.fail(`unexpected read: ${command} ${args.join(" ")}`);
  };
  const launches = [];
  const attaches = [];
  const order = [];
  const roots = [];
  const state = { runId: "campaign-run-42", status: "running" };
  const host = {
    listRuns() { return []; },
    async launch(request) {
      launches.push(request);
      order.push("launch");
      const child = {};
      child.self = child; // A child handle must not leak into JSON.
      return { runId: state.runId, state, child };
    },
    async attach(runId, ui) {
      attaches.push([runId, ui]);
      order.push("attach");
      return { attached: true };
    },
    status(runId) { return runId === state.runId ? state : undefined; },
  };
  const opts = { cwd: process.cwd(), run, ui: { setWidget() {} }, pruneScript: noopPrune, getHost: (cwd) => (roots.push(cwd), host) };
  return { launches, attaches, order, roots, opts, state, host };
}

test("plan keeps the dry-run snapshot and paths without touching the host", async () => {
  const { launches, roots, opts } = fixture();
  const plan = await runLaunch({ ...base, action: "plan" }, opts);
  assert.equal(plan.action, "plan");
  assert.equal(plan.cwd, opts.cwd);
  assert.ok(isAbsolute(plan.workflow));
  assert.deepEqual(plan.args.brTasks.map((leaf) => leaf.id), ["B", "A"]);
  assert.ok(Array.isArray(plan.warnings));
  assert.equal(Object.hasOwn(plan, "call"), false);
  assert.deepEqual(launches, []);
  assert.deepEqual(roots, []);
  assert.deepEqual(await runLaunch({ ...base, action: "plan" }, opts), plan, "plan stays an explicit read-only snapshot");
});

test("start launches a detached in-memory campaign and its runId is usable by the controls", async () => {
  const { launches, attaches, order, roots, opts, state, host } = fixture();
  const result = await runLaunch({ ...base, cwd: "campaign-repo", maxParallel: 2, launchTimeoutMs: 12345 }, opts);
  assert.equal(result.action, "start", "omitting action defaults to start");
  assert.equal(roots.length, 1);
  assert.equal(roots[0], resolve(opts.cwd, "campaign-repo"));
  assert.equal(launches.length, 1);
  const request = launches[0];
  assert.deepEqual(Object.keys(request).sort(), ["attachUi", "define", "ownership", "timeoutMs"]);
  assert.equal(request.ownership, "detached");
  assert.equal(request.timeoutMs, 12345, "explicit timeout reaches the actual host launch request");
  assert.equal(request.attachUi, undefined, "attachment is explicit after launch, not delegated to host.launch");
  assert.deepEqual(attaches, [[state.runId, opts.ui]]);
  assert.deepEqual(order, ["launch", "attach"], "attach must happen after launch and before return");
  assert.equal(result.attached, true);
  assert.equal(request.define.concurrency, 2);
  const [setupCheck, epicPrepare, a, b, integration, epicLand, endGate, guard, report] = request.define.phases;
  assert.deepEqual(request.define.phases.map((p) => p.id), ["repo-setup-check", "epic-prepare", "leaf-A", "leaf-B", "campaign-integration", "epic-land", "campaign-end-gate", "campaign-guard", "campaign-report"]);
  assert.equal(setupCheck.id, "repo-setup-check", "the campaign-start gate runs before any leaf/plan work");
  assert.deepEqual(epicPrepare.dependsOn, ["repo-setup-check"], "epic-prepare waits for the setup-file gate");
  assert.equal(epicPrepare.id, "epic-prepare", "an epic campaign prepares the epic branch + worktree first");
  assert.equal(epicLand.id, "epic-land", "an epic campaign lands the epic branch on master once at the end");
  // The engine spawns script phases with inherited env and raw argv: KEY=value pairs only become
  // env through phase-runner (script-audit r2 BLOCKER — direct node invocation killed every landing).
  assert.ok(epicLand.run.some((token) => token.endsWith("phase-runner.mjs")), "epic-land is routed through phase-runner");
  assert.ok(epicLand.run.includes("epic-land") && epicLand.run.some((t) => t.startsWith("TF_MVP_RUN_ID=")) && epicLand.run.some((t) => t.startsWith("TF_MVP_MERGE_LOCK=")), "epic-land env pairs go through phase-runner args");
  assert.equal(integration.type, "script", "integration runs once after the leaves merged");
  assert.deepEqual(integration.dependsOn, ["epic-land"]);
  assert.equal(integration.join, "any", "one failed leaf must not hide the merged tree's integration result");
  assert.equal(endGate.id, "campaign-end-gate", "the opt-in campaign-end blocking gate is its own phase");
  assert.deepEqual(endGate.dependsOn, ["epic-land"]);
  assert.equal(endGate.join, "any");
  assert.equal(report.join, "any", "the summary is written even when every leaf failed");
  assert.deepEqual(report.dependsOn, ["repo-setup-check", "epic-prepare", "leaf-A", "leaf-B", "campaign-integration", "epic-land", "campaign-end-gate", "campaign-guard"]);
  assert.deepEqual(a.dependsOn, ["repo-setup-check", "epic-prepare"],
    "H2: epic leaves wait for the setup gate AND epic-prepare (no prepare/epic-resolve race)");
  for (const phase of [a, b]) {
    assert.equal(phase.type, "flow");
    assert.equal(phase.defTrusted, true);
    assert.ok(phase.def.phases.length);
  }
  assert.equal(a.def.phases.find((phase) => phase.id === "focus").use, "agile-focus", "each leaf is an agile-focus-worktree outer def");
  assert.deepEqual(b.dependsOn, ["repo-setup-check", "epic-prepare", "leaf-A"]);
  assert.deepEqual(result.leafIds, ["A", "B"]);
  assert.equal(result.runId, state.runId);
  assert.deepEqual(JSON.parse(JSON.stringify(result)).state, state);
  const manage = taskflowLaunchTool({}, { cwd: result.cwd, ui: opts.ui }, () => host);
  assert.deepEqual(await manage({ action: "status", runId: result.runId }), { ok: true, result: state });
});

test("start accepts the same model for work and review", async () => {
  const { launches, attaches, opts } = fixture();
  const model = "vllm-router/qwen4-35b-a3b"; // flow-pinned: F1 guard refuses contradicting inputs
  const result = await runLaunch(
    { ...base, action: "start", workModels: [model], reviewModels: [model] },
    { ...opts, modelProbe: { list: () => model } },
  );
  assert.equal(result.action, "start");
  assert.equal(launches.length, 1, "same-model overlap must not block the host launch");
  assert.equal(attaches.length, 1);
  assert.ok(launches[0].define.phases.length > 0);
});

test("endGate:true reaches the persisted def through runLaunch (option forwarding pin)", async () => {
  const { launches, opts } = fixture();
  const result = await runLaunch({ ...base, action: "start", endGate: true }, opts);
  assert.equal(result.action, "start");
  assert.equal(launches.length, 1);
  const phase = launches[0].define.phases.find((entry) => entry.id === "campaign-end-gate");
  assert.ok(phase.run.includes("--end-gate"), "the launch option must bake the flag into the phase run");
});

test("runLaunch skips dead detached campaigns but rejects live and non-detached duplicates", async () => {
  const { opts, host, launches } = fixture();
  const originalKill = process.kill;
  try {
    process.kill = (pid) => { if (pid === 98765) { const error = new Error("dead"); error.code = "ESRCH"; throw error; } };
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-old", cwd: opts.cwd, detached: true, pid: 98765 }];
    await runLaunch({ ...base, action: "start" }, opts);
    assert.equal(launches.length, 1, "stale detached state does not block launch");
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-E", cwd: opts.cwd, detached: true, pid: 98766 }];
    process.kill = () => {};
    await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /live run .* already running/);
    process.kill = () => { const error = new Error("denied"); error.code = "EPERM"; throw error; };
    await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /live run .* already running/);
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-E", cwd: opts.cwd, detached: false }];
    await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /live run .* already running/);
    // A LIVE campaign for a DIFFERENT epic in the same repo must NOT block this launch (concurrent epics).
    process.kill = () => {};
    const beforeOther = launches.length;
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-other", cwd: opts.cwd, detached: true, pid: 98768 }];
    await runLaunch({ ...base, action: "start" }, opts);
    assert.equal(launches.length, beforeOther + 1, "a different epic's live campaign does not block a concurrent launch");
  } finally { process.kill = originalKill; }
});

test("taskflow launch duplicate guard skips dead detached runs and retains live/non-detached rejection", async () => {
  const originalKill = process.kill;
  const ctx = { cwd: process.cwd(), ui: {} };
  const host = { listRuns: () => [], async launch() { return { runId: "new", state: {} }; } };
  const manage = taskflowLaunchTool({}, ctx, () => host);
  try {
    process.kill = () => { const error = new Error("dead"); error.code = "ESRCH"; throw error; };
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-old", cwd: ctx.cwd, detached: true, pid: 98765 }];
    assert.equal((await manage({ flow: "agile-campaign-new" })).ok, true);
    process.kill = () => {};
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-new", cwd: ctx.cwd, detached: true, pid: 98766 }];
    await assert.rejects(async () => { const result = await manage({ flow: "agile-campaign-new" }); if (!result.ok) throw new Error(result.error.message); }, /live run .* already running/);
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-new", cwd: ctx.cwd, detached: false }];
    await assert.rejects(async () => { const result = await manage({ flow: "agile-campaign-new" }); if (!result.ok) throw new Error(result.error.message); }, /live run .* already running/);
    // A different campaign name running live in the same repo is allowed concurrently.
    process.kill = () => {};
    host.listRuns = () => [{ status: "running", flowName: "agile-campaign-other", cwd: ctx.cwd, detached: true, pid: 98768 }];
    assert.equal((await manage({ flow: "agile-campaign-new" })).ok, true);
  } finally { process.kill = originalKill; }
});

test("host without listRuns/list is rejected by the duplicate-run guard", async () => {
  const { opts, launches } = fixture();
  const host = { launch: async () => assert.fail("must not launch without duplicate-run protection") };
  await assert.rejects(runLaunch({ ...base, action: "start" }, { ...opts, getHost: () => host }), /listRuns\(\) or list\(\)/);
  assert.deepEqual(launches, []);
});

test("start with no leaves returns an actionable error before looking up the host", async () => {
  const { opts, roots } = fixture({ empty: true });
  await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /epic E has no eligible open br leaves/);
  assert.deepEqual(roots, []);
});

test("host failures reject the launch instead of returning a started result", async () => {
  const { opts, host } = fixture();
  host.launch = async () => { throw new Error("runner spawn failed"); };
  await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /runner spawn failed/);
  host.launch = undefined;
  host.start = () => assert.fail("must not use the spawn primitive as a public launch API");
  await assert.rejects(runLaunch({ ...base, action: "start" }, opts), /does not expose launch\(\).*sync/i);
});

test("start can skip UI attachment without launching in session ownership", async () => {
  const { opts, launches, attaches } = fixture();
  const result = await runLaunch({ ...base, action: "start", attachUi: false }, opts);
  assert.equal(launches[0].attachUi, undefined);
  assert.equal(launches[0].ownership, "detached");
  assert.deepEqual(attaches, []);
  assert.equal(Object.hasOwn(result, "attached"), false);
});

test("start fails closed when no live UI is available", async () => {
  const { opts, launches } = fixture();
  await assert.rejects(
    runLaunch({ ...base, action: "start" }, { ...opts, ui: undefined }),
    /no live UI is available to attach/,
  );
  assert.deepEqual(launches, [], "a missing UI must fail before the campaign is launched");
});

test("start retries a transient attach failure once", async () => {
  const { opts, host, attaches } = fixture();
  let attempts = 0;
  host.attach = async (runId, ui) => {
    attempts++;
    attaches.push([runId, ui]);
    if (attempts === 1) throw new Error("socket reset");
  };
  const result = await runLaunch({ ...base, action: "start" }, opts);
  assert.equal(attempts, 2);
  assert.equal(result.attached, true);
});

test("start names a persistent attach failure instead of returning a detached run", async () => {
  const { opts, host } = fixture();
  host.attach = async () => { throw new Error("view rejected"); };
  await assert.rejects(
    runLaunch({ ...base, action: "start" }, opts),
    /Cannot attach campaign campaign-run-42.*view rejected/,
  );
});

test("a persistent attach failure stops the just-launched run", async () => {
  const { opts, host } = fixture();
  const stopped = [];
  host.attach = async () => { throw new Error("view rejected"); };
  host.stop = (runId) => { stopped.push(runId); return { runId, status: "stopped" }; };
  await assert.rejects(
    runLaunch({ ...base, action: "start" }, opts),
    /launched run campaign-run-42 was stopped/,
  );
  assert.deepEqual(stopped, ["campaign-run-42"]);
});

test("a failing prune hook never blocks the launch", async () => {
  const { opts } = fixture();
  const result = await runLaunch({ ...base, action: "start" }, { ...opts, pruneScript: failPrune });
  assert.equal(result.runId, "campaign-run-42");
});

test("the prune hook is fire-and-forget: the launch never waits for the scan", async () => {
  const { opts } = fixture();
  const started = Date.now();
  const result = await runLaunch({ ...base, action: "start" }, { ...opts, pruneScript: slowPrune });
  assert.equal(result.runId, "campaign-run-42");
  const waited = Date.now() - started;
  assert.ok(waited < 5000, `the launch waited for the prune scan: ${waited}ms`);
});
