import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * End-to-end RPC harness for the agile plugin's detached Taskflow launch.
 *
 * Pi is started as a real RPC child with extensions loaded from the repository.
 * A test-only helper command invokes the plugin's exported `taskflowLaunchTool`
 * factory; a module-resolution hook replaces only `pi-taskflow/host` with a
 * deterministic facade that writes real run-state files, emits the canonical
 * taskflow renderer's widget through ctx.ui and sends one terminal result
 * message. No LLM request, br command or repository mutation is involved.
 */
const fixture = JSON.parse(await fs.readFile(new URL("./fixtures/pi-rpc-taskflow-host.json", import.meta.url), "utf8"));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginPath = fileURLToPath(new URL("../extensions/pi-agile/index.ts", import.meta.url));
const factoryUrl = pathToFileURL(fileURLToPath(new URL("../extensions/pi-agile/taskflow-launch.ts", import.meta.url))).href;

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

function findRenderer() {
  return existsFirst(moduleRoots().map((root) => path.join(root, "pi-taskflow", "dist", "render.js")));
}

async function canonicalLines(renderer) {
  assert.ok(renderer, "the installed canonical pi-taskflow renderer is required");
  const { renderProgress } = await import(pathToFileURL(renderer).href);
  const plainTheme = { fg: (_color, text) => text, bold: (text) => text };
  return renderProgress(fixture.state, plainTheme).split("\n");
}

function helperSource() {
  const send = `const send = (customType, value) => pi.sendMessage({ customType, content: [{ type: "text", text: JSON.stringify(value) }], details: value }, { triggerTurn: false });`;
  return `import { pathToFileURL } from "node:url";
export default function rpcHostHelper(pi) {
  ${send}
  const runTool = async (args, ctx) => {
    const { taskflowLaunchTool } = await import(${JSON.stringify(factoryUrl)});
    const tool = taskflowLaunchTool(pi, { cwd: ctx.cwd, ui: ctx.ui });
    return tool(JSON.parse(args));
  };
  pi.registerCommand("rpc-host-launch", {
    description: "Launch the agile plugin's Taskflow tool through RPC",
    handler: async (args, ctx) => {
      try {
        const result = await runTool(args, ctx);
        send("rpc-host-tool-result", {
          ok: result.ok,
          result: result.result,
          error: result.error,
          tools: pi.getAllTools().map((tool) => tool.name),
        });
      } catch (error) {
        send("rpc-host-tool-result", { ok: false, error: { message: error.message } });
      }
    },
  });
  pi.registerCommand("rpc-host-stop", {
    description: "Stop the launched run through the agile plugin's Taskflow tool",
    handler: async (args, ctx) => {
      try {
        const result = await runTool(args, ctx);
        send("rpc-host-stop-result", result);
      } catch (error) {
        send("rpc-host-stop-result", { ok: false, error: { message: error.message } });
      }
    },
  });
  pi.registerCommand("rpc-host-render", {
    description: "Render an inline run state through the canonical taskflow renderer",
    handler: async (args) => {
      try {
        const renderer = process.env.PI_RPC_TASKFLOW_RENDERER;
        if (!renderer) throw new Error("PI_RPC_TASKFLOW_RENDERER is required for canonical widget lines");
        const { renderProgress } = await import(pathToFileURL(renderer).href);
        const plainTheme = { fg: (_color, text) => text, bold: (text) => text };
        const state = JSON.parse(args);
        send("rpc-host-render-result", { ok: true, rid: state.__rid ?? "", lines: renderProgress(state, plainTheme).split("\\n") });
      } catch (error) {
        send("rpc-host-render-result", { ok: false, error: { message: error.message } });
      }
    },
  });
}
`;
}

function shimSource() {
  return `import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const fixture = JSON.parse(fs.readFileSync(process.env.PI_RPC_HOST_FIXTURE, "utf8"));
const renderer = process.env.PI_RPC_TASKFLOW_RENDERER;
if (!renderer) throw new Error("PI_RPC_TASKFLOW_RENDERER is required for canonical widget lines");
const { renderProgress } = await import(pathToFileURL(renderer).href);
const plainTheme = { fg: (_color, text) => text, bold: (text) => text };
const widgetLines = () => renderProgress(fixture.state, plainTheme).split("\\n");

export function createTaskflowHost(pi, opts = {}) {
  const cwd = opts.cwd ?? process.cwd();
  let attachedUi;
  const key = fixture.widgetKeyPrefix + fixture.runId;
  const runDir = path.join(cwd, ".pi", "taskflows", "runs", fixture.flow);
  const stateFile = path.join(runDir, fixture.runId + ".json");
  const childFile = path.join(runDir, fixture.runId + ".child.json");
  const readState = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));

  return {
    async launch(input) {
      const ui = input.attachUi;
      attachedUi = ui;
      if (input.flow !== fixture.flow || input.ownership !== "detached") {
        throw new Error("unexpected launch input: " + JSON.stringify(input));
      }
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(fixture.state, null, 2));
      const child = spawn(process.execPath, ["-e", fixture.childScript], {
        cwd, detached: true, stdio: "ignore", windowsHide: true,
      });
      child.unref();
      fs.writeFileSync(childFile, JSON.stringify({
        pid: child.pid, runId: fixture.runId, flow: fixture.flow, ownership: input.ownership,
      }, null, 2));
      ui.setWidget?.(key, widgetLines(), { placement: "belowEditor" });
      ui.setStatus?.(key, fixture.flow + " › " + fixture.finalOutput);
      pi.sendMessage({
        customType: fixture.resultType,
        content: [{ type: "text", text: fixture.resultText }],
        details: { runId: fixture.runId, finalOutput: fixture.finalOutput, state: fixture.state },
      }, { triggerTurn: false });
      return { runId: fixture.runId, state: readState(), child };
    },
    attach(_runId, ui) {
      attachedUi = ui;
      ui.setWidget?.(key, widgetLines(), { placement: "belowEditor" });
    },
    status(runId) { return runId === fixture.runId ? readState() : undefined; },
    async wait(runId) { return this.status(runId); },
    stop(runId) {
      let info;
      try { info = JSON.parse(fs.readFileSync(childFile, "utf8")); }
      catch { return undefined; }
      if (runId !== info.runId) return undefined;
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(info.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else {
        try { process.kill(-info.pid, "SIGTERM"); }
        catch { try { process.kill(info.pid, "SIGTERM"); } catch { /* already gone */ } }
      }
      attachedUi?.setWidget?.(key, undefined);
      attachedUi?.setStatus?.(key, undefined);
      return readState();
    },
  };
}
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
    child.once("error", (error) => {
      error.rpcStartupFailure = true;
      this.spawnError = error;
      for (const waiter of [...this.waiters]) waiter();
    });
  }

  async send(record, id) {
    const command = { ...record, id };
    if (!this.child.stdin.write(`${JSON.stringify(command)}\n`)) {
      await new Promise((resolve) => this.child.stdin.once("drain", resolve));
    }
  }

  async command(record, timeoutMs = 30000) {
    const id = `rpc-${Math.random().toString(36).slice(2)}`;
    try {
      await this.send(record, id);
      return await this.waitFor((frame) => frame.type === "response" && frame.id === id, timeoutMs);
    } catch (error) {
      if (this.spawnError) throw this.spawnError;
      throw error;
    }
  }

  async waitFor(predicate, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const found = this.frames.find(predicate);
      if (found) return found;
      if (this.spawnError) throw this.spawnError;
      if (Date.now() >= deadline) {
        throw new Error(`RPC wait timed out; frames: ${this.frames.map((f) => f.type ?? f.customType).join(",")}; stderr: ${this.stderr.slice(-500)}`);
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
  assert.fail(`detached child ${pid} survived stop`);
}

async function retryStartupOnce(run) {
  try {
    return await run();
  } catch (error) {
    const startupFailure = error.rpcStartupFailure === true && (error.code === "ENOENT" || error.code === "ECONNREFUSED");
    if (!startupFailure) throw error;
    console.warn(`[rpc-test] retrying once after startup/transport failure: ${error.message}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return run();
  }
}

test("RPC launch through the real agile plugin shows canonical widget, one result and no orphan", { timeout: 180000 }, async () => retryStartupOnce(async () => {
  const cli = findCli();
  assert.ok(cli, "Pi CLI entry point must be installed for the RPC harness");
  const renderer = findRenderer();
  assert.ok(renderer, "the installed canonical pi-taskflow renderer is required");
  const expectedLines = await canonicalLines(renderer);
  assert.deepEqual(expectedLines, fixture.widgetLines, "fixture snapshot must match the canonical renderer");

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pi-rpc-host-"));
  const shim = path.join(tempRoot, "host-shim.mjs");
  const hooks = path.join(tempRoot, "hooks.mjs");
  const helper = path.join(tempRoot, "rpc-helper.mjs");
  await fs.writeFile(shim, shimSource());
  await fs.writeFile(hooks, `import { pathToFileURL } from "node:url";
const shimUrl = pathToFileURL(process.env.PI_RPC_HOST_SHIM).href;
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "pi-taskflow/host") return { url: shimUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
`);
  await fs.writeFile(path.join(tempRoot, "register.mjs"), `import { register } from "node:module";
register(new URL("./hooks.mjs", import.meta.url).href);
`);
  await fs.writeFile(helper, helperSource());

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
      PI_RPC_HOST_FIXTURE: path.join(fileURLToPath(new URL("./fixtures/pi-rpc-taskflow-host.json", import.meta.url))),
      PI_RPC_HOST_SHIM: shim,
      PI_RPC_TASKFLOW_RENDERER: renderer,
    },
  });
  let client;
  try {
    client = new RpcClient(child);
    const launchPrompt = await client.command({
      type: "prompt",
      message: `/rpc-host-launch ${JSON.stringify({ flow: fixture.flow, args: {}, ownership: fixture.ownership })}`,
    });
    assert.equal(launchPrompt.success, true, launchPrompt.error);

    const toolFrame = await client.waitFor((frame) => customTypeOf(frame) === "rpc-host-tool-result");
    const toolResult = JSON.parse(textOf(toolFrame));
    assert.equal(toolResult.ok, true, JSON.stringify(toolResult.error));
    assert.equal(toolResult.result.runId, fixture.runId);
    assert.deepEqual(toolResult.result.state, fixture.state);
    assert.ok(toolResult.tools.includes(fixture.toolName), "the real agile plugin tool must be registered in Pi");

    const widget = await client.waitFor((frame) =>
      frame.type === "extension_ui_request" && frame.method === "setWidget" &&
      String(frame.widgetKey ?? "").startsWith(fixture.widgetKeyPrefix));
    assert.equal(widget.widgetKey, `${fixture.widgetKeyPrefix}${fixture.runId}`);
    assert.deepEqual(widget.widgetLines, expectedLines);

    const resultFrames = client.frames.filter((frame) =>
      frame.type === "message_start" && customTypeOf(frame) === fixture.resultType);
    assert.equal(resultFrames.length, 1, `expected exactly one ${fixture.resultType}, got ${resultFrames.length}`);
    assert.equal(client.frames.filter((frame) =>
      frame.type === "message_end" && customTypeOf(frame) === fixture.resultType).length, 1);
    assert.equal(textOf(resultFrames[0]), fixture.resultText);
    assert.equal(resultFrames[0].message?.details?.runId, fixture.runId);

    const runDir = path.join(tempRoot, ".pi", "taskflows", "runs", fixture.flow);
    const stateFile = path.join(runDir, `${fixture.runId}.json`);
    const childFile = path.join(runDir, `${fixture.runId}.child.json`);
    assert.ok(existsSync(stateFile), "run state file must exist");
    assert.ok(existsSync(childFile), "detached child record must exist");
    assert.deepEqual(JSON.parse(await fs.readFile(stateFile, "utf8")), fixture.state);
    const { pid, ownership } = JSON.parse(await fs.readFile(childFile, "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 0);
    assert.equal(ownership, "detached");

    const stopPrompt = await client.command({
      type: "prompt",
      message: `/rpc-host-stop ${JSON.stringify({ action: "stop", runId: fixture.runId })}`,
    });
    assert.equal(stopPrompt.success, true, stopPrompt.error);
    const stopFrame = await client.waitFor((frame) => customTypeOf(frame) === "rpc-host-stop-result");
    assert.deepEqual(JSON.parse(textOf(stopFrame)), {
      ok: true, result: fixture.state,
    });
    await waitForProcessExit(pid);
  } finally {
    if (client) await client.close();
    else child.kill("SIGKILL");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try { await fs.rm(tempRoot, { recursive: true, force: true }); break; }
      catch (error) {
        if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
}));

// ---------------------------------------------------------------------------
// Iteration metrics (issue fb75): rendered through the REAL Pi child against
// the vendored canonical renderer — expected strings come from renderProgress
// output, never from the issue's stylized examples.
// ---------------------------------------------------------------------------

function usageOf(cost) {
  return { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost, contextTokens: 0, turns: 1 };
}

/** One running retry-gate (retry.max=3 → 4 attempts) plus a done upstream. */
function iterState(attempts) {
  const now = Date.now();
  const review = {
    id: "work-review", status: "running", startedAt: now - 18000,
    usage: usageOf(0.04), liveText: "reviewing",
  };
  if (attempts !== undefined) review.attempts = attempts;
  if (attempts >= 2) {
    review.iterationUsage = usageOf(0.01);
    review.iterationStartedAt = now - 18000;
  }
  return {
    runId: "rpc-host-iter-run",
    flowName: "metrics-flow",
    status: "running",
    def: {
      name: "metrics-flow",
      budget: { maxUSD: 5 },
      phases: [
        { id: "work-author", type: "agent", task: "write" },
        { id: "work-review", type: "gate", task: "review", dependsOn: ["work-author"], onBlock: "retry", retry: { max: 3 } },
      ],
    },
    phases: {
      "work-author": { id: "work-author", status: "done", output: "ok", usage: usageOf(0.03), startedAt: now - 120000, endedAt: now - 100000 },
      "work-review": review,
    },
    createdAt: now - 120000,
    updatedAt: now,
    cwd: process.cwd(),
  };
}

/** Two active iterative phases (gate + loop) — the header must name the first
 *  in DAG order and take max(attempts) across them. */
function multiIterState() {
  const now = Date.now();
  return {
    runId: "rpc-host-multi-run",
    flowName: "metrics-flow",
    status: "running",
    def: {
      name: "metrics-flow",
      budget: { maxUSD: 5 },
      phases: [
        { id: "work-author", type: "agent", task: "write" },
        { id: "work-review", type: "gate", task: "review", dependsOn: ["work-author"], onBlock: "retry", retry: { max: 3 } },
        { id: "work-polish", type: "loop", task: "polish", maxIterations: 5 },
      ],
    },
    phases: {
      "work-author": { id: "work-author", status: "done", output: "ok", usage: usageOf(0.03), startedAt: now - 120000, endedAt: now - 100000 },
      "work-review": { id: "work-review", status: "running", startedAt: now - 18000, usage: usageOf(0.04), attempts: 2, iterationUsage: usageOf(0.01), iterationStartedAt: now - 18000, liveText: "reviewing" },
      "work-polish": { id: "work-polish", status: "running", startedAt: now - 120000, usage: usageOf(0.02), attempts: 3, iterationUsage: usageOf(0.02), iterationStartedAt: now - 31000, liveText: "polishing" },
    },
    createdAt: now - 120000,
    updatedAt: now,
    cwd: process.cwd(),
  };
}

test("RPC render of iteration metrics through the real Pi child: first iteration plain, second adds one-line metrics", { timeout: 180000 }, async () => retryStartupOnce(async () => {
  const cli = findCli();
  assert.ok(cli, "Pi CLI entry point must be installed for the RPC harness");
  const renderer = findRenderer();
  assert.ok(renderer, "the installed canonical pi-taskflow renderer is required");

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pi-rpc-iter-"));
  const helper = path.join(tempRoot, "rpc-helper.mjs");
  await fs.writeFile(helper, helperSource());

  const child = spawn(process.execPath, [
    cli, "--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--no-mcp",
    "--no-context-files", "-e", helper,
  ], {
    cwd: tempRoot,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_PATH: moduleRoots().join(path.delimiter),
      PI_RPC_TASKFLOW_RENDERER: renderer,
    },
  });
  let client;
  try {
    client = new RpcClient(child);
    let renderSeq = 0;
    const render = async (state) => {
      // Each request carries a unique rid so waitFor cannot match a stale
      // earlier result frame (frames accumulate for the whole session).
      const rid = `render-${++renderSeq}`;
      const prompt = await client.command({
        type: "prompt",
        message: `/rpc-host-render ${JSON.stringify({ ...state, __rid: rid })}`,
      });
      assert.equal(prompt.success, true, prompt.error);
      const frame = await client.waitFor((f) =>
        customTypeOf(f) === "rpc-host-render-result" && textOf(f)?.includes(`"rid":"${rid}"`));
      const result = JSON.parse(textOf(frame));
      assert.equal(result.ok, true, JSON.stringify(result.error));
      return result.lines;
    };

    // attempts=1 (first iteration): header stays current — no iter/cur segments.
    const first = await render(iterState(1));
    const firstHeader = first[0];
    assert.ok(!firstHeader.includes("iter "), `first iteration must not show iter: ${firstHeader}`);
    assert.ok(!firstHeader.includes("cur "), `first iteration must not show cur: ${firstHeader}`);
    assert.ok(firstHeader.includes("$0.07/$5"), `current cost/budget tail must remain: ${firstHeader}`);

    // attempts=2: ONE header line carries iter 2/4, cur, total and budget.
    const second = await render(iterState(2));
    const header = second[0];
    assert.ok(header.includes("iter 2/4"), `header must show iter 2/4: ${header}`);
    assert.match(header, /cur \$0\.01\/\d+[sm]/, `header must show current-attempt cost/time: ${header}`);
    assert.match(header, /total \$0\.07\/\d+m\d\ds/, `header must show run totals: ${header}`);
    assert.ok(header.includes("budget $5"), `declared budget must show: ${header}`);
    assert.equal(second.filter((line) => line.includes("iter ")).length, 1, "metrics must stay in the single header line");
    assert.ok(second.some((line) => line.includes("↻2")), "the active iterative phase row must show ↻2");

    // Two active iterative phases: name the first in DAG order, max(attempts).
    const multi = await render(multiIterState());
    assert.ok(multi[0].includes("work-polish iter 3/5"), `multi-active header must name the phase: ${multi[0]}`);
    assert.ok(multi.some((line) => line.includes("↻3")) && multi.some((line) => line.includes("↻2")), "both active iterative rows show their iteration");
  } finally {
    if (client) await client.close();
    else child.kill("SIGKILL");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try { await fs.rm(tempRoot, { recursive: true, force: true }); break; }
      catch (error) {
        if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
}));
