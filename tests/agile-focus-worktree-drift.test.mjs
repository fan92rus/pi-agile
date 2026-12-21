// Drift pin + directive scan for fix-flow-contract-cleanup (audit r10 F1/F4).
//
// The saved user-scope copy ~/.pi/agent/taskflows/agile-focus-worktree.json is a build
// artifact of buildAgileFocusWorktreeDef; whenever the builder changes (phase set/order,
// agent tool lists, prompt wording) the saved copy must be regenerated or this file goes
// red. The directive scan is the A2 acceptance check folded in for regression-proofing:
// no phase prompt of either source (or the saved worktree copy) may direct a tool the
// child registry lacks — the enforcement prohibition sentence is the only permitted
// mention of the audit-proven unresolvable names.
//
// Path resolution reuses the env-override/homedir-fallback pattern of
// tests/agile-focus-openspec.test.mjs: leaf gates strip TASKFLOW_*/PI_TASKFLOW_* env, so
// the fallback lands on the operator's real user scope.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyTaskflow } from "taskflow-core/verify";
import { buildAgileFocusWorktreeDef } from "../docs/plans/taskflow-pilot/agile-focus-worktree.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceFlowPath = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json");

const savedWorktreeFlowPath = () => process.env.PI_TASKFLOW_USER_FLOW_WORKTREE || path.join(
  process.env.TASKFLOW_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent"),
  "taskflows", "agile-focus-worktree.json");

// The builder output on the compared dimensions (phase ids/order, agent tools, agent task
// strings) is input-independent: every per-launch value is an {args.X} template. The build
// inputs below only reproduce the saved copy's baked choices (portable mergeModel ref,
// epic-capable shape, push opt-out).
const buildInput = {
  issue: "drift-pin",
  repoCwd: "D:/repo",
  worktreeCwd: "D:/repo/.tf-worktrees/drift-pin",
  blockerDir: "D:/repo/.pi/agile-focus-blockers/drift-pin",
  gateCommand: "npm run test:unit",
  planSeed: "",
  openspecSlug: "drift-pin",
  taskText: "drift pin only",
  flowSource: sourceFlowPath,
  mergeModel: "{args.mergeModel}",
  push: false,
  epicBranch: "tf-epic/drift",
  epicWorktree: "D:/repo/.tf-worktrees/epic",
  epicLock: "D:/repo/.tf-worktrees/epic/.git/tf-agile-focus-worktree.lock",
};

// ffgrep/fffind are NOT blacklisted: registered via the pi-fff extension
// (taskflow.piChild.extensions, decision 2026-12-19) and whitelisted in every phase.
// ctx_read/ctx_grep left the blacklist in S4.1: pi-lean-ctx is loaded into children
// (taskflow.piChild.extensions) and whitelisted in the four agent phases.
// The rest of the ctx family and codemode stay blacklisted: not registered in children.
const BLACKLISTED = [
  "ctx_find", "ctx_ls", "ctx_shell", "ctx_edit",
  "codemode", "ctx_search",
];
// The enforcement header sentence is the only permitted mention of the blacklisted names.
const PROHIBITION = /NOT registered in child sessions|never call them/;

const directiveHits = (label, task) => {
  const hits = [];
  for (const sentence of task.split(/(?:\r?\n|(?<=\.)\s+)/)) {
    if (!sentence || PROHIBITION.test(sentence)) continue;
    for (const name of BLACKLISTED) {
      if (new RegExp("\\b" + name + "\\b").test(sentence)) {
        hits.push(`${label}: ${name} directed by "${sentence.trim().slice(0, 70)}"`);
      }
    }
  }
  return hits;
};

test("saved user-scope worktree flow does not drift from the builder (phase set/order, agent tools, prompt wording)", () => {
  const saved = JSON.parse(readFileSync(savedWorktreeFlowPath(), "utf8"));
  const def = buildAgileFocusWorktreeDef(buildInput);
  // Phase set and order: the stale copy missed worktree-gate (nine phases vs eight).
  assert.deepEqual(saved.phases.map((entry) => entry.id), def.phases.map((entry) => entry.id),
    "phase set/order drift: saved worktree copy vs builder");
  // Agent tool lists and prompt wording (the tool-choice guidance is part of the task string).
  for (const phase of def.phases.filter((entry) => entry.type === "agent")) {
    const savedPhase = saved.phases.find((entry) => entry.id === phase.id);
    assert.ok(savedPhase, `${phase.id}: present in the saved copy`);
    assert.deepEqual(savedPhase.tools, phase.tools, `${phase.id}: agent tool list drift`);
    assert.equal(savedPhase.task, phase.task, `${phase.id}: prompt wording drift (tool-choice guidance included)`);
  }
  // The resynced copy must verify cleanly (acceptance A5). The nested use:"agile-focus"
  // reference emits a documented advisory warning - the recipe's taskflow-r0p rule: verify
  // must not block on the flow-use advisory when the referenced flow exists in the store;
  // only error-severity issues block (the flat agile-focus flow keeps a strict zero-issue
  // gate at tests/agile-focus-openspec.test.mjs).
  const result = verifyTaskflow(saved);
  const blocking = (result.issues || []).filter((issue) => issue.severity !== "warning");
  assert.ok(result.ok, "saved worktree copy fails verifyTaskflow");
  assert.deepEqual(blocking, [], "blocking verify issues in the saved worktree copy");
});

test("no phase prompt directs a blacklisted tool name outside the prohibition sentence", () => {
  const source = JSON.parse(readFileSync(sourceFlowPath, "utf8"));
  const savedWorktree = JSON.parse(readFileSync(savedWorktreeFlowPath(), "utf8"));
  const def = buildAgileFocusWorktreeDef(buildInput);
  const corpora = [
    ["source agile-focus.json", source.phases],
    ["builder agile-focus-worktree", def.phases],
    ["saved agile-focus-worktree.json", savedWorktree.phases],
  ];
  const hits = [];
  for (const [label, phases] of corpora) {
    for (const phase of phases) {
      if (typeof phase.task === "string") hits.push(...directiveHits(`${label}/${phase.id}`, phase.task));
    }
  }
  assert.deepEqual(hits, [], "directive hits for tools the child registry lacks");
});