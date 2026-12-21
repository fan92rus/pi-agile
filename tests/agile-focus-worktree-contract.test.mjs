import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  scriptCwd: repo,
  mergeModel: "zcode/glm-5.4",
  push: false,
};
// resolveArgs on the host fills schema defaults (host.ts launch), so a validated invocation
// always carries every declared arg; epicBranch is referenced by the merge-agent target rule.
const sampleArgs = { ...sampleInput, epicBranch: "" };
const def = buildAgileFocusWorktreeDef(sampleInput);
const phase = (id) => def.phases.find((candidate) => candidate.id === id);

// W1 (owner decision 2026-12-13): the verdict prompt must state focus-merge's real parser
// contract, not stricter pins (order/extra-key bans) that can trap the agent in a redispatch loop.
test("the merge-agent verdict wording matches the parser contract", () => {
  const task = phase("merge-agent").task;
  assert.match(task, /key order does not matter and extra keys are ignored/);
  assert.equal(task.includes("first key"), false, "no order pin remains");
  assert.equal(task.includes("no extra keys"), false, "no uniqueness pin remains");
});

const EXPECTED_IDS = [
  "worktree-prepare", "focus", "merge-agent", "focus-merge",
  "br-owner", "br-export", "report", "cleanup",
];
const BASE_IDS = ["plan-author", "plan-review", "work-author", "work-gates", "work-review", "persist-verdict", "final"];
const EXPECTED_ARGS = [
  "issue", "repoCwd", "worktreeCwd", "blockerDir", "gateCommand",
  "openspecSlug", "taskText", "flowSource", "scriptCwd", "planSeed", "mergeModel", "push", "allowNoWork",
  "epicBranch", "epicWorktree", "epicLock",
];
const EXPECTED_WITH = {
  taskText: "{args.taskText}",
  issueCwd: "{args.worktreeCwd}",
  blockerDir: "{args.blockerDir}",
  gateCommand: "{args.gateCommand}",
  planSeed: "{args.planSeed}",
  openspecSlug: "{args.openspecSlug}",
  flowSource: "{args.flowSource}",
  scriptCwd: "{args.scriptCwd}",
};
const WORKTREE_CWD_IDS = ["focus", "merge-agent", "focus-merge"];
const REPO_CWD_IDS = ["worktree-prepare", "br-owner", "br-export", "report", "cleanup"];

test("agile-focus-worktree has eight locked phases and composes one saved base flow", () => {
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
    "worktree-prepare", "focus-merge", "br-owner", "br-export", "report", "cleanup",
  ]);
  const planned = {
    "worktree-prepare": "workspace-prepare", "focus-merge": "focus-merge",
    "br-owner": "br-owner", "br-export": "br-export", "report": "report", "cleanup": "cleanup",
  };
  for (const entry of scripts) {
    assert.equal(entry.run[0], "node", `${entry.id}: direct node invocation`);
    assert.equal(entry.run[1], phaseRunner, `${entry.id}: existing phase-runner adapter`);
    assert.equal(entry.run[2], planned[entry.id], `${entry.id}: planned phase name`);
  }
  for (const id of ["focus-merge"]) {
    assert.ok(phase(id).run.some((part) => part.startsWith("TF_MVP_MERGE_LOCK=")), `${id}: merge lock bound`);
  }
  // Deterministic decisions source (smoke campaigns mxht3b70/mxhynj68 died on the model writing
  // its own shape to the decisions file): focus-merge takes the merge agent's runtime-persisted
  // verdict from env instead of trusting the model-written file.
  assert.ok(
    phase("focus-merge").run.some((part) => part === "TF_MVP_DECISIONS_JSON={steps.merge-agent.json}"),
    "focus-merge binds the merge-agent verdict from env",
  );
  // R1 (audit r6): the old verdict/gates bindings were INERT — work-review/work-gates live in the
  // nested flow, so {steps.*} never resolves here. Pin their absence; report.mjs uses its artifact
  // fallback instead.
  for (const dead of ["TF_MVP_REVIEW_GATE_JSON", "TF_MVP_GATES_OUTPUT"]) {
    assert.ok(!phase("report").run.some((part) => part.startsWith(dead)), `report carries no inert ${dead} binding`);
  }
  // Focus success retention (11.2): the eight-phase def keeps releasing on success - its merge
  // phases commit the leaf work to master before cleanup - so its cleanup binds neither
  // retention variable.
  assert.ok(!phase("cleanup").run.some((part) => part.startsWith("TF_MVP_KEEP_WORKTREE=")), "eight-phase cleanup binds no retention variable");
  assert.ok(!phase("cleanup").run.some((part) => part.startsWith("TF_MVP_KEEP_REASON=")), "eight-phase cleanup binds no retention reason");
  assert.equal(phase("merge-agent").model, sampleInput.mergeModel, "merge agent uses mergeModel");
  // Owner decision 2026-12-13 (audit r2 minor): the task states there is no escalation channel,
  // so the tool list must not offer contact_supervisor — trusting it hangs until the phase timeout.
  // Audit r10 F1 (fix-flow-contract-cleanup): the fork registers board_read/board_write/
  // board_report/board_spawn (renamed from ctx_*), not the ctx board names; intercom is
  // injected via pi-intercom, so the list is trimmed to the resolvable set. ffgrep/fffind ARE registered
  // via the pi-fff extension (owner 2026-12-19) and search inside the allowed paths only.
  assert.deepEqual(phase("merge-agent").tools, ["bash", "read", "write", "edit", "intercom", "board_read", "ffgrep", "fffind"]);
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
  // Owner decision 2026-12-13: the runtime consumes the returned JSON; the file write is evidence
  // export only, so the prompt no longer demands an enforced byte-equal copy.
  assert.match(phase("merge-agent").task, /evidence export only/, "merge-agent prompt marks the artifact as evidence export");
});

test("cwd split keeps pre-merge phases in the worktree and post-merge phases in the repo", () => {
  for (const id of WORKTREE_CWD_IDS) assert.equal(phase(id).cwd, "{args.worktreeCwd}", `${id}: worktree cwd`);
  for (const id of REPO_CWD_IDS) assert.equal(phase(id).cwd, "{args.repoCwd}", `${id}: repo cwd`);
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

// self-healing-leaf-workspaces Fix 3 (owner decision 2026-12-14): the nested base flow persists the
// work-review verdict JSON into the worktree immediately after the review phase. The binding must
// be the same-flow {steps.work-review.json} reference — a declared phase id, never an unknown one.
test("persist-verdict sits after work-review and binds the work-review verdict through phase-runner", () => {
  const ids = baseFlow.phases.map((entry) => entry.id);
  const idx = ids.indexOf("work-review");
  assert.ok(idx >= 0 && ids[idx + 1] === "persist-verdict", "persist-verdict sits immediately after work-review");
  const persist = baseFlow.phases[idx + 1];
  assert.equal(persist.type, "script");
  assert.deepEqual(persist.dependsOn, ["work-review"]);
  assert.equal(persist.run[0], "node", "persist-verdict: direct node invocation");
  assert.ok(persist.run[1].startsWith("{args.scriptCwd}/"), "persist-verdict: phase-runner resolves through scriptCwd, never the target worktree");
  assert.ok(persist.run[1].endsWith("mvp/scripts/phase-runner.mjs"), "persist-verdict: existing phase-runner adapter, portable path");
  assert.equal(persist.run[1].startsWith("{args.issueCwd}"), false, "persist-verdict: no worktree-resolved script path remains");
  assert.equal(persist.run[2], "persist-verdict", "persist-verdict: planned phase name");
  assert.ok(persist.run.includes("TF_MVP_VERDICT_JSON={steps.work-review.json}"), "persist-verdict binds the same-flow work-review verdict reference");
  assert.ok(persist.run.some((part) => part === "TF_MVP_WORKTREE_CWD={args.issueCwd}"), "persist-verdict targets the issue worktree from args");
  const final = baseFlow.phases.find((entry) => entry.id === "final");
  assert.ok(final.run[1].startsWith("{args.scriptCwd}/"), "final: phase-runner resolves through scriptCwd, never the target worktree");
  assert.ok(final.run.some((part) => part === "TF_MVP_WORKTREE_CWD={args.issueCwd}"), "final: artifacts stay under the issue worktree");
  assert.ok(final.dependsOn.includes("persist-verdict"), "final waits for the persisted verdict");
});

// D1 (external-repo campaigns): the base flow declares scriptCwd as a required path arg, so a
// launch that omits it or supplies a non-absolute value fails at argument validation — before
// persist-verdict or final run — instead of dying inside a script phase with "Cannot find module".
test("a launch missing or mis-typed scriptCwd fails at argument validation", () => {
  const materialized = Object.fromEntries(Object.entries(phase("focus").with).map(([key, value]) => {
    const match = /^\{args\.([a-zA-Z0-9_-]+)\}$/.exec(value);
    assert.ok(match, `${key}: nested value is a single arg binding`);
    return [key, sampleInput[match[1]]];
  }));
  const withoutScriptCwd = { ...materialized };
  delete withoutScriptCwd.scriptCwd;
  const missing = validateInvocationArgs(baseFlow, withoutScriptCwd);
  assert.ok(missing.some((error) => error.includes("scriptCwd")), `missing scriptCwd fails validation, got: ${missing.join("; ") || "no errors"}`);
  const relative = validateInvocationArgs(baseFlow, { ...materialized, scriptCwd: "relative/path" });
  assert.ok(relative.length > 0, `a non-absolute scriptCwd fails path validation, got: ${relative.join("; ")}`);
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
  scriptCwd: sampleInput.scriptCwd,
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
  assert.equal(prepare.cwd, "{args.repoCwd}");
  assert.deepEqual(prepare.run, [
    "node", phaseRunner, "workspace-prepare",
    "TF_MVP_TASK_ID={args.issue}",
    "TF_MVP_REPO={args.repoCwd}",
    "TF_MVP_WORKTREE_CWD={args.worktreeCwd}",
    "TF_MVP_BRANCH=tf-focus/{args.issue}",
    "TF_MVP_BLOCKER_DIR={args.blockerDir}",
  ]);
  const focus = focusPhase("focus");
  assert.equal(focus.type, "flow");
  assert.equal(focus.use, "agile-focus");
  assert.deepEqual(focus.with, EXPECTED_WITH);
  assert.equal(focus.cwd, "{args.worktreeCwd}");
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
  assert.equal(cleanup.cwd, "{args.repoCwd}");
  // Focus success retention (11.1): the success cleanup keeps the worktree until the parent
  // integrates the uncommitted diff, and the pointer reason names that pending state.
  assert.deepEqual(cleanup.run, [
    "node", phaseRunner, "cleanup",
    "TF_MVP_TASK_ID={args.issue}",
    "TF_MVP_REPO={args.repoCwd}",
    "TF_MVP_WORKTREE_CWD={args.worktreeCwd}",
    "TF_MVP_BRANCH=tf-focus/{args.issue}",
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
  assert.deepEqual(focusDef.hooks, def.hooks, "failure hook copied verbatim from the eight-phase def");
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

// merge-queue-gates: the gate invariant "full gate on the merged master SHA, once per moved-main"
// plus the toolchain-agnostic source pin. Throwaway git fixture: one base repo (two commits — the
// prepare-time base and the merged HEAD) plus a plain worktree directory carrying the two SHA
// stamps; the counting gate command appends one character per run so run counts are exact.
test("post-merge-gate gates the merged SHA once per moved-main, skips an unchanged main, and the pipeline hardcodes no toolchain", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "agile-focus-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoDir = path.join(dir, "repo");
  const worktreeDir = path.join(dir, "worktree");
  const metaDir = path.join(worktreeDir, ".taskflow-mvp");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(metaDir, { recursive: true });
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${(result.stderr || result.stdout || "").trim()}`);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  git(["config", "user.email", "gate-fixture@example.test"]);
  git(["config", "user.name", "Gate Fixture"]);
  writeFileSync(path.join(repoDir, "app.txt"), "base\n");
  git(["add", "--", "app.txt"]);
  git(["commit", "-qm", "base commit"]);
  const baseSha = git(["rev-parse", "HEAD"]);
  writeFileSync(path.join(repoDir, "app.txt"), "merged\n");
  git(["add", "--", "app.txt"]);
  git(["commit", "-qm", "merged commit"]);
  const headSha = git(["rev-parse", "HEAD"]);
  assert.notEqual(baseSha, headSha, "the fixture needs a real moved main");
  const postMergeGate = path.join(repo, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "post-merge-gate.mjs");
  const counter = path.join(dir, "gate-runs.txt");
  const baseEnv = { ...process.env };
  delete baseEnv.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  delete baseEnv.TF_MVP_RUN_ID;
  const countCommand = (exitCode) => `node -e "require('node:fs').appendFileSync('${slash(counter)}', 'x'); process.exit(${exitCode})"`;
  const runGate = (base, gateCommand) => {
    rmSync(counter, { force: true });
    writeFileSync(path.join(metaDir, "base-sha.txt"), `${base}\n`);
    writeFileSync(path.join(metaDir, "merge-commit.txt"), `${headSha}\n`);
    return spawnSync(process.execPath, [postMergeGate], {
      cwd: repoDir, encoding: "utf8", windowsHide: true,
      env: { ...baseEnv, TF_MVP_REPO: repoDir, TF_MVP_WORKTREE_CWD: worktreeDir, TF_MVP_GATE_COMMAND: gateCommand },
    });
  };
  const countRuns = () => (existsSync(counter) ? readFileSync(counter, "utf8").length : 0);
  const readArtifact = () => JSON.parse(readFileSync(path.join(metaDir, "post-merge-gate.json"), "utf8"));

  // (a) Not moved: handoff == prepare-time base stamp -> zero gate runs, skipped artifact, exit 0.
  const skipped = runGate(headSha, countCommand(0));
  assert.equal(skipped.status, 0, skipped.stderr || skipped.stdout);
  assert.ok(skipped.stdout.includes(`POST-MERGE GATE SKIPPED ${headSha} (main-not-moved)`), "the skip line names the merged SHA");
  assert.equal(countRuns(), 0, "the gate command runs zero times when the merge did not move main");
  const skippedArtifact = readArtifact();
  assert.equal(skippedArtifact.status, "skipped");
  assert.equal(skippedArtifact.reason, "main-not-moved");
  assert.equal(skippedArtifact.sha, headSha);

  // (b) Moved: base stamp differs from the handoff -> exactly one gated run on the merged SHA.
  const ok = runGate(baseSha, countCommand(0));
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.ok(ok.stdout.includes(`POST-MERGE GATE OK ${headSha}`), "the success line names the merged SHA");
  assert.equal(countRuns(), 1, "the gate runs exactly once on a moved main");
  const okArtifact = readArtifact();
  assert.equal(okArtifact.status, "ok");
  assert.equal(okArtifact.sha, headSha);

  // (c) Red gate on a moved main: bounded retries to the cap, unchanged failure format, no success artifact.
  rmSync(path.join(metaDir, "post-merge-gate.json"), { force: true });
  const red = runGate(baseSha, countCommand(3));
  assert.equal(red.status, 1, "a red gate fails the phase");
  assert.match(red.stderr, /gate command failed \(3\)/);
  assert.equal(countRuns(), 3, "the gate-command spawn is retried up to the bounded cap of 3 attempts");
  assert.equal(existsSync(path.join(metaDir, "post-merge-gate.json")), false, "no success artifact on a red gate");
  assert.ok(existsSync(path.join(metaDir, "post-merge-gate.log")), "the gate log is retained");

  // Toolchain-agnostic pipeline: the gate command reaches the phase only through TF_MVP_GATE_COMMAND.
  for (const name of ["phase-runner.mjs", "post-merge-gate.mjs"]) {
    const source = readFileSync(path.join(repo, "docs", "plans", "taskflow-pilot", "mvp", "scripts", name), "utf8");
    assert.doesNotMatch(source, /\b(npm|yarn|pnpm)\b/, `${name}: the pipeline hardcodes no package manager or runner`);
  }
});

// parallel-10way: the merge-lock wait budget is configurable via TF_MVP_TEST_LOCK_WAIT_MS (additive —
// unset keeps the 5-minute WAIT_MS default, so direct callers and tests are unchanged). The phase-runner
// must pass { waitMs } to withLock; removing the wiring turns this test red (mutation pin).
test("phase-runner wires TF_MVP_TEST_LOCK_WAIT_MS into withLock and keeps the 5-minute default when unset", () => {
  const source = readFileSync(path.join(repo, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "phase-runner.mjs"), "utf8");
  assert.match(source, /import \{ withLock, parseLockWaitMs, WAIT_MS \} from '\.\/merge-lock\.mjs'/,
    "phase-runner imports parseLockWaitMs and WAIT_MS from merge-lock.mjs");
  assert.match(source, /withLock\(process\.env\.TF_MVP_MERGE_LOCK, runPhase, \{ waitMs: parseLockWaitMs\(process\.env\.TF_MVP_TEST_LOCK_WAIT_MS, WAIT_MS\) \}\)/,
    "the merge-lock call passes a configurable waitMs budget with WAIT_MS as the fallback");
  assert.doesNotMatch(source, /DEFAULT_LOCK_WAIT_MS/, "the fallback is WAIT_MS (300000 ms), not DEFAULT_LOCK_WAIT_MS (600000 ms) — additive, default unchanged");
});

// r8-F3 / r9-C2: the def-input interface declares every field its builder body reads. This is a
// declaration-only change: the built def's runtime shape stays byte-equivalent (every shape pin
// above still passes unchanged), and a full-field input bakes the epic/allowNoWork bindings.
test("AgileFocusWorktreeDefInput declares all five fields its builder reads and full-field input bakes bindings", () => {
  const source = readFileSync(new URL("../docs/plans/taskflow-pilot/agile-focus-worktree.ts", import.meta.url), "utf8");
  const iface = /export interface AgileFocusWorktreeDefInput \{([\s\S]*?)\n\}/.exec(source);
  assert.ok(iface, "the def input interface is present");
  for (const field of ["epicBranch", "thinking", "epicWorktree", "epicLock", "allowNoWork"]) {
    assert.match(iface[1], new RegExp(`\\b${field}\\??:`), `${field} is declared on AgileFocusWorktreeDefInput`);
  }
  const full = buildAgileFocusWorktreeDef({
    ...sampleInput,
    thinking: "high",
    allowNoWork: true,
    epicBranch: "tf-epic/EPIC-1",
    epicWorktree: "/w/epic-EPIC-1",
    epicLock: "/repo/.git/tf-epic-EPIC-1.lock",
  });
  const runOf = (id) => full.phases.find((entry) => entry.id === id).run;
  assert.ok(runOf("worktree-prepare").includes("TF_MVP_BASE_REF={args.epicBranch}"), "epicBranch bakes TF_MVP_BASE_REF");
  const mergeRun = runOf("focus-merge");
  assert.ok(mergeRun.includes("TF_MVP_MERGE_REPO={args.epicWorktree}"), "epicWorktree bakes TF_MVP_MERGE_REPO");
  assert.ok(mergeRun.includes("TF_MVP_MERGE_LOCK={args.epicLock}"), "epicLock bakes the epic merge lock");
  assert.ok(runOf("br-owner").includes("TF_MVP_ALLOW_NO_WORK=1"), "allowNoWork bakes the substance-guard opt-out");
  assert.equal(full.phases.find((entry) => entry.id === "merge-agent").thinking, "high", "thinking is forwarded to the agent phase");
});

// audit r10 A-F2: the epic-mode post-merge gate READS the epic worktree while sibling leaf
// merges WRITE into it, so the gate must hold the SAME per-epic merge lock the epic
// focus-merge binds (focus-merge is the binding pattern). The master lock does not serialize
// that read; the gate resolves epicPath from TF_MVP_MERGE_REPO, not base-repo worktree
// metadata, so the epic gate needs no master-lock binding. Task mode is unchanged: both
// phases keep the base-repo master lock.
test("epic-mode focus-merge binds the epic merge lock; post-merge gate is absent from the def (owner 2026-12-16)", () => {
  const epicDef = buildAgileFocusWorktreeDef({
    ...sampleInput,
    epicBranch: "tf-epic/EPIC-1",
    epicWorktree: "/w/epic-EPIC-1",
    epicLock: "/repo/.git/tf-epic-EPIC-1.lock",
  });
  const runOf = (id) => epicDef.phases.find((entry) => entry.id === id).run;
  // owner 2026-12-16: the post-merge gate phase is disabled in the def; the phase-runner mode
  // and epic-land evidence export survive for manual runs, the leaf pipeline skips it.
  assert.ok(!epicDef.phases.some((entry) => entry.id === "post-merge-gate"), "no post-merge-gate phase in the epic def");
  assert.ok(!epicDef.phases.some((entry) => entry.id === "worktree-gate"), "no worktree-gate phase in the epic def");
  const epicMergeRun = runOf("focus-merge");
  assert.ok(epicMergeRun.includes("TF_MVP_MERGE_LOCK={args.epicLock}"), "the epic merge binds the epic merge lock");
  assert.equal(epicMergeRun.filter((part) => part.startsWith("TF_MVP_MERGE_LOCK=")).length, 1, "the epic merge binds exactly one merge lock");
  assert.ok(epicMergeRun.includes("TF_MVP_MERGE_REPO={args.epicWorktree}"), "the epic merge keeps the epic merge-repo pointer");
  // Task mode is unchanged: the merge keeps the base-repo master lock.
  const masterLock = "TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock";
  assert.ok(phase("focus-merge").run.includes(masterLock), "the task-mode focus-merge keeps the master lock");
});

// r8-F4 / r9-C1: operator docs state the actual argument count — the stale "eleven"/"(11)"
// strings are gone and the documented name lists equal the pinned 15-name table.
test("operator docs state the actual argument count and match the pinned arg table", () => {
  const campaignDoc = readFileSync(new URL("../docs/CAMPAIGN.md", import.meta.url), "utf8");
  const skillDoc = readFileSync(new URL("../skills/agile-solve/SKILL.md", import.meta.url), "utf8");
  assert.equal(EXPECTED_ARGS.length, 16, "the pinned table has sixteen names");
  for (const [name, doc] of [["CAMPAIGN.md", campaignDoc], ["SKILL.md", skillDoc]]) {
    const blocks = [...doc.matchAll(/```text\r?\n([A-Za-z0-9_,\s]+)\r?\n```/g)];
    assert.equal(blocks.length, 1, `${name}: exactly one plain arg-list block`);
    assert.deepEqual(blocks[0][1].split(/[\s,]+/).filter(Boolean), EXPECTED_ARGS, `${name}: documented names equal the pinned table`);
    assert.doesNotMatch(doc, /eleven/i, `${name}: no stale "eleven" count`);
  }
  assert.doesNotMatch(skillDoc, /\(11\)/, "SKILL.md: no stale (11) count");
});
