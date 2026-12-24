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

/** Clauses the plan stage owns that survive token replacement: the marker says no agreement
 * exists, but the sentence that CONSUMES the agreement still orders the worker to require it and
 * to stop when it is missing — unsatisfiable here, so every run would block. Rewriting the token is
 * not enough; the consuming instruction has to be rewritten too. A missing `find` is a hard error,
 * not a silent pass: source-text drift must fail the generator instead of shipping the stale clause. */
export const PLAN_OWNED_CLAUSES = [
  // Applied BEFORE token replacement, so an anchor may carry {steps.plan-*} verbatim: the plan
  // sentence in work-review contains one, and replacing the token first would move the anchor out
  // from under the rewrite. Observed in agile-fast-my1g6h3l: the reviewer dutifully called
  // board_read('plan-agreement'), got a silent null (board_read does not error on an absent key)
  // and was saved only by the "equivalent authorization" clause.
  {
    phase: "work-review",
    find:
      "FIRST call `board_read('work-blockers')` and read `{args.blockerDir}/work.json` if present, " +
      "then call `board_read('plan-agreement')` and read `{args.blockerDir}/plan.json`; the PASS " +
      "agreement must have verdict `pass`, empty `blockers`, a `slug` and the planner's `specFiles` " +
      "list. A missing or failing agreement is a blocker; it is the one allowed exception to the " +
      "new-blocker rule below; when both agreement mirrors are absent, " +
      "`{steps.plan-review.output}` carrying verdict `pass` with empty blockers is equivalent " +
      "authorization and never blocks. ",
    replace:
      "FIRST call `board_read('work-blockers')` and read `{args.blockerDir}/work.json` if present; " +
      "that is the only board key this mode ever writes. No plan-agreement artifact exists here: no " +
      "plan-review verdict, no `{args.blockerDir}/plan.json`, and querying that key returns null " +
      "because nothing sets it — so do NOT query it, and its absence is never a blocker. The marker " +
      "earlier in this prompt is the authorization, and the caller-supplied task text in Requirements " +
      "source is the acceptance criteria. ",
  },
  {
    phase: "work-author",
    find:
      "FIRST require plan authorization: the review result must have verdict `pass` and empty " +
      "`blockers`; as a fallback call `board_read('plan-agreement')` and read " +
      "`{args.blockerDir}/plan.json`. The agreement must contain `verdict`, an empty `blockers` " +
      "list, `slug` and the informational `specFiles` list. If no PASS agreement exists, write a " +
      "structured blocker to `board_write('work-blockers', JSON.stringify(blockers))` and " +
      "`{args.blockerDir}/work.json`, then stop without editing implementation files. ",
    replace:
      "No plan authorization is required in this mode: no plan-review verdict exists, " +
      "`{args.blockerDir}/plan.json` is never written and no `plan-agreement` key is ever set, so " +
      "do NOT call `board_read('plan-agreement')` and never stop for a missing agreement. The task " +
      "text in Requirements source IS the complete requirements and authorization source: implement " +
      "it as written. Record only genuine implementation blockers through " +
      "`board_write('work-blockers', JSON.stringify(blockers))` and `{args.blockerDir}/work.json`; " +
      "a missing plan artifact is not a blocker. ",
  },
];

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
        // Clause rewrites first (anchors are written against the source text), token replacement last.
        for (const clause of PLAN_OWNED_CLAUSES) {
          if (copy.id !== clause.phase) continue;
          if (!copy.task.includes(clause.find)) {
            throw new Error(
              `buildAgileFastDef: the ${clause.phase} clause this generator rewrites is no longer in ` +
                `the source def — update PLAN_OWNED_CLAUSES instead of shipping the stale text`,
            );
          }
          copy.task = copy.task.replace(clause.find, clause.replace);
        }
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
