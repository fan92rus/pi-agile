// br pi-agile-c3dj: agile_run accepts a single br task id and runs it through the isolated
// worktree path without campaign orchestration (no epic branch, no sprints, no epic close).
//
// The backend already exists: buildCampaignDef's `tasks` branch selects one leaf per id, skips
// non-leaves, routes closed ids to the closed set and merges to master. The gap this file pins is
// the public launch input: `tasks` on the agile_run schema, validated as exactly one of epic|tasks
// and passed through to the campaign builder with a single-leaf concurrency default.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Launch-time prune hook stub: the default script scans real worktree roots, tests stay hermetic.
const NOOP_PRUNE = path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

import { runLaunch } from "../extensions/pi-agile/launch.ts";

const T = (name, fn) => test(name, { timeout: 20000 }, fn);

/** Mock br: `show <ids> --json` and `list --all --json`, read-only as the launcher promises. */
function br(issues, children = {}) {
  const calls = [];
  const parentOf = new Map(Object.entries(children).flatMap(([parent, kids]) => kids.map((id) => [id, parent])));
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "show") {
      const ids = args.slice(1, -1);
      return JSON.stringify(ids.filter((id) => issues[id]).map((id) => issues[id]));
    }
    assert.deepEqual(args, ["list", "--all", "--json"]);
    return JSON.stringify(Object.keys(issues).map((id) => ({ id, parent: parentOf.get(id) ?? "" })));
  };
  return { run, calls };
}

function host() {
  const launches = [];
  return {
    launches,
    listRuns: () => [],
    launch: async (request) => {
      launches.push(request);
      return { runId: `run-${launches.length}`, state: { runId: `run-${launches.length}`, status: "running" } };
    },
    attach: async () => {},
  };
}

const leaf = (id, fields = {}) => ({
  id, title: `title ${id}`, status: "open", description: `Acceptance: implement ${id}`, dependencies: [], ...fields,
});

const flowLeaves = (def) => def.phases.filter((phase) => phase.type === "flow");

T("agile_run tasks mode launches exactly one leaf without epic scaffolding", async () => {
  // No Files: hint on purpose: a single leaf must be legal without one, which is what the
  // single-leaf concurrency default buys (the builder refuses maxParallel > 1 without a hint).
  const fixture = br({ "TASK-1": leaf("TASK-1") });
  const fx = host();
  const result = await runLaunch({ action: "start", tasks: ["TASK-1"], testCommand: "npm test", attachUi: false }, {
    cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => fx,
  });

  assert.deepEqual(result.leafIds, ["TASK-1"]);
  assert.equal(result.runId, "run-1");
  assert.equal(fx.launches.length, 1, "one Taskflow run is launched");

  const { define } = fx.launches[0];
  assert.match(define.name, /^agile-campaign-[a-f0-9]{12}$/, "tasks mode has no epic id to name the run");
  assert.equal(define.concurrency, 1, "a single leaf never claims parallelism");
  assert.deepEqual(flowLeaves(define).map((phase) => phase.def.args.issue.default), ["TASK-1"]);
  const phaseIds = define.phases.map((phase) => phase.id);
  assert.deepEqual(phaseIds.filter((id) => id.startsWith("epic-")), [], "no epic branch or epic landing phases");
  assert.ok(phaseIds.includes("campaign-integration") && phaseIds.includes("campaign-report"),
    "the campaign verdict phases still run for the single leaf");
  const report = define.phases.find((phase) => phase.id === "campaign-report");
  assert.equal(report.final, true);
  assert.ok(report.run.includes("TASK-1"), "the report grades this leaf's own merge and br close");
  const leafDef = flowLeaves(define)[0].def;
  assert.equal(leafDef.args.epicBranch?.default, "", "tasks mode bakes no epic branch: the empty schema default makes the merge-agent target rule fall back to master");
  assert.equal(leafDef.args.epicLock?.default, undefined, "no epic lock is baked into the leaf");
});

T("agile_run tasks mode skips non-leaves and fails when nothing eligible is left", async () => {
  const fixture = br({ P: leaf("P"), C: leaf("C"), "TASK-1": leaf("TASK-1"), CLOSED: leaf("CLOSED", { status: "closed" }) }, { P: ["C"] });
  const fx = host();
  const result = await runLaunch({ action: "start", tasks: ["P", "TASK-1"], testCommand: "npm test", attachUi: false }, {
    cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => fx,
  });
  assert.deepEqual(result.leafIds, ["TASK-1"], "a parent with children is not a campaign leaf");
  assert.ok(result.notes.some((note) => /skipped P: not a leaf/.test(note)), JSON.stringify(result.notes));

  await assert.rejects(
    runLaunch({ action: "start", tasks: ["P"], testCommand: "npm test", attachUi: false }, {
      cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => host(),
    }),
    /has no eligible open br leaves/,
  );
  await assert.rejects(
    runLaunch({ action: "start", tasks: ["CLOSED"], testCommand: "npm test", attachUi: false }, {
      cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => host(),
    }),
    /has no eligible open br leaves/,
    "an already closed task is nothing to launch",
  );
});

T("agile_run requires exactly one of epic or tasks before any run is created", async () => {
  const fixture = br({ EPIC: leaf("EPIC"), "TASK-1": leaf("TASK-1", { description: "Files: one.mjs\nAcceptance: passes" }) }, { EPIC: ["TASK-1"] });
  const fx = host();
  const opts = { cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => fx };

  await assert.rejects(
    runLaunch({ action: "start", testCommand: "npm test", attachUi: false }, opts),
    /exactly one of epic or tasks/,
    "neither selector is a caller error",
  );
  await assert.rejects(
    runLaunch({ action: "start", epic: "EPIC", tasks: ["TASK-1"], testCommand: "npm test", attachUi: false }, opts),
    /exactly one of epic or tasks/,
  );
  assert.equal(fx.launches.length, 0, "the selector contract fails before the host launch");
  assert.deepEqual(fixture.calls, [], "and before any br read");
});

T("agile_run schema exposes an optional tasks array beside an optional epic", () => {
  const source = fs.readFileSync(new URL("../extensions/pi-agile/index.ts", import.meta.url), "utf8");
  assert.match(source, /tasks:\s*Type\.Optional\(Type\.Array\(Type\.String\(\),\s*\{\s*description:\s*"br task ids to run directly as leaves/);
  assert.match(source, /epic:\s*Type\.Optional\(Type\.String\(\{\s*description:\s*"br epic id/);
});

T("agile_run plan stays an epic-only dry-run and refuses a tasks selection", async () => {
  const fixture = br({ "TASK-1": leaf("TASK-1") });
  await assert.rejects(
    runLaunch({ action: "plan", tasks: ["TASK-1"], testCommand: "npm test" }, { cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => host() }),
    /plan is not supported for tasks/,
    "no snapshot pretends the legacy epic engine will run a tasks-mode launch",
  );
  assert.deepEqual(fixture.calls, [], "the refusal happens before any br read");
});

T("epic launches keep their epic branch and landing phases", async () => {
  const fixture = br({
    EPIC: leaf("EPIC"),
    "TASK-1": leaf("TASK-1", { description: "Files: one.mjs\nAcceptance: passes" }),
    "TASK-2": leaf("TASK-2", { description: "Files: two.mjs\nAcceptance: passes" }),
  }, { EPIC: ["TASK-1", "TASK-2"] });
  const fx = host();
  const result = await runLaunch({ action: "start", epic: "EPIC", testCommand: "npm test", attachUi: false }, {
    cwd: process.cwd(), run: fixture.run, pruneScript: NOOP_PRUNE, getHost: () => fx,
  });
  assert.deepEqual(result.leafIds, ["TASK-1", "TASK-2"]);
  const { define } = fx.launches[0];
  assert.equal(define.name, "agile-campaign-EPIC");
  const phaseIds = define.phases.map((phase) => phase.id);
  assert.ok(phaseIds.includes("epic-prepare") && phaseIds.includes("epic-land"), "the epic path is untouched");
  assert.ok(flowLeaves(define).every((phase) => phase.def.args.epicBranch.default === "tf-epic/EPIC"));
});
