import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withLock } from "../docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs";

/**
 * End-to-end RPC harness for the detached supervisor bridge.
 *
 * A real Pi RPC child loads the agile plugin and launches its `agile_taskflow`
 * tool. Only the host boundary is replaced: a module hook maps
 * `pi-taskflow/host` onto an adapter that delegates to the *installed* host,
 * detached-view renderer and taskflow-core store. A detached runner child
 * escalates with a `contact_supervisor`/`need_decision` ask, the RPC parent
 * observes it through the real host wait broker, replies, and the child
 * continues to a normal completed state. No LLM turn or br command is run.
 */
const fixturePath = fileURLToPath(new URL("./fixtures/pi-rpc-taskflow-supervisor.json", import.meta.url));
const fixture = JSON.parse(await fs.readFile(fixturePath, "utf8"));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginPath = fileURLToPath(new URL("../extensions/pi-agile/index.ts", import.meta.url));
const factoryUrl = pathToFileURL(fileURLToPath(new URL("../extensions/pi-agile/taskflow-launch.ts", import.meta.url))).href;
const suiteLock = process.env.TF_MVP_TEST_LOCK || path.join(os.tmpdir(), "pi-agile-test-suite.lock");

async function withMachineSuiteLock(run) {
  try {
    return await withLock(suiteLock, run, {
      waitMs: Math.min(Number(process.env.TF_MVP_TEST_LOCK_WAIT_MS) || 30000, 30000),
      ownerEnv: "TF_MVP_TEST_LOCK_OWNER",
    });
  } catch (error) {
    if (/timed out waiting for merge lock/.test(error.message)) {
      throw new Error(`machine busy: RPC supervisor test could not acquire suite lock ${suiteLock}`, { cause: error });
    }
    throw error;
  }
}

const existsFirst = (candidates) => candidates.find((candidate) => candidate && existsSync(candidate));

function moduleRoots() {
  const roots = [
    process.env.PI_RPC_HOST_MODULE_ROOT,
    path.join(os.homedir(), "AppData", "Roaming", "npm", "node_modules"),
    path.join(os.homedir(), ".pi", "agent", "npm", "node_modules"),
    ...(process.env.NODE_PATH ?? "").split(path.delimiter),
    ...(process.env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, "node_modules")),
  ];
  for (let dir = repoRoot; dir && path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    roots.push(path.join(dir, "node_modules"));
  }
  return [...new Set(roots.filter(Boolean))];
}

function findCli() {
  return existsFirst([
    process.env.PI_CLI_PATH,
    ...moduleRoots().map((root) => path.join(root, "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js")),
  ]);
}

function findPackageFile(relative) {
  return existsFirst(moduleRoots().map((root) => path.join(root, relative)));
}

function helperSource() {
  return `export default function rpcSupervisorHelper(pi) {
  const events = ${JSON.stringify(fixture.events)};
  const send = (customType, value) => pi.sendMessage({ customType, content: [{ type: "text", text: JSON.stringify(value) }], details: value }, { triggerTurn: false });
  const adapterUrl = process.env.PI_RPC_SUPERVISOR_ADAPTER;
  const factoryUrl = ${JSON.stringify(factoryUrl)};
  const runTool = async (args, ctx) => {
    const { taskflowLaunchTool } = await import(factoryUrl);
    const tool = taskflowLaunchTool(pi, { cwd: ctx.cwd, ui: ctx.ui });
    return tool(JSON.parse(args));
  };
  pi.registerCommand("rpc-supervisor-launch", {
    description: "Launch the agile plugin taskflow with a detached supervisor bridge",
    handler: async (args, ctx) => {
      try {
        const result = await runTool(args, ctx);
        send(events.launch, {
          ok: result.ok, result: result.result, error: result.error,
          tools: pi.getAllTools().map((tool) => tool.name),
        });
      } catch (error) {
        send(events.launch, { ok: false, error: { message: error.message } });
      }
    },
  });
  pi.registerCommand("rpc-supervisor-wait", {
    description: "Wait for the child's supervisor ask on the real host wait broker",
    handler: async (args, ctx) => {
      try {
        const adapter = await import(adapterUrl);
        const options = JSON.parse(args);
        const event = await adapter.waitForSupervisorEvent(pi, { cwd: ctx.cwd, timeoutMs: options.timeoutMs ?? 10000 });
        send(events.wait, { ok: true, event });
      } catch (error) {
        send(events.wait, { ok: false, error: { message: error.message } });
      }
    },
  });
  pi.registerCommand("rpc-supervisor-reply", {
    description: "Deliver the parent's decision to the detached child",
    handler: async (args, ctx) => {
      try {
        const adapter = await import(adapterUrl);
        const result = await adapter.replyToSupervisor(ctx.cwd, JSON.parse(args));
        send(events.reply, { ok: true, result });
      } catch (error) {
        send(events.reply, { ok: false, error: { message: error.message } });
      }
    },
  });
}
`;
}

function adapterSource() {
  return `import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const fixture = JSON.parse(fs.readFileSync(process.env.PI_RPC_SUPERVISOR_FIXTURE, "utf8"));
const hostUrl = pathToFileURL(process.env.PI_RPC_SUPERVISOR_HOST).href;
const coreUrl = pathToFileURL(process.env.PI_RPC_SUPERVISOR_CORE).href;
const { createTaskflowHost: realCreateTaskflowHost } = await import(hostUrl);
const { saveRun } = await import(coreUrl);

// The installed host owns the wait broker and the detached-view renderer. Only
// the user-facing wake-up is suppressed: in RPC mode it would start a fresh
// agent turn with no operator present.
const proxies = new WeakMap();
function hostPiFor(pi) {
  let proxy = proxies.get(pi);
  if (!proxy) {
    proxy = new Proxy(pi, {
      get(target, prop, receiver) {
        if (prop === "sendUserMessage") return undefined;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    proxies.set(pi, proxy);
  }
  return proxy;
}

const supervisorDir = (cwd) => path.join(cwd, ".taskflow-rpc");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const send = (pi, customType, value) => pi.sendMessage({
  customType,
  content: [{ type: "text", text: JSON.stringify(value) }],
  details: value,
}, { triggerTurn: false });

export async function waitForSupervisorEvent(pi, options = {}) {
  const host = realCreateTaskflowHost(hostPiFor(pi), { cwd: options.cwd, ownership: "detached" });
  return host.waitForEvent(options.timeoutMs ?? 10000);
}

export async function replyToSupervisor(cwd, input) {
  const ask = readJson(path.join(supervisorDir(cwd), "ask.json"));
  if (input.askId !== ask.askId) throw new Error("askId mismatch: " + input.askId + " !== " + ask.askId);
  if (input.answer !== fixture.supervisor.answer) throw new Error("unexpected supervisor answer: " + input.answer);
  const reply = {
    askId: input.askId, answer: input.answer, reason: ask.reason, from: "parent", at: Date.now(),
  };
  fs.writeFileSync(path.join(supervisorDir(cwd), "reply.json"), JSON.stringify(reply, null, 2));
  return reply;
}

export function createTaskflowHost(pi, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  const host = realCreateTaskflowHost(hostPiFor(pi), { cwd, ownership: "detached" });
  let pollTimer;
  let escalated = false;
  const stopPolling = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; }
  };
  pi.on?.("session_shutdown", stopPolling);

  return {
    async launch(input) {
      fs.appendFileSync(process.env.PI_RPC_SUPERVISOR_LAUNCH_LOG, JSON.stringify({
        event: "launch", ownership: input.ownership ?? null, flow: input.flow, at: Date.now(),
      }) + "\\n");
      if (input.ownership !== "detached") {
        throw new Error("synchronous launch rejected: contact_supervisor requires ownership=detached");
      }
      if (input.flow !== fixture.flow) throw new Error("unexpected flow: " + input.flow);
      fs.mkdirSync(supervisorDir(cwd), { recursive: true });
      const state = { ...fixture.runningState, cwd };
      saveRun(state);
      const contextPath = path.join(supervisorDir(cwd), "context.json");
      fs.writeFileSync(contextPath, JSON.stringify({ ...fixture, cwd, dir: supervisorDir(cwd) }, null, 2));
      const child = host.start(process.env.PI_RPC_SUPERVISOR_RUNNER, contextPath, {
        ...process.env,
        PI_RPC_SUPERVISOR_CONTEXT: contextPath,
        PI_RPC_SUPERVISOR_CORE: coreUrl,
      });
      state.pid = child.pid;
      saveRun(state);
      if (input.attachUi) host.attach(fixture.runId, input.attachUi);
      pollTimer = setInterval(() => {
        if (escalated) return;
        let ask;
        try { ask = readJson(path.join(supervisorDir(cwd), "ask.json")); }
        catch { return; }
        escalated = true;
        stopPolling();
        const event = {
          type: "intercom_ask", askId: ask.askId,
          message: ask.reason + ": " + ask.question, question: ask.question,
        };
        host.emitWaitEvent(event);
        send(pi, fixture.events.escalation, { ...ask, event });
      }, 50);
      return { runId: fixture.runId, state, child };
    },
    attach(runId, ui, options) { return host.attach(runId, ui, options); },
    status(runId) { return host.status(runId); },
    wait(runId, intervalMs) { return host.wait(runId, intervalMs); },
    stop(runId) { return host.stop(runId); },
  };
}
`;
}

function runnerSource() {
  return `import fs from "node:fs";
import path from "node:path";

const context = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { saveRun, readDetachedCancelRequest } = await import(process.env.PI_RPC_SUPERVISOR_CORE);
const dir = context.dir;
const supervisor = context.supervisor;
const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));

write("ask.json", {
  tool: supervisor.tool, reason: supervisor.reason, target: supervisor.target,
  question: supervisor.question, askId: supervisor.askId, timeoutMs: supervisor.timeoutMs,
  runId: context.runId, pid: process.pid, at: Date.now(),
});

const deadline = Date.now() + 30000;
let reply = null;
while (!reply && Date.now() < deadline) {
  if (readDetachedCancelRequest(context.cwd, context.runId)) {
    write("final.json", { ok: false, error: "cancelled", pid: process.pid });
    process.exit(2);
  }
  try { reply = JSON.parse(fs.readFileSync(path.join(dir, "reply.json"), "utf8")); }
  catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
}
if (!reply || reply.askId !== supervisor.askId || reply.answer !== supervisor.answer) {
  write("final.json", { ok: false, error: "bad-reply", reply, pid: process.pid });
  process.exit(3);
}
write("ack.json", {
  tool: supervisor.tool, reason: supervisor.reason, askId: supervisor.askId,
  answer: reply.answer, from: reply.from, pid: process.pid, at: Date.now(),
});
saveRun({ ...context.state, cwd: context.cwd });
write("final.json", { ok: true, supervisorToken: reply.answer, pid: process.pid, at: Date.now() });
process.exit(0);
`;
}

class RpcClient {
  constructor(child) {
    this.child = child;
    this.frames = [];
    this.waiters = new Set();
    this.buffer = "";
    this.stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      let newline;
      while ((newline = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (!line) continue;
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        this.frames.push(frame);
        for (const waiter of [...this.waiters]) waiter();
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { this.stderr += chunk; });
  }

  async command(record, timeoutMs = 30000) {
    const id = `rpc-${Math.random().toString(36).slice(2)}`;
    if (!this.child.stdin.write(`${JSON.stringify({ ...record, id })}\n`)) {
      await new Promise((resolve) => this.child.stdin.once("drain", resolve));
    }
    return this.waitFor((frame) => frame.type === "response" && frame.id === id, timeoutMs);
  }

  async waitFor(predicate, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const found = this.frames.find(predicate);
      if (found) return found;
      if (Date.now() >= deadline) {
        throw new Error(`RPC wait timed out; frames: ${this.frames.map((frame) => frame.type ?? frame.customType).join(",")}; stderr: ${this.stderr.slice(-500)}`);
      }
      await new Promise((resolve) => {
        const wake = () => { this.waiters.delete(wake); resolve(); };
        this.waiters.add(wake);
        setTimeout(() => { this.waiters.delete(wake); resolve(); }, 100).unref?.();
      });
    }
  }

  async close() {
    this.child.stdin.end();
    if (this.child.exitCode === null && this.child.signalCode === null) {
      await Promise.race([
        new Promise((resolve) => this.child.once("close", resolve)),
        new Promise((resolve) => setTimeout(() => { this.child.kill("SIGKILL"); resolve(); }, 5000)),
      ]);
    }
  }
}

const customTypeOf = (frame) => frame.message?.customType ?? frame.customType ?? frame.entry?.customType;
const textOf = (frame) => frame.message?.content?.find((part) => part.type === "text")?.text
  ?? frame.content?.find((part) => part.type === "text")?.text;

async function waitForProcessExit(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`detached supervisor child ${pid} survived the completed run`);
}

async function waitForFile(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const raw = await fs.readFile(file, "utf8").catch(() => "");
      try { return JSON.parse(raw); } catch { /* partial write */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${file}`);
}

async function forceKill(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try { process.kill(pid, 0); }
  catch { return; }
  try {
    if (process.platform === "win32") {
      const { spawnSync } = await import("node:child_process");
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch { /* already gone */ }
}

test("RPC supervisor bridge: child escalation, parent reply, completed finish, no sync launch or orphan", { timeout: 180000 }, async () => withMachineSuiteLock(async () => {
  const cli = findCli();
  assert.ok(cli, "Pi CLI entry point must be installed for the RPC harness");
  const renderer = findPackageFile(path.join("pi-taskflow", "dist", "render.js"));
  const hostModule = findPackageFile(path.join("pi-taskflow", "dist", "host.js"));
  const coreModule = findPackageFile(path.join("taskflow-core", "dist", "index.js"));
  const runnerModule = findPackageFile(path.join("pi-taskflow", "dist", "runner.js"));
  assert.ok(renderer && hostModule && coreModule && runnerModule, "installed pi-taskflow host, renderer, runner and taskflow-core are required");
  const { SUPERVISOR_TOOL_NAMES, PARENT_SUPERVISOR_TARGET, SUPERVISOR_TOOLS_GUIDANCE } =
    await import(pathToFileURL(runnerModule).href);
  assert.ok(SUPERVISOR_TOOL_NAMES.includes(fixture.supervisor.tool), "the installed runner must expose contact_supervisor");
  assert.equal(PARENT_SUPERVISOR_TARGET, fixture.supervisor.target);
  assert.ok(String(SUPERVISOR_TOOLS_GUIDANCE).includes(fixture.supervisor.reason));
  const { renderProgress } = await import(pathToFileURL(renderer).href);
  const plainTheme = { fg: (_color, text) => text, bold: (text) => text };
  const expectedLines = renderProgress(fixture.state, plainTheme).split("\n");
  assert.deepEqual(expectedLines, fixture.widgetLines, "fixture snapshot must match the canonical renderer");

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pi-rpc-supervisor-"));
  const rpcDir = path.join(tempRoot, ".taskflow-rpc");
  const runner = path.join(tempRoot, "supervisor-runner.mjs");
  const adapter = path.join(tempRoot, "host-adapter.mjs");
  const hooks = path.join(tempRoot, "hooks.mjs");
  const helper = path.join(tempRoot, "rpc-helper.mjs");
  const launchLog = path.join(tempRoot, "launches.jsonl");
  await fs.writeFile(runner, runnerSource());
  await fs.writeFile(adapter, adapterSource());
  await fs.writeFile(helper, helperSource());
  await fs.writeFile(hooks, `const adapterUrl = process.env.PI_RPC_SUPERVISOR_ADAPTER;
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "pi-taskflow/host") return { url: adapterUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
`);
  await fs.writeFile(path.join(tempRoot, "register.mjs"), `import { register } from "node:module";
register(new URL("./hooks.mjs", import.meta.url).href);
`);

  const child = spawn(process.execPath, [
    cli, "--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--no-mcp",
    "--no-context-files", "-e", helper, "-e", pluginPath,
  ], {
    cwd: tempRoot,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_PATH: moduleRoots().join(path.delimiter),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(path.join(tempRoot, "register.mjs")).href}`].filter(Boolean).join(" "),
      PI_RPC_SUPERVISOR_FIXTURE: fixturePath,
      PI_RPC_SUPERVISOR_HOST: hostModule,
      PI_RPC_SUPERVISOR_CORE: coreModule,
      PI_RPC_SUPERVISOR_RUNNER: runner,
      PI_RPC_SUPERVISOR_ADAPTER: pathToFileURL(adapter).href,
      PI_RPC_SUPERVISOR_LAUNCH_LOG: launchLog,
    },
  });
  let client;
  let supervisorPid;
  try {
    client = new RpcClient(child);
    const launchPrompt = await client.command({
      type: "prompt",
      message: `/rpc-supervisor-launch ${JSON.stringify({ flow: fixture.flow, args: {}, ownership: fixture.ownership })}`,
    });
    assert.equal(launchPrompt.success, true, launchPrompt.error);

    const launchFrame = await client.waitFor((frame) => customTypeOf(frame) === fixture.events.launch);
    const launchResult = JSON.parse(textOf(launchFrame));
    assert.equal(launchResult.ok, true, JSON.stringify(launchResult.error));
    assert.equal(launchResult.result.runId, fixture.runId);
    assert.equal(launchResult.result.state.status, "running");
    assert.equal(launchResult.result.state.detached, true);
    assert.ok(Number.isInteger(launchResult.result.state.pid) && launchResult.result.state.pid > 0);
    assert.ok(launchResult.tools.includes(fixture.toolName), "the real agile plugin tool must be registered in Pi");
    supervisorPid = launchResult.result.state.pid;

    const escalationFrame = await client.waitFor((frame) => customTypeOf(frame) === fixture.events.escalation);
    const escalation = JSON.parse(textOf(escalationFrame));
    assert.equal(escalation.tool, fixture.supervisor.tool);
    assert.equal(escalation.reason, fixture.supervisor.reason);
    assert.equal(escalation.target, fixture.supervisor.target);
    assert.equal(escalation.question, fixture.supervisor.question);
    assert.equal(escalation.askId, fixture.supervisor.askId);
    assert.equal(escalation.pid, supervisorPid);
    assert.equal(escalation.event.type, "intercom_ask");

    const waitPrompt = await client.command({
      type: "prompt",
      message: `/rpc-supervisor-wait ${JSON.stringify({ timeoutMs: 10000 })}`,
    });
    assert.equal(waitPrompt.success, true, waitPrompt.error);
    const waitFrame = await client.waitFor((frame) => customTypeOf(frame) === fixture.events.wait);
    const waitResult = JSON.parse(textOf(waitFrame));
    assert.equal(waitResult.ok, true, JSON.stringify(waitResult.error));
    assert.deepEqual(waitResult.event, escalation.event, "the escalation must be observable on the host wait broker");

    const replyPrompt = await client.command({
      type: "prompt",
      message: `/rpc-supervisor-reply ${JSON.stringify({ askId: fixture.supervisor.askId, answer: fixture.supervisor.answer })}`,
    });
    assert.equal(replyPrompt.success, true, replyPrompt.error);
    const replyFrame = await client.waitFor((frame) => customTypeOf(frame) === fixture.events.reply);
    const replyResult = JSON.parse(textOf(replyFrame));
    assert.equal(replyResult.ok, true, JSON.stringify(replyResult.error));
    assert.equal(replyResult.result.answer, fixture.supervisor.answer);
    assert.equal(replyResult.result.from, "parent");

    const ack = await waitForFile(path.join(rpcDir, "ack.json"));
    assert.equal(ack.tool, fixture.supervisor.tool);
    assert.equal(ack.reason, fixture.supervisor.reason);
    assert.equal(ack.askId, fixture.supervisor.askId);
    assert.equal(ack.answer, fixture.supervisor.answer);
    assert.equal(ack.from, "parent");
    assert.equal(ack.pid, supervisorPid, "the same detached child must continue after the reply");

    const final = await waitForFile(path.join(rpcDir, "final.json"));
    assert.equal(final.ok, true, JSON.stringify(final));
    assert.equal(final.supervisorToken, fixture.supervisor.answer);
    assert.equal(final.pid, supervisorPid);
    assert.ok(Number.isInteger(final.at));

    await client.waitFor((frame) =>
      frame.type === "extension_ui_request" && frame.method === "setWidget" &&
      String(frame.widgetKey ?? "") === `taskflow:detached:${fixture.runId}` &&
      JSON.stringify(frame.widgetLines) === JSON.stringify(expectedLines));
    await client.waitFor((frame) =>
      frame.type === "message_start" && customTypeOf(frame) === fixture.resultType, 15000);
    const resultFrames = client.frames.filter((frame) =>
      frame.type === "message_start" && customTypeOf(frame) === fixture.resultType);
    assert.equal(resultFrames.length, 1, `expected exactly one ${fixture.resultType}, got ${resultFrames.length}`);
    const resultText = textOf(resultFrames[0]);
    assert.equal(resultText, fixture.resultText);
    assert.equal(resultFrames[0].message?.details?.finalOutput, fixture.finalOutput);
    assert.equal(resultFrames[0].message?.details?.runId, fixture.runId);
    assert.equal(resultFrames[0].message?.details?.state?.status, "completed");
    assert.equal(resultFrames[0].message?.details?.state?.phases?.work?.supervisor?.answer, fixture.supervisor.answer);

    const launches = (await fs.readFile(launchLog, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(launches.length, 1, "exactly one launch must reach the host");
    assert.equal(launches[0].event, "launch");
    assert.equal(launches[0].flow, fixture.flow);
    assert.equal(launches[0].ownership, "detached");
    assert.ok(launches.every((entry) => entry.ownership !== "session"), "zero synchronous launches");

    await waitForProcessExit(supervisorPid);
    assert.equal(existsSync(path.join(rpcDir, "context.json")), true);
  } finally {
    if (client) await client.close();
    else child.kill("SIGKILL");
    await forceKill(supervisorPid);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try { await fs.rm(tempRoot, { recursive: true, force: true }); break; }
      catch (error) {
        if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
}));
