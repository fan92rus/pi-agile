// Contract tests for the two pi-agile tools (agile_run launch station, agile_status).
// Runs the TypeScript modules directly (node >= 22 type stripping):
//   node --experimental-strip-types --test tests/pi-agile-tools.test.mjs
// br is never touched: the launch planner receives a mock runner.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { planLaunch, ENGINE_WORKFLOW, LAUNCH_TIMEOUT_MS } from "../extensions/pi-agile/launch.ts";
import { formatRunStateDiagnostic } from "../extensions/pi-agile/run-state-diagnostic.ts";
import { statusReport } from "../extensions/pi-agile/status.ts";

const T = (name, fn) => test(name, { timeout: 15000 }, fn);

// --- mock br: answers only the read-only commands the planner is allowed to issue ---
function issue(id, status, description, blocks = []) {
  return {
    id,
    title: "title " + id,
    description,
    status,
    dependencies: [
      { id: "E", dependency_type: "parent-child" },
      ...blocks.map((b) => ({ id: b, dependency_type: "blocks" })),
    ],
  };
}

function fixtureData() {
  return {
    epic: { id: "E", title: "Epic title", status: "open", description: "", dependencies: [] },
    children: { E: ["L1", "L2", "L3", "L4", "P"], P: ["C"] },
    issues: {
      L1: issue("L1", "open", "Add parser (old notes in tests/old.mjs). review: lite\nФайлы: extensions/pi-agile/br.ts\nAcceptance: (1) node --test passes (2) exit 0"),
      L2: issue("L2", "open", "Wire launch in docs/old.md\nФайлы: extensions/pi-agile/launch.ts", ["L1"]),
      L3: issue("L3", "closed", "Old leaf, already merged"),
      L4: issue("L4", "open", "Docs only\nФайлы: README.md", ["L3"]),
      P: issue("P", "open", "Parent with a child: not a leaf"),
    },
  };
}

function mockBr(data, calls = []) {
  return async (args) => {
    calls.push(args);
    if (args[0] === "list" && args[1] === "--all") {
      const rows = [];
      for (const [parent, kids] of Object.entries(data.children)) {
        for (const id of kids) rows.push({ id, parent, title: "t", status: "open" });
      }
      return JSON.stringify(rows);
    }
    if (args[0] === "show") {
      const ids = args.slice(1, args.indexOf("--json"));
      const rows = ids.map((id) => {
        if (id === "E") return data.epic;
        if (data.issues[id]) return data.issues[id];
        throw new Error(`br show ${id} failed: no issue found matching "${id}"`);
      });
      return JSON.stringify(rows);
    }
    throw new Error("mock br: unexpected command " + args.join(" "));
  };
}

const BASE = { epic: "E", testCommand: "npm test" };

// --- agile_run -------------------------------------------------------------

T("agile_run: br-epic launch plan from a mocked br (open leaves, engine shape, defaults)", async () => {
  const calls = [];
  const plan = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(fixtureData(), calls) });

  assert.ok(plan.workflow.endsWith(path.join("workflows", "agile-loop.js")), plan.workflow);
  assert.equal(plan.workflow, ENGINE_WORKFLOW);
  assert.ok(fs.existsSync(plan.workflow), "engine workflow exists on disk");
  assert.equal(plan.cwd, "/repo");
  assert.equal(plan.timeoutMs, 14400000);
  assert.equal(LAUNCH_TIMEOUT_MS, 14400000);

  const a = plan.args;
  assert.equal(a.taskSource, "br-epic");
  assert.equal(a.brEpic, "E");
  assert.equal(a.doneWhen, "br-epic-closed");
  assert.equal(a.mergeApproval, "auto");
  assert.equal(a.testCommand, "npm test");
  assert.equal(a.sprintTasks, 3);
  assert.equal(a.maxSprints, 3);
  assert.equal(a.maxParallel, 3);
  assert.equal(a.bundleScript, "C:/bundle.sh");
  assert.equal(a.workModels, undefined);

  // open leaves only, closed deps dropped (satisfied), normalizeLeaf fields in engine order
  assert.deepEqual(a.brTasks, [
    {
      id: "L1", title: "title L1",
      rationale: "Add parser (old notes in tests/old.mjs). review: lite\nФайлы: extensions/pi-agile/br.ts\nAcceptance: (1) node --test passes (2) exit 0",
      acceptance: "(1) node --test passes (2) exit 0",
      files_hint: "extensions/pi-agile/br.ts",
      measure: "",
      deps: [], open: true, review: "lite",
    },
    {
      id: "L2", title: "title L2",
      rationale: "Wire launch in docs/old.md\nФайлы: extensions/pi-agile/launch.ts",
      acceptance: "",
      files_hint: "extensions/pi-agile/launch.ts",
      measure: "",
      deps: ["L1"], open: true, review: "full",
    },
    {
      id: "L4", title: "title L4",
      rationale: "Docs only\nФайлы: README.md",
      acceptance: "", files_hint: "README.md",
      measure: "",
      deps: [], open: true, review: "full",
    },
  ]);

  // read-only: only show / list --all were issued
  for (const c of calls) assert.ok(c[0] === "show" || (c[0] === "list" && c[1] === "--all"), c.join(" "));

  // no bundleScript warning when one is given; the copyable subagent call is present.
  // The fixture's P holds a child, so exactly one nonLeaves warning is expected (2026-12-03).
  assert.equal(plan.warnings.length, 1);
  assert.match(plan.warnings[0], /NOT campaign leaves/);
  // the copyable call matches the subagent API: workflow (not workflowScriptPath), timeoutMs inside options
  assert.ok(plan.call.startsWith("subagent({ workflow: "), plan.call);
  assert.ok(!plan.call.includes("workflowScriptPath"), plan.call);
  assert.ok(plan.call.includes(JSON.stringify(ENGINE_WORKFLOW)));
  assert.ok(plan.call.includes(`options: { timeoutMs: ${LAUNCH_TIMEOUT_MS} }`), plan.call);
  assert.ok(!plan.call.includes(", timeoutMs:"), plan.call);
});

T("agile_run: launchTimeoutMs input overrides the 4h default and propagates into the generated call", async () => {
  const plan = await planLaunch({ ...BASE, launchTimeoutMs: 900000, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(fixtureData()) });
  assert.equal(plan.timeoutMs, 900000);
  assert.ok(plan.call.includes("options: { timeoutMs: 900000 }"), plan.call);
});

T("agile_run: PI_AGILE_LAUNCH_TIMEOUT_MS overrides the default; an explicit input wins over the env", async () => {
  const previous = process.env.PI_AGILE_LAUNCH_TIMEOUT_MS;
  try {
    process.env.PI_AGILE_LAUNCH_TIMEOUT_MS = "600000";
    const fromEnv = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(fixtureData()) });
    assert.equal(fromEnv.timeoutMs, 600000);
    assert.ok(fromEnv.call.includes("options: { timeoutMs: 600000 }"), fromEnv.call);
    const fromInput = await planLaunch({ ...BASE, launchTimeoutMs: 900000, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(fixtureData()) });
    assert.equal(fromInput.timeoutMs, 900000);
  } finally {
    if (previous === undefined) delete process.env.PI_AGILE_LAUNCH_TIMEOUT_MS;
    else process.env.PI_AGILE_LAUNCH_TIMEOUT_MS = previous;
  }
});

T("agile_run: launchTimeoutMs must be a positive integer", async () => {
  for (const bad of [0, -1, 1.5]) {
    await assert.rejects(planLaunch({ ...BASE, launchTimeoutMs: bad }, { cwd: "/repo", run: mockBr(fixtureData()) }), /launchTimeoutMs must be a positive integer/);
  }
});

T("agile_run: bundleScript absent -> warning in the output, args carry no bundleScript", async () => {
  const plan = await planLaunch(BASE, { cwd: "/repo", run: mockBr(fixtureData()) });
  assert.equal(plan.args.bundleScript, undefined);
  assert.equal(plan.warnings.length, 2);
  assert.match(plan.warnings[0], /NOT campaign leaves/);
  assert.match(plan.warnings[1], /bundleScript/);
});

T("agile_run: files_hint is the literal CSV from the shared parser - no 200-char cut, no mid-path truncation (pi-agile-7c6.1 item 5)", async () => {
  const data = fixtureData();
  data.issues.L4.description = "Docs only\nФайлы: a/b.js, c/d.mjs";
  data.issues.L2.description = "Wire launch\nФайлы: " + "x/".repeat(120) + "y.js";
  const plan = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) });
  const byId = Object.fromEntries(plan.args.brTasks.map((t) => [t.id, t]));
  assert.equal(byId.L4.files_hint, "a/b.js,c/d.mjs");
  const long = "x/".repeat(120) + "y.js";
  assert.equal(byId.L2.files_hint, long, "the hint survives whole: the 200-char cut is gone");
  assert.ok(byId.L2.files_hint.length > 200);
  assert.ok(byId.L2.files_hint.endsWith("y.js"), "no mid-path truncation");
});

T("agile_run: a wildcard or a prose Files token fails the launch naming the leaf (pi-agile-7c6.1 item 2)", async () => {
  // gates compare hints literally: 'tests/*.test.mjs' used to pass launch validation and then
  // match nothing at the gate; now the parser rejects it at the boundary.
  const wild = fixtureData();
  wild.issues.L4.description = "Docs only\nФайлы: tests/*.test.mjs\nAcceptance: gate green";
  await assert.rejects(
    planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(wild) }),
    /leaf L4 has unparseable Files: tokens tests\/\*\.test\.mjs/,
  );
  const prose = fixtureData();
  prose.issues.L2.description = "Wire launch\nФайлы: extensions/pi-agile/launch.ts. trailing prose here\nAcceptance: gate green";
  await assert.rejects(
    planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(prose) }),
    /leaf L2 has unparseable Files: tokens/,
  );
});

T("agile_run: a near-miss acceptance alias fails the launch naming the leaf (pi-agile-7c6.1 item 3)", async () => {
  const data = fixtureData();
  data.issues.L4.description = "Docs only\nФайлы: README.md\nКритерии: gate green";
  await assert.rejects(
    planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) }),
    /leaf L4: near-miss acceptance marker "критерии:"/i,
  );
});

T("agile_run: two different Files field lines fail the launch - no silent last-wins (pi-agile-7c6.1 item 4)", async () => {
  const data = fixtureData();
  data.issues.L4.description = "Docs only\nФайлы: README.md\nFiles: other.md\nAcceptance: gate green";
  await assert.rejects(
    planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) }),
    /leaf L4: duplicate Files:\/Файлы: fields with different values/,
  );
});

T("agile_run: leaf without a Файлы: line -> empty files_hint and a warning; prose paths never used", async () => {
  const data = fixtureData();
  data.issues.L2.description = "Wire launch in extensions/pi-agile/launch.ts";
  const plan = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) });
  const l2 = plan.args.brTasks.find((t) => t.id === "L2");
  assert.equal(l2.files_hint, "");
  assert.equal(plan.warnings.length, 2);
  const hintWarning = plan.warnings.find((w) => /L2/.test(w) && /Файлы:/.test(w));
  assert.ok(hintWarning, "the L2 files-hint warning is present");
  assert.ok(plan.warnings.some((w) => /NOT campaign leaves/.test(w)), "the nonLeaves warning is present");
});

T("agile_run: Метод измерения: line -> measure (whole line, uncapped); absent -> measure stays '' (leaf unchanged)", async () => {
  const data = fixtureData();
  // L4: the line rides after Acceptance: (inside the acceptance text) and holds dots/thresholds -
  // no sentence-end cut. L2: no such line -> measure stays '' and nothing else moves.
  data.issues.L4.description = "Docs only\nФайлы: README.md\nAcceptance: баннер визуально совпадает с макетом\nМетод измерения:  попиксельное сравнение с design/banner.png, порог 0.02";
  data.issues.L2.description = "Wire launch\nФайлы: extensions/pi-agile/launch.ts\nAcceptance: gate green";
  const longMeasure = "М".repeat(250);
  data.issues.L1.description = "Add parser\nФайлы: extensions/pi-agile/br.ts\nAcceptance: совпадение с макетом\nМетод измерения: " + longMeasure;
  const plan = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) });
  const byId = Object.fromEntries(plan.args.brTasks.map((t) => [t.id, t]));
  assert.equal(byId.L4.measure, "попиксельное сравнение с design/banner.png, порог 0.02");
  // The shared parser stops the acceptance value at the next field marker: the Метод измерения:
  // line no longer rides inside the acceptance text (identical across campaign/launch/engine).
  assert.equal(byId.L4.acceptance, "баннер визуально совпадает с макетом");
  assert.equal(byId.L2.measure, "");
  assert.equal(byId.L2.acceptance, "gate green");
  assert.equal(byId.L1.measure, longMeasure, "measure passes through uncapped (pi-agile-ocd)");
  assert.deepEqual(plan.warnings.filter((w) => /measure/.test(w)), []);
});

T("agile_run: rationale/acceptance pass through uncapped (pi-agile-ocd: no silent cut)", async () => {
  const data = fixtureData();
  // 'review: lite' rides on its own line: a trailing-prose Files value is an unparseable token
  // now (the shared parser does not sentence-cut), and the review tier is read from anywhere.
  const longDesc = "review: lite\nФайлы: extensions/pi-agile/launch.ts\nAcceptance: " + "a".repeat(350) + " and every clause survives";
  data.issues.L1 = issue("L1", "open", longDesc);
  data.issues.L4 = issue("L4", "open", "c".repeat(310) + " tail", ["L3"]); // rationale only, no acceptance marker
  const plan = await planLaunch({ ...BASE, bundleScript: "C:/bundle.sh" }, { cwd: "/repo", run: mockBr(data) });

  assert.deepEqual(plan.warnings.filter((w) => /truncated/.test(w)), []);
  const byId = (id) => plan.args.brTasks.find((t) => t.id === id);
  assert.equal(byId("L1").rationale, longDesc);
  assert.ok(byId("L1").acceptance.endsWith("every clause survives"), "multi-part acceptance is complete");
  assert.equal(byId("L4").rationale, "c".repeat(310) + " tail");
});

T("agile_run: overlapping workModels/reviewModels are allowed, including one model", async () => {
  const plan = await planLaunch({ ...BASE, workModels: ["m-a", "m-b"], reviewModels: ["m-b"] }, { cwd: "/repo", run: mockBr(fixtureData()) });
  assert.deepEqual(plan.args.workModels, ["m-a", "m-b"]);
  assert.deepEqual(plan.args.reviewModels, ["m-b"]);
  const same = await planLaunch({ ...BASE, workModels: ["m-luna"], reviewModels: ["m-luna"] }, { cwd: "/repo", run: mockBr(fixtureData()) });
  assert.deepEqual(same.args.workModels, ["m-luna"]);
  assert.deepEqual(same.args.reviewModels, ["m-luna"]);
});

T("agile_run: distinct workModels/reviewModels pass through to args", async () => {
  const plan = await planLaunch({ ...BASE, workModels: ["m-a"], reviewModels: ["m-b"], sprintTasks: 2, maxSprints: 1, maxParallel: 2, mergeApproval: "confirm" }, { cwd: "/repo", run: mockBr(fixtureData()) });
  assert.deepEqual(plan.args.workModels, ["m-a"]);
  assert.deepEqual(plan.args.reviewModels, ["m-b"]);
  assert.equal(plan.args.sprintTasks, 2);
  assert.equal(plan.args.maxSprints, 1);
  assert.equal(plan.args.maxParallel, 2);
  assert.equal(plan.args.mergeApproval, "confirm");
});

T("agile_run: invalid mergeApproval -> error string", async () => {
  await assert.rejects(planLaunch({ ...BASE, mergeApproval: "yes" }, { cwd: "/repo", run: mockBr(fixtureData()) }), /mergeApproval/);
});

T("agile_run: epic with no open leaves -> error (nothing to launch)", async () => {
  const data = fixtureData();
  data.children.E = ["L3"];
  await assert.rejects(planLaunch(BASE, { cwd: "/repo", run: mockBr(data) }), /no open leaves/);
});

T("agile_run: closed leaf whose dep is still open -> error (br inconsistency)", async () => {
  const data = fixtureData();
  data.children.E = ["L1", "L3"];
  data.issues.L3 = issue("L3", "closed", "Closed on top of open work", ["L1"]);
  await assert.rejects(planLaunch(BASE, { cwd: "/repo", run: mockBr(data) }), /closed leaf L3 depends on open leaf L1/);
});

T("agile_run: missing epic -> error naming the epic", async () => {
  await assert.rejects(planLaunch({ ...BASE, epic: "NOPE" }, { cwd: "/repo", run: mockBr(fixtureData()) }), /epic NOPE not found/);
});

T("agile_run: missing epic/testCommand -> error", async () => {
  await assert.rejects(planLaunch({ testCommand: "x" }, { cwd: "/repo", run: mockBr(fixtureData()) }), /epic is required/);
  await assert.rejects(planLaunch({ epic: "E" }, { cwd: "/repo", run: mockBr(fixtureData()) }), /testCommand is required/);
});

// --- agile_status ----------------------------------------------------------

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pi-agile-status-test-"));
}

T("agile_status: empty temp -> 'no runs found' (no crash)", () => {
  const tmp = tmpRoot();
  try {
    const text = statusReport({}, { tmpDir: tmp });
    assert.match(text, /no runs found/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

T("agile_status: unknown runId -> 'not found' (no crash)", () => {
  const tmp = tmpRoot();
  try {
    fs.mkdirSync(path.join(tmp, "pi-subagents-x", "async-subagent-runs"), { recursive: true });
    const text = statusReport({ runId: "nope" }, { tmpDir: tmp });
    assert.match(text, /run nope not found/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

T("agile_status warns on equally fresh runs and selects by stable identity", () => {
  const tmp = tmpRoot();
  try {
    for (const [root, runId] of [['pi-subagents-z', 'z-run'], ['pi-subagents-a', 'a-run']]) {
      const dir = path.join(tmp, root, 'async-subagent-runs', runId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ cwd: '/repo', state: runId }));
      const fixed = new Date(1_700_000_000_000);
      fs.utimesSync(dir, fixed, fixed);
    }
    const report = JSON.parse(statusReport({ cwd: '/repo' }, { tmpDir: tmp }));
    assert.equal(report.runId, 'a-run');
    assert.match(report.warning, /ambiguous freshest run/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

T("agile_status: freshest run dir -> workflow result, checkpoint and last child_settled (read-only)", () => {
  const tmp = tmpRoot();
  try {
    const runs = path.join(tmp, "pi-subagents-x", "async-subagent-runs");
    const missionDir = path.join(tmp, "mission");
    fs.mkdirSync(missionDir, { recursive: true });
    fs.writeFileSync(path.join(missionDir, "state.json"), JSON.stringify({
      "agile-cp": { phase: "completed", sprintDone: 2, used: 7, repairUsed: 0, result: { planned: 3, merged: 3 }, coolingDown: {} },
    }));

    const old = path.join(runs, "old-run");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "status.json"), JSON.stringify({ state: "complete" }));

    const dir = path.join(runs, "new-run");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "mission.json"), JSON.stringify({ missionDir }));
    fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({
      state: "complete",
      cwd: "/repo",
      workflow: { value: { status: "completed", done: true, stopReason: "epic-closed", counts: { planned: 3, merged: 3 }, sprints: 2, used: 7 } },
    }));
    fs.writeFileSync(path.join(dir, "workflow-receipt.json"), JSON.stringify({ state: "complete", workflowChildren: { children: [{}, {}] } }));
    fs.writeFileSync(path.join(dir, "events.jsonl"), [
      { type: "subagent.workflow.child_settled", childKey: "s1-t1-work", outcome: "completed", ts: 1 },
      { type: "subagent.workflow.trace", trace: [] },
      { type: "subagent.workflow.child_settled", childKey: "s2-t2-merge", outcome: "completed", ts: 2 },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n");
    // make "new-run" strictly fresher than "old-run"
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(dir, future, future);

    const filesBefore = fs.readdirSync(dir).length;
    const text = statusReport({}, { tmpDir: tmp });
    const rep = JSON.parse(text);
    assert.equal(rep.runId, "new-run");
    assert.equal(rep.workflow.stopReason, "epic-closed");
    assert.equal(rep.workflow.done, true);
    assert.deepEqual(rep.workflow.counts, { planned: 3, merged: 3 });
    assert.equal(rep.receipt.children, 2);
    assert.equal(rep.checkpoint.phase, "completed");
    assert.equal(rep.checkpoint.sprintDone, 2);
    assert.deepEqual(rep.recentChildren.map((c) => c.childKey), ["s1-t1-work", "s2-t2-merge"]);

    // cwd filter: no run matches another repo
    assert.match(statusReport({ cwd: "/elsewhere" }, { tmpDir: tmp }), /no runs found/);
    // read-only: the run dir gained no files
    assert.equal(fs.readdirSync(dir).length, filesBefore);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- corrupted run-state diagnosis ----------------------------------------

T("agile_status names a NUL-filled run state instead of reporting run not found", () => {
  const cwd = tmpRoot();
  try {
    const dir = path.join(cwd, ".pi", "taskflows", "runs", "agile-campaign-x");
    fs.mkdirSync(dir, { recursive: true });
    const state = path.join(dir, "run-1.json");
    fs.writeFileSync(state, Buffer.alloc(178308, 0));
    const before = fs.readFileSync(state);
    const entries = fs.readdirSync(dir).length;
    const message = formatRunStateDiagnostic(cwd, "run-1");
    assert.match(message, /Cannot read campaign state for run run-1: nul-bytes at /);
    assert.match(message, /agile-campaign-x[\\/]run-1\.json/);
    assert.doesNotMatch(message, /not found/);
    assert.deepEqual(fs.readFileSync(state), before);
    assert.equal(fs.readdirSync(dir).length, entries);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

T("agile_status leaves genuinely absent and valid runs alone", () => {
  const cwd = tmpRoot();
  try {
    assert.equal(formatRunStateDiagnostic(cwd, "missing-run"), null);
    const dir = path.join(cwd, ".pi", "taskflows", "runs", "agile-campaign-x");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "valid-run.json"), JSON.stringify({ runId: "valid-run", status: "running" }));
    assert.equal(formatRunStateDiagnostic(cwd, "valid-run"), null);
    fs.writeFileSync(path.join(dir, "truncated-run.json"), '{"runId":"truncated-run"');
    assert.match(formatRunStateDiagnostic(cwd, "truncated-run"), /invalid-json at /);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
