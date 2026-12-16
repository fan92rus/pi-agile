// pi-agile-1zir (output-preserving per the accepted leaf
// fix-flow-retry-feedback-for-blocked-review-...): the `final` phase is a script instead of
// an 11-30 min doc-writer agent. The merge stage reads {steps.focus.output}
// (docs/plans/taskflow-pilot/agile-focus-worktree.ts merge-agent task), which is the
// final:true phase's output - this script's stdout via resolveFinalOutput (taskflow-core
// final-output.js). Contract (delta spec "Owner boundaries and portable saved flow"): the
// printed output carries both review verdicts, the OpenSpec slug, blocker counts, the
// changed-file list, the gate status, and the boundary statement - no commit, push,
// `br close` or human approval - so the merge input does not degrade.
// Fail-open by contract (persist-verdict's philosophy): missing/unparsable bindings print
// "unavailable" markers, git failures degrade the changed-file list, exit is always 0.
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

const verdictLine = (label, verdict) => {
  if (!verdict) return `${label}: verdict=unavailable blockers=unavailable`;
  const count = Array.isArray(verdict.blockers) ? verdict.blockers.length : 0;
  return `${label}: verdict=${verdict.verdict} blockers=${count}`;
};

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

const planVerdict = parseVerdict(process.env.TF_MVP_PLAN_REVIEW_JSON, undefined);
const workArtifact = worktree ? path.join(worktree, ".taskflow-mvp", "gate-verdict.json") : undefined;
const workVerdict = parseVerdict(process.env.TF_MVP_WORK_REVIEW_JSON, workArtifact);

const lines = [
  `FINAL SUMMARY slug=${slugFrom(planVerdict)}`,
  verdictLine("plan-review", planVerdict),
  verdictLine("work-review", workVerdict),
  `gate: ${gateCommand} - work-review owns the single in-round gate run; its verdict above is the gate status (not re-run by this phase)`,
];
const files = changedFiles(worktree);
if (files === undefined) {
  lines.push("changed files: unavailable (git diff failed or worktree missing)");
} else if (files.length === 0) {
  lines.push("changed files (0): none");
} else {
  const shown = files.length > 40 ? files.slice(0, 40) : files;
  const suffix = files.length > 40 ? ` (+${files.length - 40} more)` : "";
  lines.push(`changed files (${files.length}): ${shown.join(", ")}${suffix}`);
}
lines.push(`Boundary: ${BOUNDARY}; the parent/orchestrator handles those.`);
lines.push("Remaining owner steps: commit, push, release sync and issue close.");
console.log(lines.join("\n"));