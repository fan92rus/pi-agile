import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Unit tests inject a fake host and do not require the runtime pi-taskflow package.
const sourceUrl = new URL("../extensions/pi-agile/taskflow-launch.ts", import.meta.url);
const source = await fs.readFile(sourceUrl, "utf8");
const isolatedSource = source.replace(
  'import { createTaskflowHost } from "pi-taskflow/host";',
  'const createTaskflowHost = () => { throw new Error("unexpected default host"); };',
);
const tempModule = path.join(os.tmpdir(), `taskflow-launch-${process.pid}.ts`);
await fs.writeFile(tempModule, isolatedSource);
let taskflowLaunchTool;
try {
  ({ taskflowLaunchTool } = await import(`${pathToFileURL(tempModule).href}?test=${Date.now()}`));
} finally {
  await fs.rm(tempModule, { force: true });
}

const { buildLaunchPlan } = await import(new URL("../docs/plans/taskflow-pilot/campaign/make-campaign-flow.mjs", import.meta.url));

function fixture() {
  const calls = [];
  const responses = { start: { runId: "run-1" }, attach: { attached: true }, status: { state: "running" }, wait: { state: "done" }, stop: { stopped: true } };
  const host = Object.fromEntries(Object.keys(responses).map((method) => [method, async (input) => {
    calls.push({ method, input });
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
  assert.deepEqual(fx.getFactoryArgs(), ["pi-facade", { cwd: "/repo", ui: "fake-ui" }]);
  const result = await fx.run({ flow: "saved-flow", args: { task: "one" }, ownership: "detached" });
  assert.deepEqual(fx.calls, [{ method: "start", input: { flow: "saved-flow", args: { task: "one" }, ownership: "detached" } }]);
  assert.deepEqual(result, { ok: true, result: { runId: "run-1" } });
});

test("does not forward untrusted inline flow definitions", async () => {
  const fx = fixture();
  await fx.run({ flow: "saved-flow", definition: { steps: ["untrusted"] }, args: {} });
  assert.deepEqual(fx.calls[0], { method: "start", input: { flow: "saved-flow", args: {}, ownership: undefined } });
});

test("delegates attach, status, wait and stop with run id and timeout", async () => {
  const fx = fixture();
  for (const [action, extra] of [["attach", {}], ["status", {}], ["wait", { timeoutMs: 321 }], ["stop", {}]]) {
    const result = await fx.run({ action, flow: "ignored-for-run-control", runId: "run-7", ...extra });
    assert.deepEqual(result, { ok: true, result: fx.host[action] && (action === "attach" ? { attached: true } : action === "status" ? { state: "running" } : action === "wait" ? { state: "done" } : { stopped: true }) });
  }
  assert.deepEqual(fx.calls, [
    { method: "attach", input: { runId: "run-7" } },
    { method: "status", input: { runId: "run-7" } },
    { method: "wait", input: { runId: "run-7", timeoutMs: 321 } },
    { method: "stop", input: { runId: "run-7" } },
  ]);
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
  fx.host.start = async () => { throw new Error("host unavailable"); };
  assert.deepEqual(await fx.run({ flow: "saved-flow" }), { ok: false, error: { message: "host unavailable" } });
  fx.host.start = async () => { throw "bad host"; };
  assert.deepEqual(await fx.run({ flow: "saved-flow" }), { ok: false, error: { message: "bad host" } });
});
