import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withLock } from "../docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs";

const fixture = JSON.parse(await fs.readFile(new URL("./fixtures/pi-rpc-campaign-launch.json", import.meta.url), "utf8"));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const model = (id) => `campaign-fixture/${id}`;
const flowName = `agile-campaign-${fixture.epic.id}`;
const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const suiteLock = process.env.TF_MVP_TEST_LOCK || path.join(os.tmpdir(), "pi-agile-test-suite.lock");

async function withMachineSuiteLock(run) {
  try {
    return await withLock(suiteLock, run, {
      waitMs: Math.min(Number(process.env.TF_MVP_TEST_LOCK_WAIT_MS) || 30000, 30000),
      ownerEnv: "TF_MVP_TEST_LOCK_OWNER",
    });
  } catch (error) {
    if (/timed out waiting for merge lock/.test(error.message)) {
      throw new Error(`machine busy: RPC campaign test could not acquire suite lock ${suiteLock}`, { cause: error });
    }
    throw error;
  }
}

function moduleRoots() {
  const roots = [
    process.env.PI_RPC_HOST_MODULE_ROOT,
    path.join(os.homedir(), "AppData", "Roaming", "npm", "node_modules"),
    path.join(os.homedir(), ".pi", "agent", "npm", "node_modules"),
    ...(process.env.NODE_PATH ?? "").split(path.delimiter).filter(Boolean),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, "node_modules")),
  ];
  for (let dir = repoRoot; path.dirname(dir) !== dir; dir = path.dirname(dir)) roots.push(path.join(dir, "node_modules"));
  return [...new Set(roots.filter(Boolean))];
}

// The plugin and the leaf scripts it imports are copied from ONE source root, so the test never
// runs a hybrid (live plugin + dev scripts). Default: the dev repo. The release gate sets
// PI_AGILE_PLUGIN_ROOT to prove the INSTALLED plugin instead (tests/release-check.mjs layer 6).
const pluginSourceRoot = process.env.PI_AGILE_PLUGIN_ROOT?.trim() || repoRoot;

async function stagePlugin(root, roots) {
  // A package can export "./host" and still be unusable: the detached runner is spawned as plain
  // `node dist/runner.js`, so its peer imports of the Pi host packages must resolve by ordinary Node
  // resolution from the package's own location. A copy without its peers passes the exports check
  // and fails at launch (seen: pi-agile/node_modules/pi-taskflow before it was vendored properly).
  // Running the module is the check: its imports are static, so exit 0 means the graph loaded.
  // `pkgDir` is the pi-taskflow package directory itself (validHosts holds package dirs).
  const usable = (pkgDir) => spawnSync(process.execPath, [path.join(pkgDir, "dist", "runner.js")], {
    encoding: "utf8", timeout: 60_000,
  }).status === 0;
  const validHosts = (await Promise.all(roots.map(async (dir) => {
    const pkg = path.join(dir, "pi-taskflow");
    const host = await readJson(path.join(pkg, "package.json")).catch(() => null);
    return host?.exports?.["./host"] && pkg;
  }))).filter(Boolean);
  const hostPackage = validHosts.find(usable);
  assert.ok(hostPackage, `no usable pi-taskflow: need a package whose dist/runner.js loads with its peers. Checked: ${validHosts.join(", ") || "none found"}`);
  const modules = path.join(root, "node_modules");
  await fs.mkdir(modules, { recursive: true });
  // Resolve the actual package export through ordinary Node resolution; no host loader/shim.
  await fs.symlink(path.resolve(hostPackage), path.join(modules, "pi-taskflow"), "junction");
  for (const relative of ["extensions/pi-agile", "docs/plans/taskflow-pilot", "package.json"]) {
    await fs.cp(path.join(pluginSourceRoot, relative), path.join(root, relative), { recursive: true });
  }
  return path.join(root, "extensions", "pi-agile", "index.ts");
}

// The only child-process substitution is the issue tracker. Its CLI requests go to a
// deterministic fixture subprocess instead of an operator's actual tracker/database.
// The preload also inventories all Node children so the no-orphan check covers the
// detached runner, phase/gate scripts and model workers, not just the RPC process.
const preloadSource = (agentDir) => `
process.env.PI_CODING_AGENT_DIR = ${JSON.stringify(agentDir)};
process.env.TASKFLOW_AGENT_DIR = ${JSON.stringify(agentDir)};
import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
appendFileSync(process.env.CAMPAIGN_PIDS, process.pid + "\\n");
for (const method of ["execFile", "spawnSync"]) {
  const original = childProcess[method];
  childProcess[method] = function (command, args, ...rest) {
    return command === "br"
      ? original.call(this, process.execPath, [process.env.CAMPAIGN_TRACKER, ...args], ...rest)
      : original.call(this, command, args, ...rest);
  };
}
syncBuiltinESMExports();
`;

const trackerSource = `
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const { epic, leaf } = JSON.parse(readFileSync(process.env.CAMPAIGN_FIXTURE, "utf8"));
const closed = process.env.CAMPAIGN_CLOSED;
const args = process.argv.slice(2);
const [action, id] = args;
const isClosed = existsSync(closed);
if (action === "show") {
  assert.deepEqual(args, ["show", id, "--json"]);
  assert.ok(id === epic.id || id === leaf.id);
  console.log(JSON.stringify([id === epic.id ? epic : { ...leaf, status: isClosed ? "closed" : "open" }]));
} else if (action === "list") {
  assert.deepEqual(args, ["list", "--all", "--json"]);
  console.log(JSON.stringify([{ ...leaf, parent: epic.id }]));
} else if (action === "ready") {
  assert.deepEqual(args, ["ready", "--json"]);
  console.log("[]");
} else if (action === "close") {
  assert.deepEqual(args, ["close", leaf.id, "--transition-comment", args[3]]);
  assert.match(args[3], /^taskflow MVP: [0-9a-f]{40}$/);
  writeFileSync(closed, args[3].split(" ").at(-1), { flag: "wx" });
} else if (action === "sync") {
  assert.deepEqual(args, ["sync", "--flush-only"]);
  assert.ok(isClosed, "sync must follow close");
} else {
  assert.fail("unexpected tracker request: " + args.join(" "));
}
`;

const toolCall = (name, args) => ({ index: 0, id: `fixture_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

function fixtureReply({ model: id, messages, tools }) {
  const last = messages.at(-1);
  const content = typeof last.content === "string" ? last.content : last.content?.map((part) => part.text).join("\n");
  const call = (name, args) => {
    assert.ok(tools?.some((tool) => tool.function.name === name), `${name} must be a registered Pi tool`);
    return { tool_calls: [toolCall(name, args)] };
  };
  let reply;
  if (id === "rpc") {
    if (last.role === "user" && content.startsWith("RPC fixture: ")) {
      const { name, args } = JSON.parse(content.slice("RPC fixture: ".length));
      return call(name, args);
    }
    // The real view also wakes the parent on terminal completion. Acknowledge
    // that follow-up without issuing another tool call.
    assert.ok(last.role === "tool" || /Taskflow .*status=/.test(content.replaceAll("\n", " ")), content);
    reply = "Acknowledged.";
  } else if (id === "work" && (last.role === "tool" || content.startsWith("Task: Implement exactly one br leaf"))) {
    if (last.role !== "tool") return call("write", { path: fixture.repo.file, content: fixture.repo.after });
    reply = { summary: "Updated fixture feature", filesChanged: [fixture.repo.file], decisions: [] };
  } else if (id === "work" && content.startsWith("Task: You are a trusted planner")) {
    reply = { action: "ready", createdIds: [], dependencies: [] };
  } else if (id === "work" && content.startsWith("Task: Continue the SAME worker session")) {
    // The repair phase after a red gate. The fixture's gate always passes, so this is a no-op cycle.
    assert.match(content, /needsRepair/, "the repair phase is handed the gate verdict");
    reply = { summary: "no changes required", filesChanged: [], decisions: ["gate was green"] };
  } else if (id === "review" && /^Task: Fresh (adversarial correctness|guardrail) review/.test(content)) {
    reply = { verdict: "pass", blockers: [], evidence: [`${fixture.repo.file}:1`] };
  } else if (id === "qwen4-35b-a3b") {
    // The provisioned agile-focus def and the campaign DEFAULT_MERGE_MODEL bake
    // vllm-router/qwen4-35b-a3b. Match against the whole history: follow-up turns
    // carry a tool result as the last message, not the task text.
    const history = messages
      .map((m) => (typeof m.content === "string" ? m.content : m.content?.map((p) => p.text || "").join("\n") ?? ""))
      .join("\n");
    const toolTurns = messages.filter((m) => m.role === "tool").length;
    if (history.includes("You are the retained PLANNER session")) {
      reply = "Plan: update feature.txt to the fixture 'after' content, then run the gate. Files: feature.txt.";
    } else if (/Fresh adversarial review\. Review this plan/.test(history)) {
      reply = { verdict: "pass", blockers: [] };
    } else if (history.includes("You are the retained WORK session")) {
      // The nested worker applies the change in the worktree and runs the gate there
      // (the campaign-report gate assertion pins the worktree cwd).
      if (toolTurns === 0) return call("write", { path: fixture.repo.file, content: fixture.repo.after });
      if (toolTurns === 1) return call("bash", { command: fixture.repo.testCommand });
      reply = { summary: "Updated fixture feature", filesChanged: [fixture.repo.file], decisions: [] };
    } else if (/Fresh adversarial review\. Requirements source/.test(history)) {
      reply = { verdict: "pass", blockers: [] };
    } else if (history.includes("Summarize the accepted focus run")) {
      reply = "Focus run complete: plan and work reviews passed with no blockers; feature.txt updated and gated.";
    } else if (history.includes("You decide every textual and semantic conflict")) {
      // merge-agent: record the decisions focus-merge consumes, then hand back the JSON verdict.
      if (toolTurns === 0) return call("write", { path: ".taskflow-mvp/focus-merge-decisions.json", content: JSON.stringify({ verdict: "pass", decisions: [] }) });
      reply = { verdict: "pass", decisions: [], commit: "", conflicts: [], gates: [], pushed: false };
    } else {
      assert.fail(`Unexpected qwen4-35b-a3b request: ${content?.slice(0, 180)}`);
    }
  } else {
    assert.fail(`Unexpected model request for ${id}: ${content?.slice(0, 180)}`);
  }
  return { content: typeof reply === "string" ? reply : JSON.stringify(reply) };
}

async function startModelServer(t, errors) {
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/chat/completions");
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      const delta = fixtureReply(request);
      const event = (data, reason) => `data: ${JSON.stringify({
        id: "campaign-fixture", object: "chat.completion.chunk", model: request.model,
        choices: [{ index: 0, delta: data, finish_reason: reason }],
      })}\n\n`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(event({ role: "assistant", ...delta }, null) + event({}, delta.tool_calls ? "tool_calls" : "stop") + "data: [DONE]\n\n");
    } catch (error) {
      errors.push(error.message);
      res.writeHead(400);
      res.end(error.message);
    }
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}/v1`;
}

class RpcClient {
  frames = [];
  stderr = "";
  nextId = 0;

  constructor(child, modelErrors) {
    this.child = child;
    this.modelErrors = modelErrors;
    this.closed = once(child, "close").then(() => { this.exited = true; });
    // Avoid an unhandled rejection on spawn failure before the first wait.
    this.closed.catch((error) => { this.exited = true; this.stderr += error.message; });
    let buffer = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try { this.frames.push(JSON.parse(line)); }
        catch { this.stderr += `\nNon-RPC output: ${line}`; }
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { this.stderr += chunk; });
    child.stdin.on("error", (error) => { this.stderr += error.message; });
  }

  async waitFor(predicate, label, from = 0, timeout = 30000) {
    const deadline = Date.now() + timeout;
    do {
      const frame = this.frames.slice(from).find(predicate);
      if (frame) return frame;
      if (this.exited || this.modelErrors.length) break;
      await sleep(25);
    } while (Date.now() < deadline);
    assert.fail(`RPC did not receive ${label}; fixture errors: ${this.modelErrors.join("; ")}; stderr: ${this.stderr.slice(-1500)}; recent frames: ${JSON.stringify(this.frames.slice(-10)).slice(-2500)}`);
  }

  async command(command) {
    const id = ++this.nextId;
    await new Promise((resolve, reject) => this.child.stdin.write(`${JSON.stringify({ ...command, id })}\n`, (error) => error ? reject(error) : resolve()));
    const response = await this.waitFor((f) => f.type === "response" && f.id === id, command.type);
    assert.equal(response.success, true, response.error);
    return response.data;
  }

  async tool(name, args) {
    const from = this.frames.length;
    await this.command({ type: "prompt", message: `RPC fixture: ${JSON.stringify({ name, args })}` });
    const frame = await this.waitFor((f) => f.type === "tool_execution_end" && f.toolName === name, name, from);
    const text = frame.result?.content?.find((block) => block.type === "text")?.text;
    assert.equal(frame.isError, false, text);
    await this.waitFor((f) => f.type === "agent_settled", `${name} turn to settle`, from);
    return JSON.parse(text);
  }

  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 3000);
    try { await this.closed; }
    finally { clearTimeout(timer); }
  }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== "ESRCH") throw error; return false; }
}

async function recordedPids(file) {
  const raw = await fs.readFile(file, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  return [...new Set(raw.trim().split(/\s+/).filter(Boolean).map(Number))];
}

test("real Pi RPC launches, renders and stops a real detached one-leaf campaign", { timeout: 300000 }, async (t) => withMachineSuiteLock(async () => {
  const roots = moduleRoots();
  const cli = [process.env.PI_CLI_PATH, ...roots.map((root) => path.join(root, "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js"))]
    .find((candidate) => candidate && existsSync(candidate));
  assert.ok(cli, "Pi RPC CLI required (set PI_CLI_PATH if it is not on the standard install path)");

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-rpc-campaign-"));
  const cwd = path.join(root, "repo");
  const agentDir = path.join(root, "agent");
  const pidFile = path.join(root, "pids");
  const closedFile = path.join(root, "closed-leaf");
  const gateLog = path.join(root, "gate-runs");
  const preload = path.join(root, "preload.mjs");
  const tracker = path.join(root, "tracker.mjs");
  const noHooks = path.join(root, "empty-hooks");
  const seed = path.join(root, "fixture.bundle");
  const tmp = path.join(root, "tmp");
  let rpc;
  t.after(async () => {
    try { await rpc?.close(); }
    finally {
      for (const pid of (await recordedPids(pidFile)).reverse()) {
        if (!isAlive(pid)) continue;
        if (process.platform === "win32") {
          try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 5000 }); }
          catch { /* may have just exited */ }
        } else {
          try { process.kill(pid, "SIGKILL"); }
          catch (error) { if (error.code !== "ESRCH") throw error; }
        }
      }
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  const modelErrors = [];
  const baseUrl = await startModelServer(t, modelErrors);
  const plugin = await stagePlugin(path.join(root, "package"), roots);
  await Promise.all([noHooks, tmp, path.join(agentDir, "agents")].map((dir) => fs.mkdir(dir, { recursive: true })));
  await Promise.all(["executor-code", "worker", "reviewer"].map((name) => fs.writeFile(path.join(agentDir, "agents", `${name}.md`),
    `---\nname: ${name}\ndescription: Deterministic campaign test agent\n---\nUse the fixture model.\n`)));
  // Provision the saved flow 'agile-focus' into the test's taskflow store so the campaign leaf's
  // focus phase (use: "agile-focus") resolves at validation and runtime. Write into the
  // TASKFLOW_AGENT_DIR user store (<agentDir>/taskflows/, cwd-independent) — never the machine's
  // real ~/.pi/agent/taskflows, so the test passes on any machine. Def comes from the shipped
  // docs/plans/taskflow-pilot/agile-focus.json; the meta is a store-format sidecar (optional for
  // loading, written to match the on-disk format).
  const focusDefRaw = await fs.readFile(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json"), "utf8");
  const focusDef = JSON.parse(focusDefRaw);
  const focusMeta = {
    schemaVersion: 1,
    phaseSignature: focusDef.phases.map((p) => p.type).join("\u2192"),
    phaseCount: focusDef.phases.length,
    agentUsage: [...new Set(focusDef.phases.map((p) => p.agent).filter(Boolean))].sort(),
    generality: 0, reuseCount: 0, lastUsedAt: null, createdAt: Date.now(),
    version: 1, embedding: null, embeddedAt: null,
  };
  await fs.mkdir(path.join(agentDir, "taskflows"), { recursive: true });
  await fs.writeFile(path.join(agentDir, "taskflows", "agile-focus.json"), focusDefRaw);
  await fs.writeFile(path.join(agentDir, "taskflows", "agile-focus.meta.json"), JSON.stringify(focusMeta, null, 2) + "\n");
  await Promise.all([
    fs.writeFile(preload, preloadSource(agentDir)),
    fs.writeFile(tracker, trackerSource),
    fs.writeFile(path.join(root, "gitconfig"), ""),
    fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
      "campaign-fixture": { baseUrl, api: "openai-completions", apiKey: "fixture", models: ["rpc", "work", "review"].map((id) => ({ id })) },
      // The provisioned agile-focus def and the default merge model bake
      // vllm-router/qwen4-35b-a3b; the fixture server answers any model, so the
      // provider only needs to exist for runtime model resolution.
      "vllm-router": { baseUrl, api: "openai-completions", apiKey: "fixture", models: [{ id: "qwen4-35b-a3b" }] },
    } })),
    fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ modelsAutoUpdate: false, retry: { enabled: false } })),
    // The bundle seeds main with .gitignore, feature.txt, and gate.cjs.
    fs.writeFile(seed, Buffer.from(fixture.repo.seedBundleBase64, "base64")),
  ]);
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"), GIT_TERMINAL_PROMPT: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete gitEnv[key];
  const gitOptions = { env: gitEnv, encoding: "utf8", timeout: 10000, windowsHide: true, stdio: "pipe" };
  execFileSync("git", ["clone", "--quiet", "--branch", "main", "-c", "core.autocrlf=false", "-c", `core.hooksPath=${noHooks}`, seed, cwd], { ...gitOptions, cwd: root });
  const git = (...args) => execFileSync("git", args, { ...gitOptions, cwd }).trim();
  git("remote", "remove", "origin");
  git("config", "user.email", "campaign@example.test");
  git("config", "user.name", "Campaign fixture");
  // The bundled gate reads these shared repo settings from the leaf worktree.
  git("config", "campaign.file", fixture.repo.file);
  git("config", "campaign.expected", fixture.repo.after.trimEnd());
  git("config", "campaign.gatelog", gateLog);
  assert.equal(await fs.readFile(path.join(cwd, fixture.repo.file), "utf8"), fixture.repo.before);

  rpc = new RpcClient(spawn(process.execPath, [
    cli, "--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--no-mcp", "--no-context-files",
    "--model", model("rpc"), "-e", plugin,
  ], {
    cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...gitEnv,
      TEMP: tmp, TMP: tmp, TMPDIR: tmp,
      PI_CODING_AGENT_DIR: agentDir, TASKFLOW_AGENT_DIR: agentDir, PI_TASKFLOW_PI_BIN: "",
      NODE_PATH: roots.join(path.delimiter), NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      CAMPAIGN_PIDS: pidFile, CAMPAIGN_CLOSED: closedFile, CAMPAIGN_TRACKER: tracker,
      CAMPAIGN_FIXTURE: fileURLToPath(new URL("./fixtures/pi-rpc-campaign-launch.json", import.meta.url)),
    },
  }), modelErrors);
  const launch = await rpc.tool("agile_run", {
    epic: fixture.epic.id, testCommand: fixture.repo.testCommand, maxParallel: 1,
    // The F1 guard rejects models contradicting the flow-pinned vllm-router/qwen4-35b-a3b;
    // the fixture provider registers that id on the fixture server (models.json above),
    // so pinning it keeps the test hermetic and guard-clean.
    workModels: ["vllm-router/qwen4-35b-a3b"], reviewModels: ["vllm-router/qwen4-35b-a3b"],
  });
  assert.equal(launch.action, "start", "omitting action defaults to start (agile_run launches, it does not only plan)");
  assert.equal(launch.leafIds.length, 1);
  const { runId, state } = launch;
  assert.deepEqual(launch.leafIds, [fixture.leaf.id]);
  // 6gy: the launch result carries progress, never the run definition (it used to be ~40k tokens).
  assert.equal(launch.status, "running");
  assert.equal(state.runId, runId);
  assert.deepEqual(Object.keys(state).sort(), ["runId", "status"], "no inline flow definition in the launch payload");
  assert.deepEqual(launch.leaves.map((leaf) => leaf.id), [fixture.leaf.id]);
  assert.ok(JSON.stringify(launch).length < 2000, `launch payload must stay small, got ${JSON.stringify(launch).length}`);
  // The detached run itself still reports its real state through the status control.
  const live = await rpc.tool("agile_taskflow", { action: "status", runId });
  assert.equal(live.result.flowName, flowName);
  assert.equal(live.result.detached, true);
  assert.ok(Number.isInteger(live.result.pid) && live.result.pid > 0 && live.result.pid !== rpc.child.pid);

  const widget = (f) => f.type === "extension_ui_request" && f.method === "setWidget" && f.widgetKey === `taskflow:detached:${runId}`;
  await rpc.waitFor((f) => widget(f) && f.widgetLines?.some((line) => line.includes(flowName)), "campaign progress widget");
  const isResult = (message) => message?.customType === "taskflow-run-result";
  // Campaign wall time grew with epic-land/integration phases; 60s is no longer
  // enough for a full fixture campaign to reach its terminal result.
  const terminal = await rpc.waitFor((f) => f.type === "message_end" && isResult(f.message), "taskflow-run-result", 0, 300000);
  const report = await readJson(path.join(cwd, ".pi", "taskflows", "results", `campaign-${flowName}.json`))
    .catch((error) => assert.fail(`${error.message}\nCampaign: ${terminal.message.content[0].text}`));
  assert.equal(report.status, "merged", JSON.stringify(report));
  assert.equal(terminal.message.details.runId, runId);
  const finalState = terminal.message.details.state;
  assert.equal(finalState.status, "completed", terminal.message.content[0].text);
  assert.equal(finalState.phases["campaign-report"].status, "done");
  assert.deepEqual(report.tasks.map(({ taskId, status, merged, brClosed }) => ({ taskId, status, merged, brClosed })), [
    { taskId: fixture.leaf.id, status: "merged", merged: true, brClosed: true },
  ]);
  assert.equal(await fs.readFile(path.join(cwd, fixture.repo.file), "utf8"), fixture.repo.after);
  // The close comment carries the landed merge commit; HEAD moves after br-owner
  // (br-export commits the beads sync), so pin against the leaf result's commit,
  // not against HEAD at assertion time.
  // The close comment carries the landed merge commit; HEAD moves after br-owner
  // (br-export commits the beads sync), so pin against the campaign report's
  // per-task commit (report.mjs maps result.commit), not against HEAD.
  assert.equal(await fs.readFile(closedFile, "utf8"), report.tasks[0].commit, "closed sha must be the landed merge commit");
  const gateCwds = (await fs.readFile(gateLog, "utf8")).trim().split("\n").map((line) => line.trim());
  // Under the epic-campaign contract every leaf leases a pool slot (spec workspace-pool:
  // "every epic-campaign leaf SHALL acquire a slot"), so the leaf workspace is <pool>/slot-NN;
  // the convention <leafId> path survives only behind the TF_MVP_WORKTREE_POOL=0 kill switch.
  // Either shape still proves the gate ran in the leaf workspace, not in the base repo.
  const isLeafWorkspace = (dir) => {
    const base = path.basename(dir);
    return base === fixture.leaf.id || /^slot-\d{2,}$/.test(base);
  };
  assert.ok(gateCwds.some(isLeafWorkspace), "the fixture gate must run in the leaf worktree (convention path or pool slot)");
  const wtList = git("worktree", "list", "--porcelain");
  // A released pool slot stays registered in detached state by design (spec: the slot directory
  // survives release), so besides the base worktree only pool slots may remain registered.
  // git lowercases worktree paths on case-insensitive filesystems (preflight normalizePath);
  // compare case-insensitively on win32 for the same reason.
  const norm = (value) => {
    const normalized = String(value).replaceAll("\\", "/").trim();
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  const registered = wtList.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length).trim());
  const violations = registered.filter((dir) => !(norm(dir) === norm(cwd) || isLeafWorkspace(dir)));
  assert.ok(
    violations.length === 0,
    `only the fixture base worktree and pool slots may remain; violations ${JSON.stringify(violations)} of ${JSON.stringify(registered)}; cwd ${norm(cwd)}; got:\n${wtList}`,
  );
  await rpc.waitFor((f) => widget(f) && !f.widgetLines, "campaign widget cleared");
  await rpc.waitFor((f) => f.type === "agent_settled", "terminal follow-up to settle", rpc.frames.indexOf(terminal));

  const stop = await rpc.tool("agile_taskflow", { action: "stop", runId });
  assert.equal(stop.result.runId, runId);
  assert.equal(stop.result.status, "completed");
  const messages = await rpc.command({ type: "get_messages" });
  assert.equal(messages.messages.filter(isResult).length, 1);
  assert.equal(rpc.frames.filter((f) => f.type === "message_end" && isResult(f.message)).length, 1);

  const pids = (await recordedPids(pidFile)).filter((pid) => pid !== rpc.child.pid);
  assert.ok(pids.includes(live.result.pid) && pids.length > 1, "must observe the detached runner and its subprocesses");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && pids.some(isAlive)) await sleep(50);
  assert.deepEqual(pids.filter(isAlive), [], "no campaign subprocess may survive stop");
  assert.deepEqual(modelErrors, []);
}));
