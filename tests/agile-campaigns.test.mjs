import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { campaignsTool, scanCampaignRuns, DEFAULT_CAMPAIGN_LIST_LIMIT } from "../extensions/pi-agile/taskflow-launch.ts";

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agile-campaigns-"));
  const runsRoot = path.join(root, ".pi", "taskflows", "runs");
  fs.mkdirSync(runsRoot, { recursive: true });
  return { root, runsRoot };
}

function writeRun(runsRoot, relPath, state) {
  const file = path.join(runsRoot, relPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

const RUNNING = { runId: "run-2", flowName: "flow-a", status: "running", createdAt: 100, updatedAt: 500, phases: { one: { id: "one", status: "done" }, two: { id: "two", status: "running" } } };
const COMPLETED = { runId: "run-1", flowName: "flow-b", status: "completed", createdAt: 50, updatedAt: 400, phases: { only: { id: "only", status: "done" } } };
const FAILED = { runId: "run-3", flowName: "flow-a", status: "failed", createdAt: 80, updatedAt: 300, phases: { first: { id: "first", status: "failed", error: "boom" }, second: { id: "second", status: "pending" } } };
const BLOCKED = { runId: "run-4", flowName: "flow-c", status: "blocked", createdAt: 60, updatedAt: 600, phases: {} };

test("list parses fixture runs newest-first with id/status/timestamps/failed-or-running phase and skips a broken file", () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "flow-a/run-2.json", RUNNING);
  writeRun(runsRoot, "flow-b/run-1.json", COMPLETED);
  writeRun(runsRoot, "flow-a/run-3.json", FAILED);
  fs.writeFileSync(path.join(runsRoot, "broken.json"), "{not json");

  const result = scanCampaignRuns(runsRoot);
  assert.deepEqual(result.runs.map((run) => run.runId), ["run-2", "run-1", "run-3"], "newest-first by updatedAt");
  assert.deepEqual(result.skipped.map((note) => note.file), ["broken.json"], "the broken file is skipped with a named note");
  const [running, completed, failed] = result.runs;
  assert.equal(running.status, "running");
  assert.equal(running.createdAt, 100);
  assert.equal(running.updatedAt, 500);
  assert.deepEqual(running.phase, { id: "two", status: "running" }, "the running phase is named when no phase failed");
  assert.equal(completed.status, "completed");
  assert.equal(failed.phase.id, "first", "a failed phase wins over a later pending one");
  assert.deepEqual(failed.phase, { id: "first", status: "failed" });
  void root;
});

test("unfiltered listing keeps blocked runs and the filter/limit apply after parsing", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "flow-a/run-2.json", RUNNING);
  writeRun(runsRoot, "flow-c/run-4.json", BLOCKED);
  writeRun(runsRoot, "flow-a/run-3.json", FAILED);

  assert.equal(DEFAULT_CAMPAIGN_LIST_LIMIT, 20, "the default cap is twenty rows");
  const all = scanCampaignRuns(runsRoot);
  assert.deepEqual(all.runs.map((run) => run.runId), ["run-4", "run-2", "run-3"], "blocked runs appear unfiltered (newest first: 600/500/300)");

  const filtered = scanCampaignRuns(runsRoot, { status: "failed" });
  assert.deepEqual(filtered.runs.map((run) => run.runId), ["run-3"]);

  const capped = scanCampaignRuns(runsRoot, { limit: 1 });
  assert.deepEqual(capped.runs.map((run) => run.runId), ["run-4"], "limit caps rows after the newest-first sort");

  const missing = scanCampaignRuns(path.join(os.tmpdir(), "agile-campaigns-absent", ".pi", "taskflows", "runs"));
  assert.deepEqual(missing, { runs: [], skipped: [] }, "a missing runs root lists nothing without throwing");
});

test("duplicate runIds follow the store order: the per-flow file wins over the legacy flat copy", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "flow-a/run-9.json", { ...RUNNING, runId: "run-9", updatedAt: 500 });
  writeRun(runsRoot, "run-9.json", { ...COMPLETED, runId: "run-9", updatedAt: 100 });

  const result = scanCampaignRuns(runsRoot);
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].updatedAt, 500, "the per-flow copy wins on a duplicate runId");
});

test("campaignsTool list action scans the repo runs root through the shared channel-free path", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "flow-a/run-3.json", FAILED);
  const tool = campaignsTool("pi-facade", { cwd: root });

  const explicit = await tool({ action: "list" });
  assert.equal(explicit.ok, true);
  assert.deepEqual(explicit.result.runs.map((run) => run.runId), ["run-3"]);

  const implicit = await tool({});
  assert.deepEqual(implicit.result.runs.map((run) => run.runId), ["run-3"], "the default action is list");
});

function stopFixture(stopResponse = { runId: "run-9", status: "paused" }) {
  const calls = [];
  const host = Object.fromEntries(["launch", "attach", "status", "wait", "stop"].map((method) => [method, (...args) => {
    calls.push({ method, args });
    return method === "stop" ? stopResponse : undefined;
  }]));
  const tool = campaignsTool("pi-facade", { cwd: "/repo" }, () => host);
  return { calls, tool };
}

test("stop delegates through the shared host channel exactly once and returns its state", async () => {
  const fx = stopFixture();
  const result = await fx.tool({ action: "stop", runId: "run-9" });
  assert.deepEqual(result, { ok: true, result: { runId: "run-9", status: "paused" } });
  assert.deepEqual(fx.calls, [{ method: "stop", args: ["run-9"] }], "host.stop is invoked exactly once with the runId");
});

test("stop without a runId fails naming it and never touches the host", async () => {
  const fx = stopFixture();
  const result = await fx.tool({ action: "stop" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /requires runId/);
  assert.deepEqual(fx.calls, [], "no host method may be invoked when runId is missing");
});

test("agile_campaigns registers with the fixed parameter schema pinned in index.ts", () => {
  const source = fs.readFileSync(new URL("../extensions/pi-agile/index.ts", import.meta.url), "utf8");
  const start = source.indexOf('name: "agile_campaigns"');
  assert.ok(start >= 0, "index.ts must register an agile_campaigns tool");
  const block = source.slice(start, source.indexOf("pi.registerTool", start + 1) === -1 ? undefined : source.indexOf("pi.registerTool", start + 1));
  assert.match(block, /action:\s*Type\.Optional\(Type\.Union\(\[Type\.Literal\("list"\), Type\.Literal\("stop"\)\]/);
  assert.match(block, /cwd:\s*Type\.Optional\(Type\.String\(\{ description: "Repository root[^)]*session cwd/);
  assert.match(block, /status:\s*Type\.Optional\(Type\.Union\(\[Type\.Literal\("running"\), Type\.Literal\("failed"\), Type\.Literal\("completed"\), Type\.Literal\("paused"\)\]/);
  assert.match(block, /limit:\s*Type\.Optional\(Type\.Integer\(/);
  assert.match(block, /runId:\s*Type\.Optional\(Type\.String\(\{ description: "Run to stop \(required for action=stop\)"/);
});