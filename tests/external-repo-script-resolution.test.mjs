// D1 (external-repo campaigns, owner 2026-12-15): the nested flow's script phases
// (persist-verdict, final) resolve phase-runner.mjs through the baked scriptCwd — the
// flow-owning repo root (pi-agile install path) — never through the target worktree.
// Relampa campaign mxq5n4a1 leaf relampa-rnskm.2 children 5/6 died with
// "Cannot find module 'D:\Temp\pi-agile-worktrees-...'" because a fresh external checkout
// (flutter/dotnet) has no docs/plans/taskflow-pilot. These pins run the flow's ACTUAL run
// arrays (interpolated from the source agile-focus.json) against an external-repo fixture
// and pin the campaign-build scriptCwd bake.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildCampaignDef } from "../extensions/pi-agile/campaign.ts";

const repoRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const slash = (value) => value.replaceAll("\\", "/");
const baseFlow = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json"), "utf8"));
const phase = (id) => baseFlow.phases.find((entry) => entry.id === id);

// Interpolate the flow's {args.X} / {steps.X} bindings the way the runtime would: scriptCwd
// resolves to the flow-owning repo root (this install), issueCwd to an external checkout.
const interpolate = (run, bindings) => run.map((entry) =>
  entry.replace(/\{(?:args|steps)\.[A-Za-z0-9_.-]+\}/g, (token) => {
    assert.ok(token in bindings, `unbound token ${token}`);
    return bindings[token];
  }));

test("external-repo fixture: persist-verdict and final resolve scripts from scriptCwd and write artifacts under the worktree", (t) => {
  // An external checkout: a directory with NO docs/plans/taskflow-pilot — the relampa shape.
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), "external-repo-script-"));
  t.after(() => fs.rmSync(ext, { recursive: true, force: true }));
  fs.writeFileSync(path.join(ext, "app.txt"), "external checkout\n");
  assert.equal(fs.existsSync(path.join(ext, "docs")), false, "the fixture target worktree carries no pipeline scripts");

  const verdict = JSON.stringify({ verdict: "pass", blockers: [], checks: ["fixture"] });
  const planReview = JSON.stringify({ verdict: "pass", blockers: [], agreement: { verdict: "pass", slug: "ext-fixture" } });
  const bindings = {
    "{args.scriptCwd}": slash(repoRoot),
    "{args.issueCwd}": slash(ext),
    "{args.openspecSlug}": "ext-fixture-slug",
    "{args.gateCommand}": "npm run test:unit",
    "{steps.work-review.json}": verdict,
    "{steps.plan-review.json}": planReview,
  };

  // Counter-example first: the OLD worktree resolution dies exactly as in mxq5n4a1.
  const oldStyle = spawnSync(process.execPath, [
    path.join(ext, "docs", "plans", "taskflow-pilot", "mvp", "scripts", "phase-runner.mjs"),
    "persist-verdict",
  ], { encoding: "utf8", windowsHide: true });
  assert.notEqual(oldStyle.status, 0, "the worktree-resolved script path must fail on an external checkout");
  assert.match(oldStyle.stderr, /Cannot find module/, "the recorded failure mode is the module-not-found class");

  // persist-verdict: the flow's actual run array, script resolved from scriptCwd. The run
  // array starts with "node"; spawn it through this process's executable.
  const persistRun = interpolate(phase("persist-verdict").run, bindings);
  const persist = spawnSync(process.execPath, persistRun.slice(1),
    { encoding: "utf8", windowsHide: true });
  assert.equal(persist.status, 0, persist.stderr || persist.stdout);
  assert.match(persist.stdout, /PERSIST VERDICT OK/, "persist-verdict succeeds through the scriptCwd resolution");
  assert.equal(persist.stdout.includes("Cannot find module"), false, "no module-not-found naming a worktree path");
  const artifact = path.join(ext, ".taskflow-mvp", "gate-verdict.json");
  assert.ok(fs.existsSync(artifact), "gate-verdict.json lands under the worktree, not the script root");
  assert.deepEqual(JSON.parse(fs.readFileSync(artifact, "utf8")), { verdict: "pass", blockers: [], checks: ["fixture"] });

  // final: same resolution; the summary artifact content stays complete (verdicts + boundary).
  const finalRun = interpolate(phase("final").run, bindings);
  const final = spawnSync(process.execPath, finalRun.slice(1),
    { encoding: "utf8", windowsHide: true });
  assert.equal(final.status, 0, final.stderr || final.stdout);
  // The summary phase prints one JSON object (output: "json", pi-agile-r1dx); slugFrom
  // prefers the plan-review agreement slug over TF_MVP_SLUG (final-summary.mjs).
  const summary = JSON.parse(final.stdout);
  assert.equal(summary.slug, "ext-fixture");
  assert.equal(summary.workReview.verdict, "pass");
  assert.equal(summary.workReview.blockers, 0);
  assert.equal(summary.boundary, "no commit, push, `br close` or human approval was performed by the flow");
  assert.equal(final.stdout.includes("Cannot find module"), false, "no module-not-found naming a worktree path");
});

// The campaign-start scenario (agile-run-orchestration delta): buildCampaignDef bakes the
// flow-owning repo root into every leaf def's scriptCwd arg default, and the focus stage
// binds it into the nested flow — the launch never resolves script phases in the worktree.
test("campaign build bakes scriptCwd from the install root and the focus stage binds it", async () => {
  const repo = slash(path.join(os.tmpdir(), "external-repo-bake-fixture"));
  const rows = [{ id: "T-a", title: "T-a", status: "open", description: "Files: a.ts\nAcceptance: implement T-a" }];
  const run = async (args) => {
    if (args[0] === "show") return JSON.stringify(rows.filter((row) => args.slice(1, -1).includes(row.id)));
    return JSON.stringify([]);
  };
  const { def } = await buildCampaignDef(
    { repo, testCommand: "npm test", workModels: ["vllm-router/qwen4-35b-a3b"], reviewerModel: "vllm-router/qwen4-35b-a3b", tasks: ["T-a"] },
    { run },
  );
  const leaf = def.phases.find((entry) => entry.id === "leaf-T-a");
  assert.ok(leaf, "the leaf phase is present");
  const scriptCwdArg = leaf.def.args.scriptCwd;
  assert.ok(scriptCwdArg, "the leaf def declares scriptCwd");
  assert.equal(scriptCwdArg.default, slash(repoRoot), "the baked default is the flow-owning repo root (pi-agile install path)");
  const focus = leaf.def.phases.find((entry) => entry.id === "focus");
  assert.equal(focus.with.scriptCwd, "{args.scriptCwd}", "the focus stage binds scriptCwd into the nested flow");
  // Agent/gate phases keep the worktree as cwd; only script resolution moves to scriptCwd.
  assert.equal(focus.cwd, "{args.worktreeCwd}", "agent phases keep the worktree cwd");
});