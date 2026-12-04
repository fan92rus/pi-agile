import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../docs/plans/taskflow-pilot/mvp/scripts/rework-input.mjs", import.meta.url));
const gateScript = fileURLToPath(new URL("../docs/plans/taskflow-pilot/mvp/scripts/review-gate.mjs", import.meta.url));

function worktreeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-json-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runRework(cwd, correctness, guardrails, target = script) {
  return spawnSync(process.execPath, [target], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      TF_MVP_WORKTREE_CWD: cwd,
      TF_MVP_REVIEW_CORRECTNESS_JSON: correctness,
      TF_MVP_REVIEW_GUARDRAILS_JSON: guardrails,
    },
  });
}

const barePass = JSON.stringify({ verdict: "pass", blockers: [], evidence: ["a.ts:1"] });

test("bare reviewer JSON and fenced JSON with trailing prose both pass through the boundary", (t) => {
  const cwd = worktreeFixture(t);
  const fenced = `\`\`\`json\n${JSON.stringify({ verdict: "pass", blockers: [], evidence: ["b.ts:2"] }, null, 2)}\n\`\`\`\n\nVerification notes (not JSON): checked by hand.\n`;
  const r = runRework(cwd, barePass, fenced);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NO FIX/);
  const blockers = JSON.parse(fs.readFileSync(path.join(cwd, ".taskflow-mvp", "blockers.json"), "utf8"));
  assert.equal(blockers.needsFix, false);
  assert.deepEqual(blockers.blockers, []);
});

test("a truncated fenced review fails with the env variable name and an excerpt", (t) => {
  const cwd = worktreeFixture(t);
  const r = runRework(cwd, barePass, "```json\n{\"verdict\":\"pass\"\n```");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TF_MVP_REVIEW_GUARDRAILS_JSON/);
  assert.match(r.stderr, /verdict/);
  assert.equal(fs.existsSync(path.join(cwd, ".taskflow-mvp", "blockers.json")), false);
});

test("a fenced block verdict with blockers still produces needsFix", (t) => {
  const cwd = worktreeFixture(t);
  const fenced = "```json\n{\"verdict\":\"block\",\"blockers\":[\"real defect\"],\"evidence\":[\"c.ts:3\"]}\n```\nProse after the block.\n";
  const r = runRework(cwd, fenced, barePass);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NEEDS FIX/);
  const blockers = JSON.parse(fs.readFileSync(path.join(cwd, ".taskflow-mvp", "blockers.json"), "utf8"));
  assert.equal(blockers.needsFix, true);
  assert.equal(blockers.blockers.length, 1);
  assert.equal(blockers.blockers[0], '[-correctness] real defect');
});

test("review-gate uses the same boundary: fenced prose review passes and writes a gate", (t) => {
  const cwd = worktreeFixture(t);
  const fenced = "```json\n{\"verdict\":\"pass\",\"blockers\":[],\"evidence\":[\"d.ts:4\"]}\n```\nVerification notes after the object.\n";
  const r = runRework(cwd, fenced, barePass, gateScript);
  assert.equal(r.status, 0, r.stderr);
  const gate = JSON.parse(fs.readFileSync(path.join(cwd, ".taskflow-mvp", "review-gate.json"), "utf8"));
  assert.equal(gate.initialPass, true);
  assert.equal(gate.needsFix, false);
  assert.equal(gate.done, true);
  const blockers = JSON.parse(fs.readFileSync(path.join(cwd, ".taskflow-mvp", "blockers.json"), "utf8"));
  assert.equal(blockers.needsFix, false);
});

test("review-gate rejects invalid reviewer JSON with the variable name and excerpt", (t) => {
  const cwd = worktreeFixture(t);
  const r = runRework(cwd, "```json\n{\"verdict\":\"pass\"\n```", barePass, gateScript);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TF_MVP_REVIEW_CORRECTNESS_JSON/);
  assert.match(r.stderr, /verdict/);
  assert.equal(fs.existsSync(path.join(cwd, ".taskflow-mvp", "review-gate.json")), false);
});
