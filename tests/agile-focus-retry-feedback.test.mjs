// Retry feedback for blocked reviews
// (fix-flow-retry-feedback-for-blocked-review-work-author-reads-gate-verdict-json-on-re-dispatch):
// a blocked work-review re-dispatches work-author through the gate's onBlock:"retry" with the
// identical static task - no blocker text rides along (the task interpolates only plan-side
// steps). The blocker text already exists on disk: work-review persists its verdict object to
// {args.issueCwd}/.taskflow-mvp/gate-verdict.json in-turn on both outcomes (persist-verdict.mjs
// is the pass-path binder writing the same artifact). The def must therefore instruct the
// worker to read that artifact first and treat verdict:"block" blockers as the fix list.
// The fixtures below simulate the re-dispatch: the real persist-verdict writer produces the
// artifact, the def's binding resolves against a fixture worktree, and consumption takes
// exactly the artifact's blockers.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const flow = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json"), "utf8"));
const phase = (id) => flow.phases.find((entry) => entry.id === id);
const persistVerdictScript = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "persist-verdict.mjs");

const ARTIFACT_BINDING = "{args.issueCwd}/.taskflow-mvp/gate-verdict.json";

const writeVerdictArtifact = (dir, verdict) => {
  const result = spawnSync(process.execPath, [persistVerdictScript], {
    env: { ...process.env, TF_MVP_WORKTREE_CWD: dir, TF_MVP_VERDICT_JSON: JSON.stringify(verdict) },
    encoding: "utf8", shell: false, windowsHide: true,
  });
  assert.equal(result.status, 0, "persist-verdict exits 0 (fail-open contract)");
  return path.join(dir, ".taskflow-mvp", "gate-verdict.json");
};

test("work-author task carries the gate-verdict read instruction", () => {
  const task = phase("work-author").task;
  assert.ok(task.includes(ARTIFACT_BINDING), "the task names the persisted verdict artifact binding");
  assert.match(task, /verdict `block`/, "the block verdict is named");
  assert.match(task, /repair exactly those blockers/, "blockers are the fix list for the dispatch");
  assert.match(task, /change exactly the files they name/, "the change scope is the blockers' files");
  assert.match(task, /report each blocker as addressed/, "each blocker is reported as addressed");
  assert.match(task, /MUST NOT re-run the whole accepted plan/, "blockers replace the plan, not extend it");
  assert.match(task, /fix ONLY those blockers/, "the fix-only rule survives");
  // The mirror fallback stays: artifact absent/unparsable -> blackboard, then work.json.
  assert.ok(task.includes("board_read('work-blockers')"));
  assert.ok(task.includes("{args.blockerDir}/work.json"));
  assert.match(task, /absent or unparsable/);
  assert.match(task, /verdict `pass`/, "a pass verdict falls through to implementing the plan");
  assert.match(task, /NEVER stop because blockers are absent/);
  assert.match(task, /never report a blocker caused by a missing verdict artifact/);
});

test("the re-dispatch itself carries no blocker text: the artifact is the only channel", () => {
  const workAuthor = phase("work-author");
  // The gate re-dispatches work-author with the identical static task; the def must not
  // pretend otherwise by referencing work-review steps a first dispatch cannot resolve.
  assert.equal(workAuthor.task.includes("{steps.work-review"), false,
    "no work-review step interpolation rides the re-dispatch");
  assert.equal(phase("work-review").onBlock, "retry", "work-review blocks by retrying work-author");
  assert.deepEqual(workAuthor.dependsOn, ["plan-author", "plan-review"], "the dispatch depends on the plan side only");
});

test("fixture: blocked review re-dispatch consumes exactly the artifact blockers", () => {
  const fix = fs.mkdtempSync(path.join(os.tmpdir(), "afw-retry-feedback-"));
  try {
    const verdict = {
      verdict: "block",
      blockers: [
        { item: "pin red: tests/agile-focus-retry-feedback.test.mjs", evidence: "node --test exit 1" },
        { item: "saved copy stale", evidence: "deepStrictEqual failed at tests/agile-focus-openspec.test.mjs" },
      ],
      minors: ["wording"],
      checks: ["node --test tests/agile-focus-retry-feedback.test.mjs 4/4"],
    };
    // The real writer produces the artifact at the path the def binds (pass-path binder;
    // the block path writes the same object in-turn via the work-review prompt).
    const artifact = writeVerdictArtifact(fix, verdict);
    assert.ok(fs.existsSync(artifact), "persist-verdict wrote the artifact");
    // Resolve the def's binding against the fixture worktree: {args.issueCwd} -> fix.
    const task = phase("work-author").task;
    const binding = task.match(/\{args\.issueCwd\}\/\.taskflow-mvp\/gate-verdict\.json/);
    assert.ok(binding, "the task names the artifact binding");
    const resolvedFromTask = path.resolve(binding[0].replace("{args.issueCwd}", fix));
    assert.equal(resolvedFromTask, artifact, "the task's binding resolves to exactly the artifact the writer produced");
    // Simulate the re-dispatched worker's first action: read + parse the artifact; the
    // blockers inside are the fix list for this dispatch.
    const parsed = JSON.parse(fs.readFileSync(resolvedFromTask, "utf8"));
    assert.equal(parsed.verdict, "block");
    assert.deepEqual(parsed.blockers, verdict.blockers, "consumption takes exactly the artifact blockers");
    assert.equal(parsed.blockers.length, 2);
    // The def binds the consumption rule around that artifact.
    assert.match(task, /repair exactly those blockers/);
    assert.match(task, /report each blocker as addressed/);
    assert.match(task, /MUST NOT re-run the whole accepted plan/);
  } finally {
    fs.rmSync(fix, { recursive: true, force: true });
  }
});

test("fixture: pass verdict yields an empty fix list; absent artifact falls back to mirrors", () => {
  const fix = fs.mkdtempSync(path.join(os.tmpdir(), "afw-retry-fallback-"));
  const absent = fs.mkdtempSync(path.join(os.tmpdir(), "afw-retry-absent-"));
  try {
    const pass = writeVerdictArtifact(fix, { verdict: "pass", blockers: [] });
    const parsed = JSON.parse(fs.readFileSync(pass, "utf8"));
    assert.equal(parsed.verdict, "pass");
    assert.deepEqual(parsed.blockers, [], "a pass verdict carries no repair list");
    assert.equal(fs.existsSync(path.join(absent, ".taskflow-mvp", "gate-verdict.json")), false,
      "no artifact on a first dispatch");
    // The mirrors remain the documented fallback channel when the artifact is missing.
    const task = phase("work-author").task;
    assert.ok(task.includes("board_read('work-blockers')"));
    assert.ok(task.includes("{args.blockerDir}/work.json"));
    assert.match(task, /absent or unparsable/);
    assert.match(task, /implement the accepted plan from scratch/);
  } finally {
    fs.rmSync(fix, { recursive: true, force: true });
    fs.rmSync(absent, { recursive: true, force: true });
  }
});