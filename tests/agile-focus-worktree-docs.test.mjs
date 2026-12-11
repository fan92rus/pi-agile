// agile-focus-worktree group 5 (task 5.2): the three documents are pinned against the tested def
// builder — documented phase order, arg names, push default and failure retention must equal the
// builder's output; the stale scope statement is gone and no document carries a new hardcoded
// D:/tmp example (the inherited base-flow log example lives in agile-focus.json, untouched).
// Builder import pattern: tests/agile-focus-worktree-contract.test.mjs.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildAgileFocusWorktreeDef } from "../docs/plans/taskflow-pilot/agile-focus-worktree.ts";

const repoRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const input = {
  issue: "pi-agile-worktree-impl-k2eg.10",
  repoCwd: repoRoot,
  worktreeCwd: path.join(repoRoot, ".tf-worktrees", "pi-agile-worktree-impl-k2eg.10"),
  blockerDir: path.join(repoRoot, ".pi", "agile-focus-blockers", "pi-agile-worktree-impl-k2eg.10"),
  gateCommand: "npm run test:unit",
  planSeed: "group 5 only",
  openspecSlug: "agile-focus-worktree",
  taskText: "sample task text",
  flowSource: path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json"),
  mergeModel: "zcode/glm-5.4",
};
const def = buildAgileFocusWorktreeDef(input);
const PHASE_IDS = def.phases.map((entry) => entry.id);
const ARG_KEYS = Object.keys(def.args);
const brExportRun = (push) => {
  const built = push === undefined ? buildAgileFocusWorktreeDef(input) : buildAgileFocusWorktreeDef({ ...input, push });
  const phase = built.phases.find((entry) => entry.id === "br-export");
  assert.ok(phase, "the def carries a br-export phase");
  return phase.run;
};

const docs = {
  skill: readFileSync(path.join(repoRoot, "skills", "agile-solve", "SKILL.md"), "utf8"),
  campaign: readFileSync(path.join(repoRoot, "docs", "CAMPAIGN.md"), "utf8"),
  reference: readFileSync(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus-worktree.md"), "utf8"),
};
const STALE_SCOPE = "полный 9-фазный def пока не трогать";

test("every documented phase order equals the builder's phase ids", () => {
  const chain = PHASE_IDS.join(" → ");
  for (const [name, doc] of Object.entries(docs)) {
    assert.ok(doc.includes(chain), `${name}: the documented phase order equals the builder's phase ids`);
  }
});

test("every documented argument list equals the builder's arg keys", () => {
  for (const [name, doc] of Object.entries(docs)) {
    const blocks = [...doc.matchAll(/```text\r?\n([A-Za-z0-9_,\s]+)\r?\n```/g)];
    assert.equal(blocks.length, 1, `${name}: exactly one plain arg-list block`);
    const documented = blocks[0][1].split(/[\s,]+/).filter(Boolean);
    assert.deepEqual(documented, ARG_KEYS, `${name}: documented arg names equal the builder's arg keys`);
  }
});

test("the documented push default equals the builder's bake", () => {
  assert.ok(brExportRun(undefined).includes("TF_MVP_PUSH=0"), "absent push bakes TF_MVP_PUSH=0");
  assert.ok(brExportRun(false).includes("TF_MVP_PUSH=0"), "push:false bakes TF_MVP_PUSH=0");
  assert.ok(brExportRun(true).includes("TF_MVP_PUSH=1"), "push:true bakes TF_MVP_PUSH=1");
  for (const [name, doc] of Object.entries(docs)) {
    assert.ok(doc.includes("TF_MVP_PUSH=0"), `${name}: documents the baked default 0`);
    assert.ok(doc.includes("TF_MVP_PUSH=1"), `${name}: documents the opt-in value 1`);
  }
});

test("the documented retention equals the def's onFail hook", () => {
  const hook = def.hooks.onFail[0];
  assert.equal(hook.type, "command");
  assert.equal(hook.timeoutMs, 60000, "the failure hook keeps the 60 s cap");
  assert.ok(hook.run.includes("TF_MVP_KEEP_WORKTREE=1"), "the failure hook retains the worktree");
  for (const [name, doc] of Object.entries(docs)) {
    assert.ok(doc.includes("TF_MVP_KEEP_WORKTREE=1"), `${name}: documents failure retention`);
    assert.ok(doc.includes("60000"), `${name}: documents the hook timeout cap`);
  }
});

test("the stale scope statement is gone and no doc carries a new hardcoded temp path", () => {
  for (const [name, doc] of Object.entries(docs)) {
    assert.equal(doc.includes(STALE_SCOPE), false, `${name}: the stale scope statement is gone`);
    assert.equal(doc.includes("D:/tmp"), false, `${name}: no new hardcoded D:/tmp example`);
  }
});

test("the saved-copy regeneration precondition is documented and the script exists", () => {
  assert.ok(docs.campaign.includes("regen-worktree-flow.mjs"), "CAMPAIGN.md: direct launch must regenerate the saved agile-focus-worktree copy (k2eg.17)");
  assert.ok(existsSync(path.join(repoRoot, "scripts", "regen-worktree-flow.mjs")), "scripts/regen-worktree-flow.mjs exists");
});