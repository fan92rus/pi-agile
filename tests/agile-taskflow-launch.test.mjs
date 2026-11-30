import test from "node:test";
import assert from "node:assert/strict";
import { taskflowLaunchTool } from "../extensions/pi-agile/taskflow-launch.ts";

const { buildLaunchPlan } = await import(new URL("../docs/plans/taskflow-pilot/campaign/make-campaign-flow.mjs", import.meta.url));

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
  let factoryArgs;
  const run = taskflowLaunchTool("pi-facade", { cwd: "/repo", ui: "fake-ui" }, (...args) => {
    factoryArgs = args;
    return host;
  });
  return { calls, host, run, getFactoryArgs: () => factoryArgs };
}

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
  for (const [action, result] of [["attach", { attached: true }], ["status", { status: "running" }], ["wait", { status: "completed" }], ["stop", { status: "running" }]]) {
    assert.deepEqual(await fx.run({ action, runId: "run-7" }), { ok: true, result: { runId: "run-7", ...result } });
  }
  assert.deepEqual(fx.calls, [
    { method: "status", args: ["run-7"] }, // attach validates the run before passing it to the view
    { method: "attach", args: ["run-7", "fake-ui"] },
    { method: "status", args: ["run-7"] },
    { method: "wait", args: ["run-7"] },
    { method: "stop", args: ["run-7"] },
  ]);
});

test("wait with a deadline checks status without treating timeoutMs as the host poll interval", async () => {
  const fx = fixture();
  const input = { action: "wait", runId: "run-7", timeoutMs: 0 };
  assert.deepEqual(await fx.run(input), { ok: false, error: { message: "timed out waiting for run run-7 after 0 ms" } });
  assert.deepEqual(fx.calls, [{ method: "status", args: ["run-7"] }]);
  fx.host.status = () => ({ status: "completed" });
  assert.deepEqual(await fx.run(input), { ok: true, result: { status: "completed" } });
});

test("unknown actions return an error without stopping a run", async () => {
  const fx = fixture();
  assert.deepEqual(await fx.run({ action: "stpo", flow: "saved-flow", runId: "run-1" }), { ok: false, error: { message: "unsupported action: stpo" } });
  assert.deepEqual(fx.calls, []);
});

test("launch plan builder returns exact host arguments for the saved flow", () => {
  assert.deepEqual(buildLaunchPlan("saved-flow", ["TASK-1", "TASK-2"]), {
    flow: "saved-flow",
    args: { taskIds: "TASK-1,TASK-2" },
    ownership: "detached",
  });
  assert.deepEqual(buildLaunchPlan("saved-flow", ["TASK-1"], "session"), {
    flow: "saved-flow",
    args: { taskIds: "TASK-1" },
    ownership: "session",
  });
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
