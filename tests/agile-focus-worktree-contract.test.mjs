import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateInvocationArgs, validateTaskflow } from "taskflow-core/schema";
import { verifyTaskflow } from "taskflow-core/verify";

import { buildAgileFocusWorktreeDef } from "../docs/plans/taskflow-pilot/agile-focus-worktree.ts";

const repo = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const slash = (value) => value.replaceAll("\\", "/");
const baseFlowPath = new URL("../docs/plans/taskflow-pilot/agile-focus.json", import.meta.url);
const baseFlow = JSON.parse(readFileSync(baseFlowPath, "utf8"));
const phaseRunner = slash(fileURLToPath(new URL("../docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs", import.meta.url)));

const sampleInput = {
  issue: "pi-agile-worktree-impl-k2eg.1",
  repoCwd: repo,
  worktreeCwd: path.join(repo, ".tf-worktrees", "pi-agile-worktree-impl-k2eg.1"),
  blockerDir: path.join(repo, ".pi", "agile-focus-blockers", "pi-agile-worktree-impl-k2eg.1"),
  gateCommand: "npm run test:unit",
  planSeed: "group 1 only",
  openspecSlug: "agile-focus-worktree",
  freezeScript: path.join(repo, "docs", "plans", "taskflow-pilot", "openspec-freeze.mjs"),
  flowSource: path.join(repo, "docs", "plans", "taskflow-pilot", "agile-focus.json"),
  mergeModel: "zcode/glm-5.4",
  push: false,
};
const sampleArgs = { ...sampleInput };
const def = buildAgileFocusWorktreeDef(sampleInput);
const phase = (id) => def.phases.find((candidate) => candidate.id === id);

const EXPECTED_IDS = [
  "worktree-prepare", "focus", "merge-agent", "focus-merge",
  "post-merge-gate", "br-owner", "br-export", "report", "cleanup",
];
const BASE_IDS = ["plan-author", "plan-review", "work-author", "work-gates", "work-review", "final"];
const EXPECTED_ARGS = [
  "issue", "repoCwd", "worktreeCwd", "blockerDir", "gateCommand",
  "openspecSlug", "freezeScript", "flowSource", "planSeed", "mergeModel", "push",
];
const EXPECTED_WITH = {
  issue: "{args.issue}",
  issueCwd: "{args.worktreeCwd}",
  blockerDir: "{args.blockerDir}",
  gateCommand: "{args.gateCommand}",
  planSeed: "{args.planSeed}",
  openspecSlug: "{args.openspecSlug}",
  freezeScript: "{args.freezeScript}",
  flowSource: "{args.flowSource}",
};
const WORKTREE_CWD_IDS = ["focus", "merge-agent", "focus-merge"];
const REPO_CWD_IDS = ["worktree-prepare", "post-merge-gate", "br-owner", "br-export", "report", "cleanup"];

test("agile-focus-worktree has nine locked phases and composes one saved base flow", () => {
  assert.equal(def.name, "agile-focus-worktree");
  assert.deepEqual(def.phases.map((entry) => entry.id), EXPECTED_IDS);
  for (const [index, id] of EXPECTED_IDS.entries()) {
    const expected = index === 0 ? [] : [EXPECTED_IDS[index - 1]];
    assert.deepEqual(phase(id).dependsOn, expected, `${id}: chained dependency`);
  }
  const flows = def.phases.filter((entry) => entry.type === "flow");
  assert.equal(flows.length, 1, "exactly one nested composition phase");
  assert.equal(flows[0].id, "focus");
  assert.equal(flows[0].use, "agile-focus");
  assert.ok(!("def" in flows[0]), "composition is by reference, not inline def");
  assert.ok(!("defTrusted" in flows[0]), "no trusted inline def");
  assert.ok(!("task" in flows[0]), "no copied base task text");
  assert.deepEqual(EXPECTED_IDS.filter((id) => BASE_IDS.includes(id)), [], "no base phase id was copied");
  const serialized = JSON.stringify(def);
  for (const id of BASE_IDS) assert.ok(!serialized.includes(`"${id}"`), `serialized def must not contain base phase id ${id}`);
});

test("authoritative arg table from design.md is pinned, including push default false", () => {
  assert.deepEqual(Object.keys(def.args), EXPECTED_ARGS);
  assert.equal(def.args.push.default, false);
});

test("nested with binds every current base-flow arg with worktreeCwd as issueCwd", () => {
  assert.deepEqual(Object.keys(phase("focus").with).sort(), Object.keys(baseFlow.args).sort());
  assert.deepEqual(phase("focus").with, EXPECTED_WITH);
  const materialized = Object.fromEntries(Object.entries(phase("focus").with).map(([key, value]) => {
    const match = /^\{args\.([a-zA-Z0-9_-]+)\}$/.exec(value);
    assert.ok(match, `${key}: nested value is a single arg binding`);
    return [key, sampleInput[match[1]]];
  }));
  assert.deepEqual(validateInvocationArgs(baseFlow, materialized), []);
});

test("script phases use the existing phase-runner and carry the merge lock where required", () => {
  const scripts = def.phases.filter((entry) => entry.type === "script");
  assert.deepEqual(scripts.map((entry) => entry.id), [
    "worktree-prepare", "focus-merge", "post-merge-gate", "br-owner", "br-export", "report", "cleanup",
  ]);
  const planned = {
    "worktree-prepare": "workspace-prepare", "focus-merge": "focus-merge", "post-merge-gate": "post-merge-gate",
    "br-owner": "br-owner", "br-export": "br-export", "report": "report", "cleanup": "cleanup",
  };
  for (const entry of scripts) {
    assert.equal(entry.run[0], "node", `${entry.id}: direct node invocation`);
    assert.equal(entry.run[1], phaseRunner, `${entry.id}: existing phase-runner adapter`);
    assert.equal(entry.run[2], planned[entry.id], `${entry.id}: planned phase name`);
  }
  for (const id of ["focus-merge", "post-merge-gate"]) {
    assert.ok(phase(id).run.some((part) => part.startsWith("TF_MVP_MERGE_LOCK=")), `${id}: merge lock bound`);
  }
  assert.equal(phase("merge-agent").model, sampleInput.mergeModel, "merge agent uses mergeModel");
  assert.deepEqual(phase("merge-agent").tools, ["bash", "read", "write", "edit", "intercom", "contact_supervisor"]);
});

test("cwd split keeps pre-merge phases in the worktree and post-merge phases in the repo", () => {
  for (const id of WORKTREE_CWD_IDS) assert.equal(phase(id).cwd, slash(sampleInput.worktreeCwd), `${id}: worktree cwd`);
  for (const id of REPO_CWD_IDS) assert.equal(phase(id).cwd, slash(sampleInput.repoCwd), `${id}: repo cwd`);
  assert.deepEqual([...WORKTREE_CWD_IDS, ...REPO_CWD_IDS].sort(), [...EXPECTED_IDS].sort());
});

test("strict interpolation is live and the known saved-flow advisory is the only residue", () => {
  assert.equal(def.strictInterpolation, true);
  const result = validateTaskflow(def, { strict: true, args: sampleArgs });
  const residual = result.errors.filter((error) => !error.startsWith("[effects]") && !error.startsWith("Strict interpolation: [effects]"));
  assert.deepEqual(residual, [], "no missing refs or other strict errors");
  const clone = structuredClone(def);
  clone.phases.find((entry) => entry.type === "flow").with.issue = "{args.unboundRef}";
  const broken = validateTaskflow(clone, { strict: true, args: sampleArgs });
  assert.ok(broken.errors.some((error) => error.includes("unboundRef")), "unbound nested ref fails strict validation");
});

test("taskflow verify resolves the nested flow without issues", () => {
  const result = verifyTaskflow(def, {
    resolveFlow: (name) => name === "agile-focus" ? baseFlow : undefined,
  });
  console.log(`TASKFLOW_VERIFY ${JSON.stringify({ ok: result.ok, issues: result.issues })}`);
  assert.deepEqual({ ok: result.ok, issues: result.issues }, { ok: true, issues: [] });
});

test("source agile-focus.json is unchanged in the working tree by reference to HEAD", () => {
  // Installed-copy byte equality is owned by release.ps1 layer 4; it is deliberately NOT asserted here.
  const atHead = execFileSync("git", ["-C", repo, "show", "HEAD:docs/plans/taskflow-pilot/agile-focus.json"], { encoding: "utf8" });
  const onDisk = readFileSync(baseFlowPath, "utf8");
  assert.equal(onDisk, atHead, "source flow bytes equal HEAD");
  assert.deepEqual(JSON.parse(onDisk), JSON.parse(atHead), "source flow definition equals HEAD");
});
