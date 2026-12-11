import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateInvocationArgs, validateTaskflow } from "taskflow-core/schema";
import { verifyTaskflow } from "taskflow-core/verify";

import { buildAgileFocusWorktreeDef, buildWorktreeFocusDef } from "../docs/plans/taskflow-pilot/agile-focus-worktree.ts";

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
  taskText: "Implement group 1 only from the accepted change",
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
  "openspecSlug", "taskText", "flowSource", "planSeed", "mergeModel", "push",
];
const EXPECTED_WITH = {
  taskText: "{args.taskText}",
  issueCwd: "{args.worktreeCwd}",
  blockerDir: "{args.blockerDir}",
  gateCommand: "{args.gateCommand}",
  planSeed: "{args.planSeed}",
  openspecSlug: "{args.openspecSlug}",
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
  // Deterministic decisions source (smoke campaigns mxht3b70/mxhynj68 died on the model writing
  // its own shape to the decisions file): focus-merge takes the merge agent's runtime-persisted
  // verdict from env instead of trusting the model-written file.
  assert.ok(
    phase("focus-merge").run.some((part) => part === "TF_MVP_DECISIONS_JSON={steps.merge-agent.json}"),
    "focus-merge binds the merge-agent verdict from env",
  );
  // Focus success retention (11.2): the nine-phase def keeps releasing on success - its merge
  // phases commit the leaf work to master before cleanup - so its cleanup binds neither
  // retention variable.
  assert.ok(!phase("cleanup").run.some((part) => part.startsWith("TF_MVP_KEEP_WORKTREE=")), "nine-phase cleanup binds no retention variable");
  assert.ok(!phase("cleanup").run.some((part) => part.startsWith("TF_MVP_KEEP_REASON=")), "nine-phase cleanup binds no retention reason");
  assert.equal(phase("merge-agent").model, sampleInput.mergeModel, "merge agent uses mergeModel");
  assert.deepEqual(phase("merge-agent").tools, ["bash", "read", "write", "edit", "intercom", "contact_supervisor", "ctx_read", "ctx_grep", "ctx_find", "ctx_ls", "ctx_shell", "ffgrep", "fffind"]);
  // The decisions schema must be pinned in the prompt: focus-merge rejects any decision
  // without non-empty `file` and `evidence` (smoke campaign mxht3b70 died on an agent-invented
  // decision shape without `file`).
  assert.ok(phase("merge-agent").task.includes("non-empty string"), "merge-agent prompt must pin the decision schema");
  assert.ok(phase("merge-agent").task.includes("`file`"), "merge-agent prompt must name the decision file key");
  assert.ok(phase("merge-agent").task.includes("`evidence`"), "merge-agent prompt must name the decision evidence key");
  // Smoke campaign mxhwtx1x died a third time on the merge-agent file shape: the model wrote a
  // rich object without top-level verdict. The phase now carries an expect schema plus retry so a
  // malformed RETURN is caught at the phase boundary, and the prompt demands a verbatim copy.
  assert.equal(phase("merge-agent").onBlock, "retry", "merge-agent retries on a contract violation");
  assert.equal(phase("merge-agent").retry?.max, 3, "merge-agent retry cap is 3");
  assert.deepEqual(phase("merge-agent").expect?.required, ["verdict", "decisions"], "merge-agent expect pins verdict+decisions");
  assert.ok(phase("merge-agent").task.includes("verbatim"), "merge-agent prompt must demand a verbatim file copy");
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

test("source agile-focus.json parses and verifies for the nested composition", () => {
  // Installed-copy byte equality is owned by release.ps1 layer 4; it is deliberately NOT asserted here.
  const parsed = JSON.parse(readFileSync(baseFlowPath, "utf8"));
  assert.equal(parsed.name, "agile-focus");
  assert.deepEqual(parsed.phases.map((entry) => entry.id), BASE_IDS);
  const result = verifyTaskflow(parsed, { resolveFlow: (name) => name === "agile-focus" ? parsed : undefined });
  assert.deepEqual({ ok: result.ok, issues: result.issues }, { ok: true, issues: [] });
});

const focusInput = {
  issue: sampleInput.issue,
  repoCwd: sampleInput.repoCwd,
  worktreeCwd: sampleInput.worktreeCwd,
  blockerDir: sampleInput.blockerDir,
  gateCommand: sampleInput.gateCommand,
  planSeed: sampleInput.planSeed,
  openspecSlug: sampleInput.openspecSlug,
  taskText: sampleInput.taskText,
  flowSource: sampleInput.flowSource,
};
const focusDef = buildWorktreeFocusDef(focusInput);
const focusPhase = (id) => focusDef.phases.find((candidate) => candidate.id === id);
const FOCUS_IDS = ["worktree-prepare", "focus", "cleanup"];
const BANNED_FOCUS_TOKENS = [
  "merge-agent", "focus-merge", "post-merge-gate", "br-owner", "br-export", "report",
  "TF_MVP_MERGE_LOCK", "mergeModel", "merge", "push", "br close", "--no-ff", "commit",
];

test("focus-only def has exactly three chained phases and no merge or product commands", () => {
  assert.equal(focusDef.name, "agile-focus-worktree-focus-only");
  assert.equal(focusDef.version, 1);
  assert.equal(focusDef.concurrency, 1);
  assert.equal(focusDef.strictInterpolation, true);
  assert.deepEqual(focusDef.phases.map((entry) => entry.id), FOCUS_IDS);
  for (const [index, id] of FOCUS_IDS.entries()) {
    const expected = index === 0 ? [] : [FOCUS_IDS[index - 1]];
    assert.deepEqual(focusPhase(id).dependsOn, expected, `${id}: chained dependency`);
  }
  assert.deepEqual(Object.keys(focusDef.args).sort(), Object.keys(focusInput).sort());
  assert.deepEqual(FOCUS_IDS.filter((id) => BASE_IDS.includes(id)), [], "no base phase id was copied");
  const serialized = JSON.stringify(focusDef).toLowerCase();
  for (const token of BANNED_FOCUS_TOKENS) {
    assert.ok(!serialized.includes(token.toLowerCase()), `focus-only def must not contain ${token}`);
  }
});

test("focus-only prepare, nested focus and cleanup reuse the group 1/group 2 contracts", () => {
  const prepare = focusPhase("worktree-prepare");
  assert.equal(prepare.type, "script");
  assert.equal(prepare.cwd, slash(focusInput.repoCwd));
  assert.deepEqual(prepare.run, [
    "node", phaseRunner, "workspace-prepare",
    "TF_MVP_TASK_ID={args.issue}",
    "TF_MVP_REPO={args.repoCwd}",
    "TF_MVP_WORKTREE_CWD={args.worktreeCwd}",
    `TF_MVP_BRANCH=tf-focus/${focusInput.issue}`,
    "TF_MVP_BLOCKER_DIR={args.blockerDir}",
  ]);
  const focus = focusPhase("focus");
  assert.equal(focus.type, "flow");
  assert.equal(focus.use, "agile-focus");
  assert.deepEqual(focus.with, EXPECTED_WITH);
  assert.equal(focus.cwd, slash(focusInput.worktreeCwd));
  assert.equal(focus.output, "json");
  assert.ok(!("def" in focus), "composition is by reference, not an inline def");
  assert.ok(!("task" in focus), "no copied base task text");
  const materialized = Object.fromEntries(Object.entries(focus.with).map(([key, value]) => {
    const match = /^\{args\.([a-zA-Z0-9_-]+)\}$/.exec(value);
    assert.ok(match, `${key}: nested value is a single arg binding`);
    return [key, focusInput[match[1]]];
  }));
  assert.deepEqual(validateInvocationArgs(baseFlow, materialized), []);
  const cleanup = focusPhase("cleanup");
  assert.equal(cleanup.type, "script");
  assert.equal(cleanup.cwd, slash(focusInput.repoCwd));
  // Focus success retention (11.1): the success cleanup keeps the worktree until the parent
  // integrates the uncommitted diff, and the pointer reason names that pending state.
  assert.deepEqual(cleanup.run, [
    "node", phaseRunner, "cleanup",
    "TF_MVP_TASK_ID={args.issue}",
    "TF_MVP_REPO={args.repoCwd}",
    "TF_MVP_WORKTREE_CWD={args.worktreeCwd}",
    `TF_MVP_BRANCH=tf-focus/${focusInput.issue}`,
    "TF_MVP_KEEP_WORKTREE=1",
    "TF_MVP_KEEP_REASON=focus-success-pending-integration",
  ]);
});

test("focus-only strict validation and verify are clean except for the saved-flow advisory", () => {
  const result = validateTaskflow(focusDef, { strict: true, args: focusInput });
  const residual = result.errors.filter((error) => !error.startsWith("[effects]") && !error.startsWith("Strict interpolation: [effects]"));
  assert.deepEqual(residual, [], "no missing refs or other strict errors");
  const clone = structuredClone(focusDef);
  clone.phases.find((entry) => entry.type === "flow").with.issue = "{args.unboundRef}";
  const broken = validateTaskflow(clone, { strict: true, args: focusInput });
  assert.ok(broken.errors.some((error) => error.includes("unboundRef")), "unbound nested ref fails strict validation");
  const verified = verifyTaskflow(focusDef, {
    resolveFlow: (name) => name === "agile-focus" ? baseFlow : undefined,
  });
  console.log(`TASKFLOW_VERIFY ${JSON.stringify({ ok: verified.ok, issues: verified.issues })}`);
  assert.deepEqual({ ok: verified.ok, issues: verified.issues }, { ok: true, issues: [] });
});

test("focus-only failure hook keeps the 60 s retention contract and binds no hardcoded run id", () => {
  assert.deepEqual(focusDef.hooks, def.hooks, "failure hook copied verbatim from the nine-phase def");
  for (const candidate of [focusDef.hooks.onFail[0], def.hooks.onFail[0]]) {
    assert.equal(candidate.type, "command");
    assert.equal(candidate.timeoutMs, 60000, "the retention hook keeps the 60 s cap");
    assert.deepEqual(candidate.run.slice(0, 3), ["node", phaseRunner, "cleanup"]);
    assert.ok(candidate.run.includes("TF_MVP_KEEP_WORKTREE=1"), "the direct failure path retains the worktree");
    assert.ok(!candidate.run.includes("TF_MVP_RUN_ID=unknown-run"), "no hardcoded run id in either failure hook");
    assert.ok(!candidate.run.some((part) => part.startsWith("TF_MVP_RUN_ID=")), "either failure hook binds no run id");
  }
  const source = readFileSync(new URL("../docs/plans/taskflow-pilot/agile-focus-worktree.ts", import.meta.url), "utf8");
  assert.ok(!source.includes("TEMPORARY until run-id binding"), "the temporary run-id note is gone");
  assert.ok(source.includes("TASKFLOW_DETACHED_CONTROL_RUN_ID"), "the phase-runner run-id derivation is documented in source");
  assert.ok(source.includes("legacy fallback"), "the documented non-detached fallback survives in source");
});

test("design.md pinned node -e export writes JSON equal to the direct focus-only builder call", () => {
  const exportScript = "import { readFileSync, writeFileSync } from 'node:fs'; import { buildWorktreeFocusDef } from './docs/plans/taskflow-pilot/agile-focus-worktree.ts'; const input = JSON.parse(readFileSync(process.argv[1], 'utf8')); writeFileSync(process.argv[2], JSON.stringify(buildWorktreeFocusDef(input), null, 2));";
  const design = readFileSync(new URL("../openspec/changes/archive/2026-12-11-agile-focus-worktree/design.md", import.meta.url), "utf8");
  assert.ok(design.includes(`node --input-type=module -e "${exportScript}"`), "exact pinned export script from design.md");
  const dir = mkdtempSync(path.join(tmpdir(), "agile-focus-export-"));
  try {
    const inputPath = path.join(dir, "focus-only-input.json");
    const outputPath = path.join(dir, "agile-focus-worktree-focus-only.json");
    writeFileSync(inputPath, JSON.stringify(focusInput, null, 2));
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", exportScript, inputPath, outputPath],
      { cwd: repo, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(outputPath, "utf8")), buildWorktreeFocusDef(focusInput));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
