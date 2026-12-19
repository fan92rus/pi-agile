import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { attachLaunchedRun, getTaskflowHost, taskflowLaunchTool, DEFAULT_WAIT_TIMEOUT_MS } from "../extensions/pi-agile/taskflow-launch.ts";
import { createDetachedRunView } from "../node_modules/pi-taskflow/dist/detached-view.js";
import { runLaunch } from "../extensions/pi-agile/launch.ts";

// Launch-time prune hook stub: the default script scans real worktree roots, tests stay hermetic.
const NOOP_PRUNE = path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

function fixture() {
  const calls = [];
  const responses = {
    launch: { runId: "run-1", state: { status: "running" }, child: { pid: 42 } },
    attach: undefined,
    status: { runId: "run-7", status: "running" },
    wait: { runId: "run-7", status: "completed" },
    stop: { runId: "run-7", status: "running" },
  };
  const host = Object.fromEntries(Object.keys(responses).map((method) => [method, (...args) => {
    calls.push({ method, args });
    return responses[method];
  }]));
  host.listRuns = () => [];
  let factoryArgs;
  const run = taskflowLaunchTool("pi-facade", { cwd: "/repo", ui: "fake-ui" }, (...args) => {
    factoryArgs = args;
    return host;
  });
  return { calls, host, run, getFactoryArgs: () => factoryArgs };
}

test("attachLaunchedRun retries once and names persistent or missing-UI failures", async () => {
  const fx = fixture();
  let attempts = 0;
  fx.host.attach = async () => { attempts++; if (attempts === 1) throw new Error("transient"); };
  await attachLaunchedRun(fx.host, "run-x", "fake-ui");
  assert.equal(attempts, 2, "one retry is enough for a transient attach failure");

  const dead = { ...fx.host, attach: async () => { throw new Error("view rejected"); } };
  await assert.rejects(attachLaunchedRun(dead, "run-y", "fake-ui"), /Cannot attach campaign run-y.*view rejected/);
  await assert.rejects(attachLaunchedRun(dead, "run-z", undefined), /no live UI is available/);
});

test("constructs host with the public facade and forwards cwd/ui", async () => {
  const fx = fixture();
  const result = await fx.run({ flow: "saved-flow", args: { task: "one" }, ownership: "detached" });
  assert.deepEqual(fx.getFactoryArgs(), ["pi-facade", { cwd: "/repo" }]);
  assert.deepEqual(fx.calls, [{ method: "launch", args: [{ flow: "saved-flow", args: { task: "one" }, ownership: "detached", attachUi: "fake-ui" }] }]);
  assert.deepEqual(result, { ok: true, result: { runId: "run-1", state: { status: "running" } } });
});

test("does not forward untrusted inline flow definitions", async () => {
  const fx = fixture();
  const untrusted = { phases: [] };
  await fx.run({ flow: "saved-flow", define: untrusted, defineFile: "untrusted.json", args: {} });
  assert.deepEqual(fx.calls[0], { method: "launch", args: [{ flow: "saved-flow", args: {}, ownership: undefined, attachUi: "fake-ui" }] });
});

test("delegates attach, status, wait and stop with a positional run id and UI", async () => {
  const fx = fixture();
  // Session-owned wait is now a capped status poll (no unbounded host.wait): let the run finish at once.
  fx.host.status = (runId) => {
    fx.calls.push({ method: "status", args: [runId] });
    return { runId, status: "completed" };
  };
  for (const [action, result] of [["attach", { attached: true }], ["status", { status: "completed" }], ["wait", { status: "completed" }], ["stop", { status: "running" }]]) {
    assert.deepEqual(await fx.run({ action, runId: "run-7" }), { ok: true, result: { runId: "run-7", ...result } });
  }
  assert.deepEqual(fx.calls, [
    { method: "status", args: ["run-7"] }, // attach validates the run before passing it to the view
    { method: "attach", args: ["run-7", "fake-ui"] },
    { method: "status", args: ["run-7"] }, // status action
    { method: "status", args: ["run-7"] }, // wait: detached check
    { method: "status", args: ["run-7"] }, // wait: first capped poll, already finished
    { method: "stop", args: ["run-7"] },
  ]);
});

test("wait on a detached run warns without blocking on host.wait", async () => {
  const fx = fixture();
  fx.host.status = (runId) => {
    fx.calls.push({ method: "status", args: [runId] });
    return { runId, status: "running", detached: true };
  };
  assert.deepEqual(await fx.run({ action: "wait", runId: "run-7" }), {
    ok: true,
    result: {
      severity: "warning",
      runId: "run-7",
      state: { runId: "run-7", status: "running", detached: true },
      message: "wait on a detached run starves contact_supervisor asks (idle-watchdog kills workers). Use terminal wakeup / agile_status polling between turns instead; stop is available for emergencies.",
    },
  });
  assert.deepEqual(fx.calls, [{ method: "status", args: ["run-7"] }]);
});

test("wait on a session-owned run polls status under the default cap and returns when the run finishes", async () => {
  const fx = fixture();
  let checks = 0;
  fx.host.status = (runId) => {
    fx.calls.push({ method: "status", args: [runId] });
    return { runId, status: checks++ < 1 ? "running" : "completed" };
  };
  assert.deepEqual(await fx.run({ action: "wait", runId: "run-7" }), {
    ok: true,
    result: { runId: "run-7", status: "completed" },
  });
  assert.deepEqual(fx.calls, [
    { method: "status", args: ["run-7"] }, // detached check
    { method: "status", args: ["run-7"] }, // first capped poll: already finished
  ]);
});

test("wait on a session-owned run expires at the default cap with a clear error", async (t) => {
  const fx = fixture();
  assert.equal(DEFAULT_WAIT_TIMEOUT_MS, 14400000, "the documented default cap is four hours");
  const previous = process.env.PI_AGILE_WAIT_TIMEOUT_MS;
  process.env.PI_AGILE_WAIT_TIMEOUT_MS = "30";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_AGILE_WAIT_TIMEOUT_MS;
    else process.env.PI_AGILE_WAIT_TIMEOUT_MS = previous;
  });
  const result = await fx.run({ action: "wait", runId: "run-7" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /timed out waiting for run run-7 after 30 ms/);
  assert.ok(fx.calls.length >= 2, "the run was polled until the cap expired");
});

test("wait with a deadline checks status without treating timeoutMs as the host poll interval", async () => {
  const fx = fixture();
  const input = { action: "wait", runId: "run-7", timeoutMs: 0 };
  assert.deepEqual(await fx.run(input), { ok: false, error: { message: "timed out waiting for run run-7 after 0 ms" } });
  assert.deepEqual(fx.calls, [
    { method: "status", args: ["run-7"] },
    { method: "status", args: ["run-7"] },
  ]);
  fx.host.status = () => ({ status: "completed" });
  assert.deepEqual(await fx.run(input), { ok: true, result: { status: "completed" } });
});

test("unknown actions return an error without stopping a run", async () => {
  const fx = fixture();
  assert.deepEqual(await fx.run({ action: "stpo", flow: "saved-flow", runId: "run-1" }), { ok: false, error: { message: "unsupported action: stpo" } });
  assert.deepEqual(fx.calls, []);
});

test("production host registration keys wake surfaces by the live session", async () => {
  const pi = {};
  const first = getTaskflowHost(pi, process.cwd(), { isIdle: () => true, sessionManager: { getSessionId: () => "session-a" } });
  const second = getTaskflowHost(pi, process.cwd(), { isIdle: () => true, sessionManager: { getSessionId: () => "session-b" } });
  assert.notStrictEqual(await first, await second);
});

test("agile_taskflow launch respects the shared idle-wake reservation", async (t) => {
  const key = Symbol.for("pi.idle-wake.v1");
  const reservations = globalThis[key] ?? (globalThis[key] = new WeakMap());

  for (const scenario of [
    { name: "fresh reservation from another extension in this session suppresses wake", owner: "current", sentAt: Date.now(), expected: 0 },
    { name: "fresh reservation from a different session is replaced and allows wake", owner: "foreign", sentAt: Date.now(), expected: 1 },
    { name: "expired same-session reservation allows wake", owner: "current", sentAt: Date.now() - 10_001, expected: 1 },
  ]) {
    await t.test(scenario.name, async () => {
      const manager = { getSessionId: () => "current" };
      reservations.set(manager, { sessionId: scenario.owner, sentAt: scenario.sentAt });
      const wake = { isIdle: () => true, sessionManager: manager };
      const calls = [];
      const pi = {
        sendMessage() {},
        sendUserMessage() { calls.push("sendUserMessage"); },
      };
      // The launch double delegates terminal handling to Taskflow's production detached view;
      // only process spawning is replaced. Its wake decision reads the shared reservation itself.
      const fx = fixture();
      fx.host.launch = async () => {
        createDetachedRunView({
          pi, ui: { setWidget() {}, setStatus() {} }, cwd: process.cwd(), runId: "run-1",
          isIdle: wake.isIdle, sessionManager: wake.sessionManager,
          load: () => ({ status: "completed", flowName: "test-flow", phases: {}, def: { phases: [] } }),
          setInterval: () => undefined, clearInterval() {},
        }).start();
        return { runId: "run-1", state: { status: "running" } };
      };
      const run = taskflowLaunchTool(pi, { cwd: "/repo", ui: "fake-ui" }, () => fx.host, wake);
      assert.deepEqual(await run({ flow: "agile-campaign-EPIC", ownership: "detached" }), {
        ok: true, result: { runId: "run-1", state: { status: "running" } },
      });
      assert.equal(calls.length, scenario.expected);
    });
  }
});

test("agile_run debug sets TASKFLOW_DEBUG only for the detached launch window", async () => {
  const original = process.env.TASKFLOW_DEBUG;
  try {
    const fx = fixture();
    const rows = {
      EPIC: { id: "EPIC", status: "open" },
      "TASK-1": { id: "TASK-1", status: "open", description: "Files: one.mjs\nAcceptance: passes" },
    };
    const run = async ([cmd, ...args]) => JSON.stringify(cmd === "show"
      ? args.slice(0, -1).map((id) => rows[id])
      : cmd === "list" ? [{ id: "TASK-1", parent: "EPIC" }] : []);
    let seen;
    fx.host.launch = async () => {
      seen = process.env.TASKFLOW_DEBUG;
      return { runId: "run-1", state: { status: "running" } };
    };
    const opts = { cwd: process.cwd(), ui: "fake-ui", run, pruneScript: NOOP_PRUNE, getHost: () => fx.host };
    await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test", debug: true }, opts);
    assert.equal(seen, "1", "host.launch must see the debug flag when the detached child is spawned");
    assert.equal(process.env.TASKFLOW_DEBUG, original, "the flag must not leak past launch");

    fx.host.launch = async () => {
      seen = process.env.TASKFLOW_DEBUG;
      return { runId: "run-1", state: { status: "running" } };
    };
    await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test" }, opts);
    assert.equal(seen, original, "normal campaigns must not inherit retention");
  } finally {
    if (original === undefined) delete process.env.TASKFLOW_DEBUG;
    else process.env.TASKFLOW_DEBUG = original;
  }
});

test("campaign start rejects host without listRuns/list", async () => {
  const fx = fixture();
  const { listRuns, ...host } = fx.host;
  const run = taskflowLaunchTool("pi-facade", { cwd: "/repo", ui: "fake-ui" }, () => host);
  const result = await run({ flow: "agile-campaign-EPIC", ownership: "detached" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /listRuns\(\) or list\(\)/);
});

test("agile_run schema exposes an optional orchestratorTarget", () => {
  const source = fs.readFileSync(new URL("../extensions/pi-agile/index.ts", import.meta.url), "utf8");
  assert.match(source, /orchestratorTarget:\s*Type\.Optional\(Type\.String\(\{\s*description:\s*"Session id campaign children should bridge to"\s*\}\)\)/);
});

test("runLaunch passes orchestratorTarget to host launch and preserves the default when absent", async () => {
  const fx = fixture();
  const rows = { EPIC: { id: "EPIC", status: "open" }, "TASK-1": { id: "TASK-1", status: "open", description: "Files: one.mjs\\nAcceptance: passes" } };
  const run = async ([cmd, ...args]) => JSON.stringify(cmd === "show"
    ? args.slice(0, -1).map((id) => rows[id])
    : cmd === "list" ? [{ id: "TASK-1", parent: "EPIC" }] : []);
  const original = process.env.PI_INTERCOM_SESSION_ID;
  const seen = [];
  fx.host.launch = async (...args) => { seen.push(process.env.PI_INTERCOM_SESSION_ID); return { runId: "run-1", state: { status: "running" } }; };
  const opts = { cwd: process.cwd(), run, pruneScript: NOOP_PRUNE, getHost: () => fx.host };
  try {
    await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test", orchestratorTarget: "supervisor-session", attachUi: false }, opts);
    assert.equal(seen[0], "supervisor-session");
    await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test", attachUi: false }, opts);
    assert.equal(seen[1], original, "absence leaves the current session environment unchanged");
  } finally {
    if (original === undefined) delete process.env.PI_INTERCOM_SESSION_ID;
    else process.env.PI_INTERCOM_SESSION_ID = original;
  }
});

test("campaign start sends the trusted inline definition directly to host.launch", async () => {
  const fx = fixture();
  const rows = {
    EPIC: { id: "EPIC", status: "open" },
    "TASK-1": { id: "TASK-1", status: "open", description: "Files: one.mjs\nAcceptance: passes" },
    "TASK-2": { id: "TASK-2", status: "open", description: "Files: two.mjs\nAcceptance: passes" },
  };
  const run = async ([cmd, ...args]) => JSON.stringify(cmd === "show"
    ? args.slice(0, -1).map((id) => rows[id])
    : cmd === "list" ? [{ id: "TASK-1", parent: "EPIC" }, { id: "TASK-2", parent: "EPIC" }] : []);
  const result = await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test" }, {
    cwd: process.cwd(), ui: "fake-ui", run, pruneScript: NOOP_PRUNE, getHost: () => fx.host,
  });
  assert.deepEqual(result.leafIds, ["TASK-1", "TASK-2"]);
  assert.equal(result.runId, "run-1");
  assert.deepEqual(fx.calls.map((call) => call.method), ["launch", "attach"]);
  const [{ args: [request] }, attachCall] = fx.calls;
  assert.deepEqual(Object.keys(request).sort(), ["attachUi", "define", "ownership", "timeoutMs"]);
  assert.equal(request.timeoutMs, 14400000, "start forwards the default campaign runtime cap to the host");
  assert.equal(request.ownership, "detached");
  assert.equal(request.attachUi, undefined);
  assert.deepEqual(attachCall.args, ["run-1", "fake-ui"]);
  assert.equal(result.attached, true);
  assert.equal(request.define.name, "agile-campaign-EPIC");
  const leaves = request.define.phases.filter((phase) => phase.type === "flow");
  assert.deepEqual(leaves.map((phase) => phase.def.args.issue.default), result.leafIds);
  assert.ok(leaves.every((phase) => phase.defTrusted === true && !phase.use));
  assert.ok(leaves.every((phase) => phase.def.phases.some((child) => child.id === "focus" && child.use === "agile-focus")),
    "each leaf is an agile-focus-worktree outer def composing the nested focus flow by reference");
});

test("run-control actions require runId and return a structured error", async () => {
  const fx = fixture();
  assert.deepEqual(await fx.run({ action: "wait", flow: "saved-flow" }), { ok: false, error: { message: "wait requires runId" } });
  assert.deepEqual(fx.calls, []);
});

test("host failures become structured errors for Error and non-Error values", async () => {
  const fx = fixture();
  fx.host.launch = async () => { throw new Error("host unavailable"); };
  assert.deepEqual(await fx.run({ flow: "saved-flow" }), { ok: false, error: { message: "host unavailable" } });
  fx.host.launch = async () => { throw "bad host"; };
  assert.deepEqual(await fx.run({ flow: "saved-flow" }), { ok: false, error: { message: "bad host" } });
});
