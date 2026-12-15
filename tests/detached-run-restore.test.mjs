import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { detachedViewKey, isLiveCampaignRun, isLiveDetachedRun, restoreDetachedRuns } from "../extensions/pi-agile/taskflow-launch.ts";

// A child that prints its own pid and exits: once spawnSync returns the pid is dead.
function deadPid() {
  const { stdout } = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid)); process.exit(0);"], { encoding: "utf8" });
  const pid = Number(String(stdout).trim());
  assert.ok(Number.isInteger(pid) && pid > 0, `child printed a usable pid, got ${JSON.stringify(stdout)}`);
  return pid;
}

test("isLiveDetachedRun keeps a running non-detached run live without any pid", () => {
  assert.equal(isLiveDetachedRun({ status: "running", detached: false }), true);
  assert.equal(isLiveDetachedRun({ status: "running" }), true, "a missing detached flag is the non-detached branch");
  assert.equal(isLiveDetachedRun({ status: "running", detached: false, pid: 0 }), true, "pid is irrelevant while not detached");
});

test("isLiveDetachedRun rejects every non-running status", () => {
  for (const status of ["completed", "failed", "paused", "blocked"]) {
    assert.equal(isLiveDetachedRun({ status, detached: true, pid: process.pid }), false, `${status} detached run is not live`);
    assert.equal(isLiveDetachedRun({ status, detached: false }), false, `${status} non-detached run is not live`);
  }
});

test("isLiveDetachedRun rejects a detached run without a valid pid", () => {
  for (const pid of [undefined, null, 0, -1, 1.5, "42"]) {
    assert.equal(isLiveDetachedRun({ status: "running", detached: true, pid }), false, `pid ${JSON.stringify(pid)} is not a valid runner pid`);
  }
});

test("isLiveDetachedRun treats EPERM as alive (pid owned by another user)", () => {
  const original = process.kill;
  try {
    process.kill = () => { const error = new Error("denied"); error.code = "EPERM"; throw error; };
    assert.equal(isLiveDetachedRun({ status: "running", detached: true, pid: 4242 }), true);
  } finally { process.kill = original; }
});

test("isLiveDetachedRun rejects a genuinely dead runner pid", () => {
  const pid = deadPid();
  assert.equal(isLiveDetachedRun({ status: "running", detached: true, pid }), false);
});

test("isLiveDetachedRun accepts a live runner pid", () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000);"], { stdio: "ignore" });
  try {
    assert.equal(isLiveDetachedRun({ status: "running", detached: true, pid: child.pid }), true);
  } finally {
    child.kill();
  }
});

test("isLiveCampaignRun keeps exact parity with the pre-refactor inline check", () => {
  const legacy = (run) => {
    if (run.status !== "running" || !run.flowName.startsWith("agile-campaign-")) return false;
    if (!run.detached) return true;
    if (!Number.isInteger(run.pid) || run.pid < 1) return false;
    try { process.kill(run.pid, 0); return true; }
    catch (error) { return error.code === "EPERM"; }
  };
  const dead = deadPid();
  const original = process.kill;
  const killModes = {
    alive: () => {},
    dead: () => { const error = new Error("dead"); error.code = "ESRCH"; throw error; },
    denied: () => { const error = new Error("denied"); error.code = "EPERM"; throw error; },
  };
  try {
    for (const [mode, kill] of Object.entries(killModes)) {
      process.kill = kill;
      for (const flowName of ["agile-campaign-E1", "agile-campaign-", "sprint-flow", ""]) {
        for (const status of ["running", "completed"]) {
          for (const detached of [undefined, false, true]) {
            for (const pid of [undefined, 0, -3, 1.5, dead, process.pid]) {
              const run = { flowName, status, detached, pid };
              assert.equal(isLiveCampaignRun(run), legacy(run), `parity broke for ${JSON.stringify(run)} with kill=${mode}`);
            }
          }
        }
      }
    }
  } finally { process.kill = original; }
});

test("restoreDetachedRuns re-attaches live detached runs in cwd without any flow-name filter", async () => {
  const calls = [];
  const host = { attach: (runId, ui, options) => { calls.push({ runId, ui, options }); } };
  const cwd = process.cwd();
  const seen = new Set();
  // The candidates carry NO flowName field at all: selection must not need one.
  const runs = [
    { runId: "run-a", status: "running", cwd, detached: true, pid: process.pid },
    { runId: "run-b", status: "running", cwd: resolve(cwd, "other"), detached: true, pid: process.pid },
  ];
  const outcome = await restoreDetachedRuns(host, runs, { cwd, sessionId: "sess-1", ui: "fake-ui", seen, options: { emitResult: false } });
  assert.deepEqual(outcome, { restored: ["run-a"], failed: [] }, "only the cwd-local run is restored");
  assert.deepEqual(calls, [{ runId: "run-a", ui: "fake-ui", options: { emitResult: false } }], "attach carries the caller options verbatim");
  assert.deepEqual([...seen], [detachedViewKey("sess-1", "run-a")], "the seen set records exactly the restored run");
});

test("restoreDetachedRuns skips dead, finished, foreign-cwd and non-detached runs", async () => {
  const calls = [];
  const host = { attach: (runId) => { calls.push(runId); } };
  const cwd = process.cwd();
  const runs = [
    { runId: "dead", status: "running", cwd, detached: true, pid: deadPid() },
    { runId: "finished", status: "completed", cwd, detached: true, pid: process.pid },
    { runId: "foreign", status: "running", cwd: resolve(cwd, "..", "elsewhere"), detached: true, pid: process.pid },
    { runId: "owned", status: "running", cwd, detached: false },
    { runId: "nopid", status: "running", cwd, detached: true, pid: undefined },
  ];
  const outcome = await restoreDetachedRuns(host, runs, { cwd, sessionId: "sess-1", ui: "fake-ui", seen: new Set(), options: { emitResult: false } });
  assert.deepEqual(outcome, { restored: [], failed: [] }, "nothing eligible: no attaches and no failures");
  assert.deepEqual(calls, []);
});

test("restoreDetachedRuns dedupes per session: another session attaches, the same session does not", async () => {
  const calls = [];
  const host = { attach: (runId) => { calls.push(runId); } };
  const cwd = process.cwd();
  const run = { runId: "run-x", status: "running", cwd, detached: true, pid: process.pid };
  const seenA = new Set();
  const opts = (sessionId, seen) => ({ cwd, sessionId, ui: "fake-ui", seen, options: { emitResult: false } });
  assert.deepEqual((await restoreDetachedRuns(host, [run], opts("sess-A", seenA))).restored, ["run-x"]);
  assert.deepEqual(await restoreDetachedRuns(host, [run], opts("sess-A", seenA)), { restored: [], failed: [] },
    "the same session never stacks a second view on a run it already attached");
  assert.deepEqual((await restoreDetachedRuns(host, [run], opts("sess-B", new Set()))).restored, ["run-x"],
    "a different session restores its own view");
  assert.deepEqual(calls, ["run-x", "run-x"]);
});

test("restoreDetachedRuns degrades per run: one failed attach never skips the rest", async () => {
  const calls = [];
  const host = { attach: (runId) => {
    calls.push(runId);
    if (runId === "run-bad") throw new Error("view rejected");
  } };
  const cwd = process.cwd();
  const seen = new Set();
  const runs = [
    { runId: "run-bad", status: "running", cwd, detached: true, pid: process.pid },
    { runId: "run-ok", status: "running", cwd, detached: true, pid: process.pid },
  ];
  const outcome = await restoreDetachedRuns(host, runs, { cwd, sessionId: "sess-1", ui: "fake-ui", seen, options: { emitResult: false } });
  assert.deepEqual(outcome.restored, ["run-ok"]);
  assert.deepEqual(outcome.failed, [{ runId: "run-bad", message: "view rejected" }]);
  assert.deepEqual(calls, ["run-bad", "run-ok"], "the failing run does not stop later candidates");
  assert.deepEqual([...seen], [detachedViewKey("sess-1", "run-ok")], "a failed attach is not recorded as attached");
});

test("index.ts and taskflow-launch.ts wire restore, dedupe and the refactored liveness guard", () => {
  const index = readFileSync(new URL("../extensions/pi-agile/index.ts", import.meta.url), "utf8");
  const launch = readFileSync(new URL("../extensions/pi-agile/taskflow-launch.ts", import.meta.url), "utf8");

  // Restore runs before the watcher bind, with the session id and emitResult:false.
  const restoreIdx = index.indexOf("restoreDetachedRuns(host, runs");
  const watcherIdx = index.indexOf("if (active.length > 0) await bindFailureWatcher(cwd);");
  assert.ok(restoreIdx !== -1 && watcherIdx !== -1 && restoreIdx < watcherIdx, "restore runs before the watcher bind");
  assert.match(index, /sessionId:\s*ctx\.sessionManager\.getSessionId\(\),\s*ui:\s*ctx\.ui,\s*seen:\s*attachedViews,\s*options:\s*\{\s*emitResult:\s*false\s*\}/);
  assert.match(index, /for \(const failure of restored\.failed\) \{\s*diagnose\(/, "per-run restore failures are diagnosed");

  // The campaign watcher block stays byte-identical.
  assert.match(index, /for \(const run of active\) campaignCwds\.set\(run\.runId, cwd\);\s*if \(active\.length > 0\) await bindFailureWatcher\(cwd\);/);
  assert.match(index, /session_start watcher restore failed after retry/);

  // Dedupe recorded at BOTH launch paths: agile_run (attached result) and agile_taskflow (detached start).
  assert.match(index, /if \(result\.attached === true\) attachedViews\.add\(detachedViewKey\(ctx\.sessionManager\.getSessionId\(\), result\.runId\)\);/);
  assert.match(index, /if \(\(params\.action \?\? "start"\) === "start" && params\.ownership === "detached"\) \{\s*[\s\S]*?attachedViews\.add\(detachedViewKey\(ctx\.sessionManager\.getSessionId\(\), result\.result\.runId\)\);\s*\}/);

  // taskflow-launch.ts exports the new surface and isLiveCampaignRun is prefix && helper.
  assert.match(launch, /export function detachedViewKey\(sessionId: string, runId: string\): string/);
  assert.match(launch, /export function isLiveDetachedRun\(\s*run: \{ status: string; detached\?: boolean; pid\?: unknown \},\s*probe: LivenessProbe = defaultLivenessProbe,\s*\): boolean/);
  assert.match(launch, /export async function restoreDetachedRuns\(/);
  assert.match(launch, /return run\.flowName\.startsWith\("agile-campaign-"\) && isLiveDetachedRun\(run\);/);
});