import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { campaignsTool, scanCampaignRuns, DEFAULT_CAMPAIGN_LIST_LIMIT, DEFAULT_LOG_TAIL_LINES } from "../extensions/pi-agile/taskflow-launch.ts";
import { campaignWorktreeRoot } from "../extensions/pi-agile/campaign.ts";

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
  assert.match(block, /action:\s*Type\.Optional\(Type\.Union\(\[Type\.Literal\("list"\), Type\.Literal\("stop"\), Type\.Literal\("resume"\), Type\.Literal\("logs"\)\]/);
  assert.match(block, /cwd:\s*Type\.Optional\(Type\.String\(\{ description: "Repository root[^)]*session cwd/);
  assert.match(block, /status:\s*Type\.Optional\(Type\.Union\(\[Type\.Literal\("running"\), Type\.Literal\("failed"\), Type\.Literal\("completed"\), Type\.Literal\("paused"\)\]/);
  assert.match(block, /limit:\s*Type\.Optional\(Type\.Integer\(/);
  assert.match(block, /taskId:\s*Type\.Optional\(Type\.String\(/);
  assert.match(block, /lines:\s*Type\.Optional\(Type\.Integer\(\{ description: "logs only: number of tail lines to return \(default 200\)"/);
  assert.match(block, /runId:\s*Type\.Optional\(Type\.String\(\{ description: "Run to stop, resume or read \(required for action=stop\/resume\/logs\)"/);
  assert.equal(DEFAULT_LOG_TAIL_LINES, 200, "the logs tail default is 200 lines");
});

// ---- dead-host stale overlay (campaign-control-upgrade increment 1) ----
// Probes mirror process.kill(pid, 0) semantics: resolve = alive, throw = dead; EPERM = another
// user's pid = alive. Injected so the overlay is testable without spawning real processes.
const PROBE_DEAD = () => { throw Object.assign(new Error("no such process"), { code: "ESRCH" }); };
const PROBE_ALIVE = () => {};
const PROBE_EPERM = () => { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }); };

function campaignFixture(overrides = {}) {
  return {
    runId: "camp-1", flowName: "agile-campaign-dead", status: "running",
    createdAt: 100, updatedAt: 900, detached: true, pid: 424242,
    def: { name: "agile-campaign-dead", concurrency: 1, phases: [] },
    phases: {
      "repo-setup-check": { id: "repo-setup-check", status: "done" },
      "leaf-aaa": { id: "leaf-aaa", status: "done" },
      "leaf-bbb": { id: "leaf-bbb", status: "running" },
    },
    ...overrides,
  };
}

test("stale overlay: dead detached pid reports failed-stale with the last reached phase", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-1.json", campaignFixture());
  const result = scanCampaignRuns(runsRoot, { probe: PROBE_DEAD });
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].status, "failed-stale");
  assert.deepEqual(result.runs[0].phase, { id: "leaf-bbb", status: "running" }, "the last reached (running) phase is named");

  const failedLast = { ...campaignFixture(), runId: "camp-2", phases: { "leaf-aaa": { id: "leaf-aaa", status: "failed", error: "boom" }, "leaf-bbb": { id: "leaf-bbb", status: "pending" } } };
  writeRun(runsRoot, "agile-campaign-dead/camp-2.json", failedLast);
  const withFailed = scanCampaignRuns(runsRoot, { probe: PROBE_DEAD });
  const row = withFailed.runs.find((run) => run.runId === "camp-2");
  assert.equal(row.status, "failed-stale");
  assert.deepEqual(row.phase, { id: "leaf-aaa", status: "failed" }, "a failed phase wins over later pending ones");
});

test("stale overlay: live pid and EPERM keep the on-disk running status", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-1.json", campaignFixture());
  assert.equal(scanCampaignRuns(runsRoot, { probe: PROBE_ALIVE }).runs[0].status, "running", "a pid that answers signal 0 stays running");
  assert.equal(scanCampaignRuns(runsRoot, { probe: PROBE_EPERM }).runs[0].status, "running", "EPERM (pid owned by another user) counts as alive");
});

test("stale overlay: pid-less, non-integer, non-positive and non-detached runs are never stale", () => {
  const { runsRoot } = makeRepo();
  const cases = [
    ["nopid", { pid: undefined }],
    ["fracpid", { pid: 1.5 }],
    ["zeropid", { pid: 0 }],
    ["negpid", { pid: -7 }],
    ["nondetached", { detached: false }],
    ["detachedmissing", { detached: undefined }],
  ];
  for (const [id, overrides] of cases) {
    writeRun(runsRoot, `agile-campaign-dead/${id}.json`, { ...campaignFixture({ ...overrides, pid: overrides.pid }), runId: id, updatedAt: 100 });
  }
  const result = scanCampaignRuns(runsRoot, { probe: PROBE_DEAD });
  const actual = result.runs.map((run) => [run.runId, run.status]).sort();
  const expected = cases.map(([id]) => [id, "running"]).sort();
  assert.deepEqual(
    actual,
    expected,
    "missing owner identity is never interpreted as proof that execution stopped",
  );
});

test("stale overlay is read-only: run-state files are byte-identical after listing", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-1.json", campaignFixture());
  writeRun(runsRoot, "agile-campaign-dead/camp-2.json", campaignFixture({ runId: "camp-2", updatedAt: 800, detached: false }));
  const files = ["camp-1.json", "camp-2.json"].map((name) => path.join(runsRoot, "agile-campaign-dead", name));
  const before = files.map((file) => fs.readFileSync(file));
  const result = scanCampaignRuns(runsRoot, { probe: PROBE_DEAD });
  assert.equal(result.runs.find((run) => run.runId === "camp-1").status, "failed-stale");
  files.forEach((file, index) => assert.deepEqual(fs.readFileSync(file), before[index], `${path.basename(file)} is byte-identical`));
});

test("status=running filter still returns the dead-host run, reported failed-stale", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-1.json", campaignFixture());
  writeRun(runsRoot, "flow-live/live-1.json", { ...RUNNING, runId: "live-1", detached: undefined, pid: undefined });
  const result = scanCampaignRuns(runsRoot, { status: "running", probe: PROBE_DEAD });
  const byId = Object.fromEntries(result.runs.map((run) => [run.runId, run.status]));
  assert.deepEqual(Object.keys(byId).sort(), ["camp-1", "live-1"], "the filter matches on-disk status: the dead run is still discoverable");
  assert.equal(byId["camp-1"], "failed-stale");
  assert.equal(byId["live-1"], "running");
});

test("campaignsTool list applies the stale overlay through the injectable probe", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-1.json", campaignFixture());
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD });
  const result = await tool({ action: "list" });
  assert.equal(result.ok, true);
  assert.equal(result.result.runs[0].status, "failed-stale");
});

// ---- resume delegation (campaign-control-upgrade increment 2) ----
// The launch entry is injected (DI): launch.ts imports taskflow-launch.ts, so a direct
// import of runLaunch here would close a module cycle. The stub records every invocation.
function campaignRunDef(root, leafIds = ["aaa", "bbb"]) {
  return {
    name: "agile-campaign-test",
    concurrency: 1,
    phases: [
      { id: "repo-setup-check", type: "script" },
      ...leafIds.map((id) => ({
        id: `leaf-${id}`,
        type: "flow",
        def: {
          args: {
            gateCommand: { default: "npm run test:unit" },
            repoCwd: { default: root },
            worktreeCwd: { default: path.join(root, `wt-${id}`) },
            mergeModel: { default: "vllm-router/qwen4-35b-a3b" },
          },
        },
      })),
      { id: "campaign-report", type: "script", final: true },
    ],
  };
}

function campaignRunState(root, overrides = {}) {
  return {
    runId: "camp-1", flowName: "agile-campaign-test", status: "running",
    createdAt: 100, updatedAt: 900, cwd: root, detached: true, pid: 424242,
    def: campaignRunDef(root),
    phases: {
      "repo-setup-check": { id: "repo-setup-check", status: "done" },
      "leaf-aaa": { id: "leaf-aaa", status: "done" },
      "leaf-bbb": { id: "leaf-bbb", status: "failed", error: "boom" },
      "campaign-report": { id: "campaign-report", status: "pending" },
    },
    ...overrides,
  };
}

function launchStub(result = { action: "start", runId: "camp-2", cwd: "/repo", leafIds: ["aaa", "bbb"] }) {
  const calls = [];
  const entry = async (input, opts) => {
    calls.push({ input, opts });
    return result;
  };
  return { calls, entry };
}

function resumeFixture(state, launchResult) {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", state(root));
  const stub = launchStub(launchResult);
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: stub.entry });
  return { root, calls: stub.calls, tool };
}

test("resume relaunches a stale campaign run once with the task ids derived from its leaf phases", async () => {
  const fx = resumeFixture((root) => campaignRunState(root));
  const result = await fx.tool({ action: "resume", runId: "camp-1" });
  assert.equal(result.ok, true);
  assert.equal(fx.calls.length, 1, "the launch entry is invoked exactly once");
  assert.deepEqual(fx.calls[0].input.tasks, ["aaa", "bbb"], "task ids derived from the leaf-<taskId> phase ids");
  assert.equal(fx.calls[0].input.testCommand, "npm run test:unit", "gateCommand recovered from the persisted def");
  assert.equal(fx.calls[0].input.mergeModel, "vllm-router/qwen4-35b-a3b", "mergeModel recovered when baked");
  assert.equal(fx.calls[0].opts.cwd, fx.root, "the run's repo is the launch cwd");
  assert.equal(result.result.runId, "camp-2", "the result carries the launch outcome including the new run id");
});

test("resume recovers the endGate option from the persisted campaign-end-gate phase", async () => {
  const withFlag = (root) => {
    const state = campaignRunState(root);
    state.def.phases.push({ id: "campaign-end-gate", type: "script", run: ["node", "end-gate.mjs", root, "--end-gate"] });
    return state;
  };
  const fx = resumeFixture(withFlag);
  const result = await fx.tool({ action: "resume", runId: "camp-1" });
  assert.equal(result.ok, true);
  assert.equal(fx.calls[0].input.endGate, true, "the baked --end-gate flag must survive resume");

  const fxOff = resumeFixture((root) => campaignRunState(root));
  await fxOff.tool({ action: "resume", runId: "camp-1" });
  assert.equal(fxOff.calls[0].input.endGate, undefined, "no flag in the persisted def: option stays off");
});

test("resume relaunches a failed campaign run the same way", async () => {
  const fx = resumeFixture((root) => campaignRunState(root, { status: "failed", pid: undefined }));
  const result = await fx.tool({ action: "resume", runId: "camp-1" });
  assert.equal(result.ok, true);
  assert.equal(fx.calls.length, 1);
  assert.deepEqual(fx.calls[0].input.tasks, ["aaa", "bbb"]);
});

test("resume rejects a live run by name without launching", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const fx = launchStub();
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_ALIVE, resumeLaunch: fx.entry });
  const result = await tool({ action: "resume", runId: "camp-1" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /still live/);
  assert.deepEqual(fx.calls, [], "no launch invocation for a live run");
  void root;
});

test("resume without a runId fails by name and never launches", async () => {
  const { root } = makeRepo();
  const fx = launchStub();
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });
  const result = await tool({ action: "resume" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /requires runId/);
  assert.deepEqual(fx.calls, []);
});

test("resume with an unknown, unsafe or non-campaign runId fails by name without launching", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "some-flow/other-1.json", { ...campaignRunState(root, { runId: "other-1", flowName: "agile-focus" }) });
  const fx = launchStub();
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });

  const missing = await tool({ action: "resume", runId: "no-such-run" });
  assert.equal(missing.ok, false);
  assert.match(missing.error.message, /no-such-run/, "the error names the run id");

  const unsafe = await tool({ action: "resume", runId: "../escape" });
  assert.equal(unsafe.ok, false);
  assert.match(unsafe.error.message, /unsafe/);

  const nonCampaign = await tool({ action: "resume", runId: "other-1" });
  assert.equal(nonCampaign.ok, false);
  assert.match(nonCampaign.error.message, /not a campaign/);
  assert.deepEqual(fx.calls, [], "no launch invocation for any unusable target");
});

test("resume rejects completed, paused and blocked runs by name without launching", async () => {
  for (const status of ["completed", "paused", "blocked"]) {
    const { root, runsRoot } = makeRepo();
    writeRun(runsRoot, `agile-campaign-test/${status}.json`, campaignRunState(root, { runId: status, status, pid: undefined, detached: undefined }));
    const fx = launchStub();
    const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });
    const result = await tool({ action: "resume", runId: status });
    assert.equal(result.ok, false, `${status} must not be resumable`);
    assert.match(result.error.message, new RegExp(status), "the error names the on-disk status");
    assert.deepEqual(fx.calls, [], `no launch invocation for a ${status} run`);
  }
});

test("resume fails by name when the launch parameters are unrecoverable, without launching", async () => {
  // No gateCommand baked into the leaf defs.
  {
    const { root, runsRoot } = makeRepo();
    const state = campaignRunState(root);
    state.def.phases.forEach((phase) => { if (phase.id?.startsWith("leaf-")) delete phase.def.args.gateCommand; });
    writeRun(runsRoot, "agile-campaign-test/camp-1.json", state);
    const fx = launchStub();
    const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });
    const result = await tool({ action: "resume", runId: "camp-1" });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /gateCommand/, "the missing parameter is named");
    assert.deepEqual(fx.calls, []);
  }
  // No leaf phases at all: no task ids can be derived.
  {
    const { root, runsRoot } = makeRepo();
    const state = campaignRunState(root, { def: { name: "agile-campaign-test", concurrency: 1, phases: [{ id: "repo-setup-check", type: "script" }] } });
    writeRun(runsRoot, "agile-campaign-test/camp-1.json", state);
    const fx = launchStub();
    const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });
    const result = await tool({ action: "resume", runId: "camp-1" });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /leaf/);
    assert.deepEqual(fx.calls, []);
  }
  // No cwd anywhere: the launch repo is unrecoverable.
  {
    const { root, runsRoot } = makeRepo();
    const state = campaignRunState(root, { cwd: undefined });
    state.def.phases.forEach((phase) => { if (phase.id?.startsWith("leaf-")) delete phase.def.args.repoCwd; });
    writeRun(runsRoot, "agile-campaign-test/camp-1.json", state);
    const fx = launchStub();
    const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_DEAD, resumeLaunch: fx.entry });
    const result = await tool({ action: "resume", runId: "camp-1" });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /repo|cwd/);
    assert.deepEqual(fx.calls, []);
  }
});

// ---- logs tail (campaign-control-upgrade increment 3) ----

/** Snapshot every file under dir (path -> bytes) to prove read-only behaviour. */
function snapshotTree(dir) {
  const out = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) walk(file);
      else out.set(file, fs.readFileSync(file));
    }
  };
  walk(dir);
  return out;
}

function assertSameTree(before, after) {
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), "no file created or removed");
  for (const [file, bytes] of before) assert.deepEqual(after.get(file), bytes, `${path.basename(file)} byte-identical`);
}

test("logs returns the tail of the leaf worktree's post-merge-gate.log (default 200, explicit count)", async () => {
  const { root, runsRoot } = makeRepo();
  const artifactDir = path.join(root, "wt-aaa", ".taskflow-mvp");
  fs.mkdirSync(artifactDir, { recursive: true });
  const logLines = Array.from({ length: 300 }, (_, index) => `gate line ${index + 1}`);
  fs.writeFileSync(path.join(artifactDir, "post-merge-gate.log"), `${logLines.join("\n")}\n`);
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const tool = campaignsTool("pi-facade", { cwd: root });

  const defaulted = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
  assert.equal(defaulted.ok, true);
  assert.equal(defaulted.result.lines.length, 200, "the default tail is the last 200 lines");
  assert.equal(defaulted.result.lines[0], "gate line 101");
  assert.equal(defaulted.result.lines[199], "gate line 300");
  assert.equal(defaulted.result.source, path.join(artifactDir, "post-merge-gate.log"), "the source file is named");

  const explicit = await tool({ action: "logs", runId: "camp-1", taskId: "aaa", lines: 50 });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.result.lines.length, 50);
  assert.equal(explicit.result.lines[0], "gate line 251");
  assert.equal(explicit.result.source, path.join(artifactDir, "post-merge-gate.log"));
});

test("logs falls back to the per-task result JSON when no merge-gate log exists", async () => {
  const { root, runsRoot } = makeRepo();
  const resultsDir = path.join(root, ".pi", "taskflows", "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "aaa.json"), `${JSON.stringify({ status: "merged", verdict: "pass" }, null, 2)}\n`);
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const tool = campaignsTool("pi-facade", { cwd: root });
  const result = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
  assert.equal(result.ok, true);
  assert.equal(result.result.source, path.join(resultsDir, "aaa.json"), "the result file is named as the source");
  assert.ok(result.result.lines.length >= 1);
});

test("logs finds the run-suffixed result variant <taskId>.<runId>.json", async () => {
  const { root, runsRoot } = makeRepo();
  const resultsDir = path.join(root, ".pi", "taskflows", "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "aaa.tailrun9.json"), '{"verdict":"pass"}\n');
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const tool = campaignsTool("pi-facade", { cwd: root });
  const result = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
  assert.equal(result.ok, true);
  assert.equal(result.result.source, path.join(resultsDir, "aaa.tailrun9.json"));
});

test("logs without a taskId returns campaign-level result evidence, naming the source", async () => {
  const { root, runsRoot } = makeRepo();
  const resultsDir = path.join(root, ".pi", "taskflows", "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "campaign-integration.json"), `${JSON.stringify({ runId: "tail-1", status: "green" }, null, 2)}\n`);
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const tool = campaignsTool("pi-facade", { cwd: root });
  const result = await tool({ action: "logs", runId: "camp-1" });
  assert.equal(result.ok, true);
  assert.equal(result.result.source, path.join(resultsDir, "campaign-integration.json"));
  assert.equal(result.result.taskId, undefined, "no task scope is reported for campaign-level evidence");
});

test("logs locates the leaf worktree through the worktree-root convention when the def bakes no worktreeCwd", async () => {
  const { root, runsRoot } = makeRepo();
  // The launcher hashes the slash-normalized repo (campaign.ts buildCampaignDef); resolve the
  // convention root through the exported resolver, with TF_MVP_WORKTREE_ROOT pinning the parent
  // so the fixture never touches the platform default root.
  const prevRootEnv = process.env.TF_MVP_WORKTREE_ROOT;
  process.env.TF_MVP_WORKTREE_ROOT = os.tmpdir();
  const conventionRoot = campaignWorktreeRoot(root);
  const artifactDir = path.join(conventionRoot, "aaa", ".taskflow-mvp");
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, "post-merge-gate.log"), "convention line\n");
  try {
    const state = campaignRunState(root);
    state.def.phases.forEach((phase) => { if (phase.id === "leaf-aaa") delete phase.def.args.worktreeCwd; });
    writeRun(runsRoot, "agile-campaign-test/camp-1.json", state);
    const tool = campaignsTool("pi-facade", { cwd: root });
    const result = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
    assert.equal(result.ok, true);
    assert.equal(result.result.source, path.join(artifactDir, "post-merge-gate.log"), "the convention worktree is searched when nothing is baked");
  } finally {
    if (prevRootEnv === undefined) delete process.env.TF_MVP_WORKTREE_ROOT;
    else process.env.TF_MVP_WORKTREE_ROOT = prevRootEnv;
    fs.rmSync(conventionRoot, { recursive: true, force: true });
  }
});

test("logs with no evidence fails by name listing the searched paths and creates nothing", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const before = snapshotTree(root);
  const tool = campaignsTool("pi-facade", { cwd: root });
  const result = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /post-merge-gate\.log/, "the searched gate-log paths are named");
  assert.match(result.error.message, /aaa\.json/, "the searched result paths are named");
  assertSameTree(before, snapshotTree(root));
});

test("logs leaves every evidence file byte-identical", async () => {
  const { root, runsRoot } = makeRepo();
  const artifactDir = path.join(root, "wt-aaa", ".taskflow-mvp");
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(path.join(artifactDir, "post-merge-gate.log"), "line one\nline two\n");
  const resultsDir = path.join(root, ".pi", "taskflows", "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "aaa.json"), '{"verdict":"pass"}\n');
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", campaignRunState(root));
  const before = snapshotTree(root);
  const tool = campaignsTool("pi-facade", { cwd: root });
  const result = await tool({ action: "logs", runId: "camp-1", taskId: "aaa" });
  assert.equal(result.ok, true);
  assert.equal(result.result.source, path.join(artifactDir, "post-merge-gate.log"), "the merge-gate log wins over the result JSON when both exist");
  assertSameTree(before, snapshotTree(root));
});

test("logs without a runId or with an unknown runId fails by name", async () => {
  const { root } = makeRepo();
  const tool = campaignsTool("pi-facade", { cwd: root });
  const missing = await tool({ action: "logs" });
  assert.equal(missing.ok, false);
  assert.match(missing.error.message, /requires runId/);
  const unknown = await tool({ action: "logs", runId: "no-such-run" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error.message, /no-such-run/);
});
// ---- freeze-zombie liveness (Relampa zombie ...mxt0n66l: dead/frozen runner, pid reuse blind spot) ----
const FROZEN = Date.now() - 11 * 60 * 1000;

test("freeze-zombie overlay: empty phases + frozen state reports failed-stale even when the pid answers signal 0", () => {
  const { runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-z.json", { ...campaignFixture(), runId: "camp-z", phases: {}, updatedAt: FROZEN });
  writeRun(runsRoot, "agile-campaign-dead/camp-f.json", { ...campaignFixture(), runId: "camp-f", updatedAt: FROZEN });
  const byId = Object.fromEntries(scanCampaignRuns(runsRoot, { probe: PROBE_ALIVE }).runs.map((run) => [run.runId, run.status]));
  assert.equal(byId["camp-z"], "failed-stale", "a detached run that never started any phase is dead by definition");
  assert.equal(byId["camp-f"], "running", "the window alone is not proof: phases must also be empty");
});

test("resume accepts a freeze-zombie whose pid still answers signal 0", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-test/camp-1.json", { ...campaignRunState(root), phases: {}, updatedAt: FROZEN });
  const stub = launchStub();
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_ALIVE, resumeLaunch: stub.entry });
  const result = await tool({ action: "resume", runId: "camp-1" });
  assert.equal(result.ok, true);
  assert.equal(stub.calls.length, 1, "the zombie outranks the signal-0 verdict and resumes");
});

test("stop terminalizes an unreachable run: freeze-zombie flips the state to failed after a best-effort control stop", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-z.json", { ...campaignFixture(), runId: "camp-z", phases: {}, updatedAt: FROZEN });
  const calls = [];
  const host = Object.fromEntries(["launch", "attach", "status", "wait", "stop"].map((method) => [method, (...args) => {
    calls.push({ method, args });
    return method === "stop" ? { runId: "camp-z", status: "failed" } : undefined;
  }]));
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_ALIVE }, () => host);
  const result = await tool({ action: "stop", runId: "camp-z" });
  assert.equal(result.ok, true);
  assert.equal(result.result.terminalized, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(runsRoot, "agile-campaign-dead", "camp-z.json"), "utf8"));
  assert.equal(onDisk.status, "failed");
  assert.equal(onDisk.phases.__detach__.status, "failed", "the terminal marker follows the fail() shape");
  assert.deepEqual(calls, [{ method: "stop", args: ["camp-z"] }], "the control channel is attempted best-effort first");
});

test("stop on a reachable run with an existing state file delegates and leaves the file untouched", async () => {
  const { root, runsRoot } = makeRepo();
  writeRun(runsRoot, "agile-campaign-dead/camp-r.json", { ...campaignFixture(), runId: "camp-r", updatedAt: Date.now() });
  const calls = [];
  const host = Object.fromEntries(["launch", "attach", "status", "wait", "stop"].map((method) => [method, (...args) => {
    calls.push({ method, args });
    return method === "stop" ? { runId: "camp-r", status: "paused" } : undefined;
  }]));
  const tool = campaignsTool("pi-facade", { cwd: root, probe: PROBE_ALIVE }, () => host);
  const result = await tool({ action: "stop", runId: "camp-r" });
  assert.equal(result.ok, true);
  assert.equal(result.result.status, "paused", "the host state is returned as-is");
  assert.equal(result.result.terminalized, undefined, "a reachable run is not terminalized");
  const onDisk = JSON.parse(fs.readFileSync(path.join(runsRoot, "agile-campaign-dead", "camp-r.json"), "utf8"));
  assert.equal(onDisk.status, "running", "the state file is untouched");
  assert.equal(onDisk.phases.__detach__, undefined, "no terminal marker is written");
  assert.deepEqual(calls, [{ method: "stop", args: ["camp-r"] }], "the control channel handles it");
});
