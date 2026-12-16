// Final summary script (pi-agile-1zir, output-preserving per the accepted leaf
// fix-flow-retry-feedback-for-blocked-review-...): the `final` phase converts from an
// 11-30 min doc-writer agent to a deterministic script. The merge stage reads
// {steps.focus.output} (docs/plans/taskflow-pilot/agile-focus-worktree.ts merge-agent
// task), which is the final:true phase's output - the script's stdout via
// resolveFinalOutput (taskflow-core final-output.js). The printed output must therefore
// carry both review verdicts, the OpenSpec slug, blocker counts, the changed-file list,
// the gate status and the boundary statement (no commit, push, `br close` or human
// approval). Fail-open by contract (persist-verdict's philosophy): degraded inputs print
// "unavailable" markers and the phase still exits 0 - the merge input must not crash.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "final-summary.mjs");
const persistVerdictScript = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "persist-verdict.mjs");
const NEGATIVE = "no commit, push, `br close` or human approval was performed by the flow";
const SUMMARY_KEYS = ["TF_MVP_WORKTREE_CWD", "TF_MVP_PLAN_REVIEW_JSON", "TF_MVP_WORK_REVIEW_JSON", "TF_MVP_SLUG", "TF_MVP_GATE_COMMAND"];

const runSummary = (env) => {
  const clean = { ...process.env };
  for (const key of SUMMARY_KEYS) delete clean[key];
  return spawnSync(process.execPath, [scriptPath], {
    env: { ...clean, ...env }, encoding: "utf8", shell: false, windowsHide: true,
  });
};

const gitFixture = (dir) => {
  const run = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8", shell: false, windowsHide: true });
  run("init", "-q");
  run("config", "user.email", "fixture@example.com");
  run("config", "user.name", "fixture");
  fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
  run("add", "-A");
  run("commit", "-qm", "init");
  fs.writeFileSync(path.join(dir, "base.txt"), "changed\n"); // tracked modification
  fs.writeFileSync(path.join(dir, "added.txt"), "new\n");    // untracked addition
};

const writeArtifact = (dir, verdict) => {
  const result = spawnSync(process.execPath, [persistVerdictScript], {
    env: { ...process.env, TF_MVP_WORKTREE_CWD: dir, TF_MVP_VERDICT_JSON: JSON.stringify(verdict) },
    encoding: "utf8", shell: false, windowsHide: true,
  });
  assert.equal(result.status, 0, "persist-verdict exits 0");
};

test("pass run prints the full evidence block the merge stage reads", () => {
  assert.ok(fs.existsSync(scriptPath), "the summary script exists");
  const fix = fs.mkdtempSync(path.join(os.tmpdir(), "afw-final-pass-"));
  try {
    gitFixture(fix);
    const result = runSummary({
      TF_MVP_WORKTREE_CWD: fix,
      TF_MVP_PLAN_REVIEW_JSON: JSON.stringify({ verdict: "pass", blockers: [] }),
      TF_MVP_WORK_REVIEW_JSON: JSON.stringify({ verdict: "pass", blockers: [] }),
      TF_MVP_SLUG: "fixture-slug",
      TF_MVP_GATE_COMMAND: "npm run test:unit",
    });
    assert.equal(result.status, 0, `exit 0, stdout: ${result.stdout} stderr: ${result.stderr}`);
    const out = result.stdout;
    assert.match(out, /FINAL SUMMARY slug=fixture-slug/);
    assert.match(out, /plan-review: verdict=pass blockers=0/);
    assert.match(out, /work-review: verdict=pass blockers=0/);
    assert.match(out, /npm run test:unit/, "the gate command is named");
    assert.match(out, /changed files \(2\)/);
    assert.match(out, /added\.txt/);
    assert.match(out, /base\.txt/);
    assert.ok(out.includes(NEGATIVE), "boundary statement preserved verbatim");
    assert.match(out, /release sync and issue close/, "owner steps are named");
  } finally {
    fs.rmSync(fix, { recursive: true, force: true });
  }
});

test("block verdict with two blockers is reported with the count", () => {
  const result = runSummary({
    TF_MVP_PLAN_REVIEW_JSON: JSON.stringify({ verdict: "pass", blockers: [], agreement: { slug: "block-fixture" } }),
    TF_MVP_WORK_REVIEW_JSON: JSON.stringify({
      verdict: "block",
      blockers: [{ item: "pin red", evidence: "node --test exit 1" }, { item: "stale copy", evidence: "diff" }],
    }),
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /FINAL SUMMARY slug=block-fixture/, "the slug comes from the agreement");
  assert.match(result.stdout, /work-review: verdict=block blockers=2/);
});

test("work verdict falls back to the persisted artifact when the binding is empty", () => {
  const fix = fs.mkdtempSync(path.join(os.tmpdir(), "afw-final-artifact-"));
  try {
    writeArtifact(fix, { verdict: "block", blockers: [{ item: "gate red", evidence: "exit 1" }, { item: "pin red", evidence: "exit 1" }] });
    const result = runSummary({
      TF_MVP_WORKTREE_CWD: fix,
      TF_MVP_PLAN_REVIEW_JSON: JSON.stringify({ verdict: "pass", blockers: [] }),
      // TF_MVP_WORK_REVIEW_JSON deliberately absent: the artifact written by persist-verdict
      // (the real pass-path binder / block-path in-turn writer) is the fallback channel.
    });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /work-review: verdict=block blockers=2/, "the artifact supplies the verdict");
  } finally {
    fs.rmSync(fix, { recursive: true, force: true });
  }
});

test("fail-open: missing worktree and empty bindings still exit 0 with the boundary statement", () => {
  const result = runSummary({ TF_MVP_WORKTREE_CWD: "" });
  assert.equal(result.status, 0, "the summary never blocks the flow");
  const out = result.stdout;
  assert.match(out, /FINAL SUMMARY slug=unavailable/);
  assert.match(out, /plan-review: verdict=unavailable blockers=unavailable/);
  assert.match(out, /work-review: verdict=unavailable blockers=unavailable/);
  assert.match(out, /changed files: unavailable/);
  assert.ok(out.includes(NEGATIVE), "the boundary statement is printed even on degradation");
});