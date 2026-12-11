// Regenerate the saved agile-focus-worktree flow copy in the taskflow user store from the repo
// source builder (k2eg.17). A direct launch executes the saved copy by name; the builder bakes
// concrete launch values (cwd, merge lock, env) into every phase, so a copy saved for an earlier
// issue runs in the wrong or missing worktree directory and misses later fixes. Run this before
// every direct launch; the campaign path (agile_run) embeds the def inline and is unaffected.
//
// Usage: node scripts/regen-worktree-flow.mjs --issue <br-id> [options] [--dry-run]
// Options: --repo <path>, --worktree-root <path>, --gate <cmd>, --model <id>, --push 0|1,
//          --slug <slug>, --task-text <text>, --plan-seed <text>, --blocker-dir <path>.
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgileFocusWorktreeDef } from "../docs/plans/taskflow-pilot/agile-focus-worktree.ts";

// import.meta.url is .../pi-agile/scripts/regen-worktree-flow.mjs; ".." resolves to the repo root
// (trailing separator kept; path.resolve below normalises it away).
const repo = fileURLToPath(new URL("..", import.meta.url));

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error(`--${name} requires a value`);
    process.exit(2);
  }
  return value;
}
const issue = arg("issue", null);
if (!issue) {
  console.error("usage: node scripts/regen-worktree-flow.mjs --issue <br-id> [options] [--dry-run]");
  process.exit(2);
}
const dryRun = argv.includes("--dry-run");
const slash = (p) => String(p).replaceAll("\\", "/");

const repoCwd = slash(path.resolve(arg("repo", repo)));
const worktreeRoot = slash(path.resolve(arg("worktree-root", path.join(path.dirname(repoCwd), ".tf-worktrees"))));
const worktreeCwd = `${worktreeRoot}/${issue}`;
const blockerDir = slash(path.resolve(arg("blocker-dir", `${repoCwd}/.pi/agile-focus-blockers/${issue}`)));
const gateCommand = arg("gate", "npm run test:unit");
const mergeModel = arg("model", "vllm-router/qwen4-35b-a3b");
const push = arg("push", "false") === "1" || arg("push", "false") === "true";
const openspecSlug = arg("slug", "");
const taskText = arg("task-text", `direct launch smoke for ${issue}`);
const planSeed = arg("plan-seed", "");
const flowSource = `${repoCwd}/docs/plans/taskflow-pilot/agile-focus.json`;

const def = buildAgileFocusWorktreeDef({
  issue, repoCwd, worktreeCwd, blockerDir, gateCommand, planSeed, openspecSlug, taskText, flowSource, mergeModel, push,
});

// Fail loudly if the builder regressed: the saved copy must carry the runtime-persisted verdict.
const focusMerge = def.phases.find((p) => p.id === "focus-merge");
const decisionsBound = Boolean(focusMerge?.run?.some((entry) => entry === "TF_MVP_DECISIONS_JSON={steps.merge-agent.json}"));
if (def.phases.length !== 9 || !decisionsBound) {
  console.error(`REFUSED: def has ${def.phases.length} phases, decisions binding present: ${decisionsBound}; expected 9 phases with TF_MVP_DECISIONS_JSON={steps.merge-agent.json}`);
  process.exit(1);
}

if (dryRun) {
  console.log(`dry-run ok: ${def.phases.length} phases, focus cwd ${def.phases.find((p) => p.id === "focus").cwd}`);
  process.exit(0);
}

const require = createRequire(path.join(repoCwd, "package.json"));
const { saveFlow } = require("taskflow-core");
const { filePath } = saveFlow(repoCwd, def, "user");
console.log("saved:", filePath);
console.log("phases:", def.phases.map((p) => p.id).join(","));
console.log("focus cwd:", def.phases.find((p) => p.id === "focus").cwd);
if (!fs.existsSync(slash(worktreeCwd))) {
  console.log(`note: worktree ${worktreeCwd} does not exist yet (worktree-prepare creates it during the run)`);
}