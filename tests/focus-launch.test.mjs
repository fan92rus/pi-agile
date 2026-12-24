// focus-direct-launch pins: one-call launch of the saved agile-focus flow for a single task.
// Contract: args assembled from taskText + cwd; run hosted at the target cwd; blocker mirror
// outside the checkout; single-writer guard per repo; hygiene warnings never refuse.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  FOCUS_FLOW_NAME,
  focusFlowArgs,
  blockerDirFor,
  focusGuardHit,
  focusHygieneWarnings,
  focusLaunch,
} from "../extensions/pi-agile/focus-launch.ts";

const INSTALL_ROOT = "D:/Documents/Repositories/pi-agile";

// LivenessProbe semantics: the probe THROWS to say dead (ESRCH); a silent return means alive.
const PROBE_ALIVE = () => {};
const PROBE_DEAD = () => {
  throw Object.assign(new Error("no such process"), { code: "ESRCH" });
};

function tempRepo(opts) {
  const options = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "focus-launch-"));
  const git = (args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 30_000 });
  git(["init", "-q"]);
  if (options.ignore) fs.writeFileSync(path.join(root, ".gitignore"), ".taskflow-mvp/\n.pi/\n");
  git(["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"]);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
  if (options.dirty) fs.writeFileSync(path.join(root, "stray.txt"), "x");
  return root;
}

function writeRun(runsRoot, flowDir, runId, state) {
  const dir = path.join(runsRoot, flowDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${runId}.json`);
  fs.writeFileSync(file, JSON.stringify(Object.assign({ runId, flowName: flowDir }, state)));
  return file;
}

test("focusFlowArgs assembles the saved-flow args with the target as issueCwd and the install root as script root", () => {
  const target = "D:/repos/relampa";
  const args = focusFlowArgs({ taskText: "one task" }, INSTALL_ROOT, target, 1700);
  assert.equal(args.issueCwd, "D:/repos/relampa");
  assert.equal(args.scriptCwd, INSTALL_ROOT.split(path.sep).join("/"));
  assert.equal(args.flowSource, path.join(INSTALL_ROOT, "docs", "plans", "taskflow-pilot", "agile-focus.json").split(path.sep).join("/"));
  assert.equal(args.gateCommand, "npm run test:unit", "default gate command");
  assert.equal("planSeed" in args, false);
  assert.equal("openspecSlug" in args, false);
  const withExtras = focusFlowArgs({ taskText: "t", gateCommand: "npm run test:gate", planSeed: " seed ", openspecSlug: "my-change" }, INSTALL_ROOT, target, 1700);
  assert.equal(withExtras.gateCommand, "npm run test:gate");
  assert.equal(withExtras.planSeed, " seed ");
  assert.equal(withExtras.openspecSlug, "my-change");
});

test("blockerDirFor lives outside the target checkout in a siblings directory keyed by the repo name", () => {
  const target = "D:/repos/relampa";
  const dir = blockerDirFor(target, 42);
  assert.ok(!dir.startsWith(path.resolve(target) + path.sep), "the mirror is not inside the checkout");
  assert.ok(dir.includes(path.join(path.dirname(path.resolve(target)), "relampa-focus-blockers").split(path.sep).join("/")), "siblings dir keyed by repo name");
  assert.ok(dir.endsWith("run-42"));
});

test("the guard refuses base-vs-base and focus-vs-campaign collisions in the same repo, naming the live run", () => {
  const runsRoot = path.join(tempRepo(), ".pi", "taskflows", "runs");
  const target = "D:/repos/relampa";
  writeRun(runsRoot, "agile-focus", "run-live-1", { status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(), cwd: target });
  const hit = focusGuardHit(runsRoot, target, PROBE_ALIVE);
  assert.equal(hit && hit.runId, "run-live-1");
  assert.equal(hit && hit.flowName, "agile-focus");
  writeRun(runsRoot, "agile-campaign-x", "run-live-2", { status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(), cwd: target });
  const hit2 = focusGuardHit(runsRoot, target, PROBE_ALIVE);
  assert.ok(hit2, "a live campaign run collides with a direct launch");
  assert.equal(focusGuardHit(runsRoot, "D:/repos/other", PROBE_ALIVE), null, "another repo does not collide");
});

test("the guard ignores dead runs, foreign flow names and freeze-free states", () => {
  const deadRoot = path.join(tempRepo(), "runs");
  const deadTarget = "D:/repos/relampa";
  writeRun(deadRoot, "agile-focus", "run-dead", { status: "running", detached: true, pid: 4244, phases: { a: {} }, updatedAt: Date.now(), cwd: deadTarget });
  assert.equal(focusGuardHit(deadRoot, deadTarget, PROBE_DEAD), null, "a dead run does not refuse");

  const foreignRoot = path.join(tempRepo(), "runs");
  writeRun(foreignRoot, "some-other-flow", "run-foreign", { status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(), cwd: deadTarget });
  assert.equal(focusGuardHit(foreignRoot, deadTarget, PROBE_ALIVE), null, "a foreign flow name does not refuse");

  const zombieRoot = path.join(tempRepo(), "runs");
  writeRun(zombieRoot, "agile-focus", "run-zombie", { status: "running", detached: true, pid: process.pid, phases: {}, updatedAt: Date.now() - 60 * 60 * 1000, cwd: deadTarget });
  const hit = focusGuardHit(zombieRoot, deadTarget, PROBE_DEAD, Date.now());
  assert.equal(hit && hit.runId, "run-zombie", "a freeze zombie refuses even when the probe calls the pid dead");
});

test("the guard falls back to the baked repoCwd when the run state carries no cwd", () => {
  const runsRoot = path.join(tempRepo(), ".pi", "taskflows", "runs");
  const target = "D:/repos/relampa";
  writeRun(runsRoot, "agile-campaign-x", "run-baked", {
    status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(),
    def: { args: { repoCwd: target } },
  });
  const hit = focusGuardHit(runsRoot, target, PROBE_ALIVE);
  assert.equal(hit && hit.runId, "run-baked");
});

test("the guard also refuses while a live agile-fast run holds the repo (shared by both entries)", () => {
  const runsRoot = path.join(tempRepo(), ".pi", "taskflows", "runs");
  const target = "D:/repos/relampa";
  writeRun(runsRoot, "agile-fast", "run-fast-live", { status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(), cwd: target });
  const hit = focusGuardHit(runsRoot, target, PROBE_ALIVE);
  assert.equal(hit && hit.runId, "run-fast-live");
  assert.equal(hit && hit.flowName, "agile-fast");
  assert.equal(focusGuardHit(runsRoot, "D:/repos/other", PROBE_ALIVE), null, "another repo does not collide");
});

test("hygiene warnings name the consequence and the cure and never refuse", () => {
  const dirty = tempRepo({ dirty: true });
  const dirtyWarnings = focusHygieneWarnings(dirty);
  assert.ok(dirtyWarnings.some((w) => w.startsWith("dirty tree:") && w.includes("work-review diff")), "the dirty warning names the consequence");
  const cleanUnignored = tempRepo();
  const ignoreWarnings = focusHygieneWarnings(cleanUnignored);
  assert.ok(ignoreWarnings.some((w) => w.includes(".taskflow-mvp")), "the unignored-artifact warning names the cure");
  assert.ok(ignoreWarnings.some((w) => w.includes(".pi")), "the unignored-run-state warning names the cure");
  const cleanIgnored = tempRepo({ ignore: true });
  assert.deepEqual(focusHygieneWarnings(cleanIgnored), [], "a clean ignored tree warns about nothing");
});

test("focusLaunch hosts the saved flow at the target cwd, returns the runId and passes hygiene notes", async () => {
  const target = tempRepo({ ignore: true });
  fs.writeFileSync(path.join(target, "stray.txt"), "x");
  const launches = [];
  const hostCwds = [];
  const fakeHost = {
    async launch(request) {
      launches.push(request);
      return { runId: "run-f-1", state: { runId: "run-f-1", status: "running" } };
    },
  };
  const result = await focusLaunch(
    "pi-facade",
    {
      cwd: "D:/session",
      installRoot: INSTALL_ROOT,
      getHost: (cwd) => { hostCwds.push(cwd); return Promise.resolve(fakeHost); },
    },
    { taskText: "one task", cwd: target },
  );
  assert.equal(result.ok, true);
  assert.equal(result.result.runId, "run-f-1");
  assert.deepEqual(hostCwds, [path.resolve(target)], "the run is hosted at the target cwd");
  assert.equal(launches.length, 1);
  assert.equal(launches[0].flow, FOCUS_FLOW_NAME);
  assert.equal(launches[0].ownership, "detached");
  const args = launches[0].args;
  assert.equal(args.issueCwd, path.resolve(target).split(path.sep).join("/"));
  assert.equal(args.gateCommand, "npm run test:unit");
  assert.ok(Array.isArray(result.result.warnings));
  assert.ok(result.result.warnings.some((w) => w.startsWith("dirty tree:")), "the dirty note reaches the result");
});

test("focusLaunch with the fast flow launches agile-fast and points flowSource at the generated def", async () => {
  const target = tempRepo({ ignore: true });
  const launches = [];
  const fakeHost = {
    async launch(request) {
      launches.push(request);
      return { runId: "run-fast-1", state: { runId: "run-fast-1", status: "running" } };
    },
  };
  const result = await focusLaunch(
    "pi-facade",
    { cwd: "D:/session", installRoot: INSTALL_ROOT, getHost: () => Promise.resolve(fakeHost) },
    { taskText: "one task", cwd: target },
    "agile-fast",
  );
  assert.equal(result.ok, true);
  assert.equal(result.result.runId, "run-fast-1");
  assert.equal(launches.length, 1);
  assert.equal(launches[0].flow, "agile-fast", "the launch request carries the fast flow name");
  assert.equal(launches[0].ownership, "detached");
  const args = launches[0].args;
  assert.equal(args.flowSource, path.join(INSTALL_ROOT, "docs", "plans", "taskflow-pilot", "agile-fast.json").split(path.sep).join("/"),
    "flowSource points at the generated def under the install root");
  assert.equal(args.issueCwd, path.resolve(target).split(path.sep).join("/"));
  assert.equal(args.gateCommand, "npm run test:unit");
  assert.equal("planSeed" in args, false, "the fast surface carries no plan-stage argument");
});

test("focusLaunch refuses while a live run holds the repo, naming it, and validates taskText", async () => {
  const target = tempRepo({ ignore: true });
  const runsRoot = path.join(target, ".pi", "taskflows", "runs");
  writeRun(runsRoot, "agile-focus", "run-holder", { status: "running", detached: true, pid: process.pid, phases: { a: {} }, updatedAt: Date.now(), cwd: target });
  const result = await focusLaunch(
    "pi-facade",
    { cwd: "D:/session", installRoot: INSTALL_ROOT, getHost: () => Promise.reject(new Error("must not launch")) },
    { taskText: "one task", cwd: target },
  );
  assert.equal(result.ok, false);
  assert.ok(result.error.message.includes("run-holder"), "the refusal names the live run");
  assert.ok(result.error.message.includes("refusing to launch"));
  const empty = await focusLaunch("pi-facade", { cwd: target, installRoot: INSTALL_ROOT }, { taskText: "  " });
  assert.equal(empty.ok, false);
  assert.ok(empty.error.message.includes("taskText"));
});