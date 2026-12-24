// build-agile-fast-def.mjs — generate docs/plans/taskflow-pilot/agile-fast.json from the
// hand-written docs/plans/taskflow-pilot/agile-focus.json (OpenSpec change
// agile-fast-one-task-focus-path-without-the-plan-stage, capability agile-fast-runs:
// "generated flow definition is the single source of truth").
//
// The hand-written file stays the only place prompt text is authored. This generator:
//   - drops the plan-author and plan-review phases;
//   - rewires dependsOn (work-author loses both plan deps; final loses its plan-review dep);
//   - replaces every {steps.plan-*} interpolation: a prose marker in agent task strings
//     (states the skip + that taskText is the requirements/authorization source), and the
//     literal "skipped" sentinel in script run arrays (final-summary.mjs maps that binding
//     to the planReview skip-marker verdict).
// Regenerate + compare is pinned by tests/agile-fast-drift.test.mjs, so every future
// prompt-text fix lands in both modes automatically.
//
// Run: node scripts/build-agile-fast-def.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SOURCE_FLOW_PATH = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-focus.json");
export const TARGET_FLOW_PATH = path.join(repoRoot, "docs", "plans", "taskflow-pilot", "agile-fast.json");

export const FAST_FLOW_NAME = "agile-fast";
export const DROPPED_PHASES = ["plan-author", "plan-review"];

/** Every {steps.plan-*} interpolation token — the only plan-stage references the def carries. */
export const PLAN_TOKEN = /\{steps\.plan-[A-Za-z0-9_.-]+\}/g;

/** Prose replacement for agent task strings. States the skip and the authorization source
 * (spec: "plan-stage skip markers authorize the work phases"): with no plan-agreement artifact
 * ever written, the caller-supplied task text is what authorizes the work phases. */
export const PROSE_MARKER =
  "[agile-fast marker: the plan stage is skipped; the caller-supplied task text is the requirements and authorization source; no plan-agreement artifact exists or will be written]";

/** Script run-array replacement: the literal value final-summary.mjs recognizes as the skip
 * binding (TF_MVP_PLAN_REVIEW_JSON=skipped -> planReview {verdict:"skipped", blockers:null}). */
export const RUN_SENTINEL = "skipped";

export const FAST_FLOW_DESCRIPTION =
  "One task, no plan stage: implement with a retained worker session and fresh adversarial reviewers; for tasks whose acceptance criteria are already written into the task text (the plan stage measured a median 32% of leaf wall time, median 542 s across 16 focus runs).";

/** Build the fast def from a parsed source def. Pure: no filesystem access, deterministic
 * output (key order preserved from the source, dropped phases removed, tokens replaced). */
export function buildAgileFastDef(source) {
  const def = structuredClone(source);
  def.name = FAST_FLOW_NAME;
  def.description = FAST_FLOW_DESCRIPTION;
  def.phases = def.phases
    .filter((phase) => !DROPPED_PHASES.includes(phase.id))
    .map((phase) => {
      const copy = { ...phase };
      if (Array.isArray(copy.dependsOn)) {
        copy.dependsOn = copy.dependsOn.filter((dep) => !DROPPED_PHASES.includes(dep));
      }
      if (typeof copy.task === "string") {
        copy.task = copy.task.replace(PLAN_TOKEN, PROSE_MARKER);
      }
      if (Array.isArray(copy.run)) {
        copy.run = copy.run.map((entry) =>
          typeof entry === "string" ? entry.replace(PLAN_TOKEN, RUN_SENTINEL) : entry,
        );
      }
      return copy;
    });
  return def;
}

function main() {
  const source = JSON.parse(fs.readFileSync(SOURCE_FLOW_PATH, "utf8"));
  const def = buildAgileFastDef(source);
  fs.writeFileSync(TARGET_FLOW_PATH, JSON.stringify(def, null, 2) + "\n");
  const planTokens = (JSON.stringify(def).match(PLAN_TOKEN) || []).length;
  console.log(`wrote ${path.relative(repoRoot, TARGET_FLOW_PATH)}: ${def.phases.length} phases, ${planTokens} plan tokens left`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
