// pi-agile-1zir (output-preserving per the accepted leaf
// fix-flow-retry-feedback-for-blocked-review-...): the `final` phase is a script instead of
// an 11-30 min doc-writer agent. The merge stage reads {steps.focus.output}
// (docs/plans/taskflow-pilot/agile-focus-worktree.ts merge-agent task), which is the
// final:true phase's output - this script's stdout via resolveFinalOutput (taskflow-core
// final-output.js). pi-agile-r1dx: the outer focus phase (agile-focus-worktree.ts) and the
// campaign leaf phase (extensions/pi-agile/campaign.ts) both declare output: "json", and the
// engine rejects non-JSON stdout with 'output is not valid JSON' - a leaf that completed all
// work then failed the leaf phase. So the script prints ONE JSON object
// (console.log(JSON.stringify(obj, null, 2))). Contract (delta spec "Owner boundaries and
// portable saved flow"): the JSON carries both review verdicts, the OpenSpec slug, blocker
// counts, the changed-file list, the gate command and the boundary statement - no commit,
// push, `br close` or human approval (the parent/orchestrator handles those) - so the merge
// input does not degrade.
// Fail-open by contract (persist-verdict's philosophy): missing/unparsable bindings degrade
// to "unavailable" markers / null fields, git failures null the changed-file list, exit is
// always 0.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const BOUNDARY = "no commit, push, `br close` or human approval was performed by the flow";
const worktree = (process.env.TF_MVP_WORKTREE_CWD || "").trim();
const gateCommand = (process.env.TF_MVP_GATE_COMMAND || "").trim() || "npm run test:unit";

const parseJson = (text) => {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && typeof parsed.verdict === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
};

// Binding first, persisted artifact second: work-review persists its verdict object to
// <worktree>/.taskflow-mvp/gate-verdict.json on both outcomes (in-turn) and persist-verdict
// re-binds it on the pass path, so the artifact survives an unparsable binding.
const parseVerdict = (raw, artifactPath) => {
  const fromBinding = parseJson((raw || "").trim());
  if (fromBinding) return fromBinding;
  if (!artifactPath) return undefined;
  try {
    return parseJson(fs.readFileSync(artifactPath, "utf8"));
  } catch {
    return undefined;
  }
};

// JSON view of a verdict: the blocker count is the blockers array length; an absent verdict
// degrades to the "unavailable" marker with null blockers (fail-open, never throw).
const verdictView = (verdict) =>
  verdict
    ? { verdict: verdict.verdict, blockers: Array.isArray(verdict.blockers) ? verdict.blockers.length : 0 }
    : { verdict: "unavailable", blockers: null };

const slugFrom = (planVerdict) => {
  const slug = planVerdict && planVerdict.agreement ? planVerdict.agreement.slug : undefined;
  if (typeof slug === "string" && slug.trim()) return slug.trim();
  const argSlug = (process.env.TF_MVP_SLUG || "").trim();
  return argSlug || "unavailable";
};

const changedFiles = (cwd) => {
  if (!cwd || !fs.existsSync(cwd)) return undefined;
  const git = (args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", shell: false, windowsHide: true });
    return result.error || result.status !== 0 ? undefined : result.stdout;
  };
  const tracked = git(["diff", "--name-only"]);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  if (tracked === undefined && untracked === undefined) return undefined;
  const names = new Set();
  for (const chunk of [tracked, untracked]) {
    for (const name of (chunk || "").split(/\r?\n/)) if (name.trim()) names.add(name.trim());
  }
  return [...names].sort();
};

// Fast mode (the generated agile-fast def): its final run binds TF_MVP_PLAN_REVIEW_JSON to the
// literal sentinel "skipped" instead of a plan-review JSON — no plan-review phase exists. The
// planReview key keeps its shape with an explicit skip-marker verdict (delta spec: "final JSON
// contract keeps the planReview key"); focus-mode bindings parse exactly as before.
const PLAN_SKIP = "skipped";
const planRaw = (process.env.TF_MVP_PLAN_REVIEW_JSON || "").trim();
const planSkipped = planRaw === PLAN_SKIP;
const planVerdict = planSkipped ? undefined : parseVerdict(planRaw, undefined);
const workArtifact = worktree ? path.join(worktree, ".taskflow-mvp", "gate-verdict.json") : undefined;
const workVerdict = parseVerdict(process.env.TF_MVP_WORK_REVIEW_JSON, workArtifact);

// gateCommand names the gate work-review owns (the single in-round run; workReview.verdict is
// the gate status, not re-run here). changedFiles is the full sorted, deduped list - no
// truncation (that was a text-display concern); null when git diff failed or the worktree is
// missing. The boundary string stays verbatim: tests/agile-focus-openspec.test.mjs and
// tests/agile-focus-worktree-launch.test.mjs assert this literal in the source.
const files = changedFiles(worktree);
console.log(JSON.stringify({
  slug: slugFrom(planVerdict),
  planReview: planSkipped ? { verdict: PLAN_SKIP, blockers: null } : verdictView(planVerdict),
  workReview: verdictView(workVerdict),
  gateCommand,
  changedFiles: files === undefined ? null : files,
  boundary: BOUNDARY,
  remainingSteps: "commit, push, release sync and issue close",
}, null, 2));