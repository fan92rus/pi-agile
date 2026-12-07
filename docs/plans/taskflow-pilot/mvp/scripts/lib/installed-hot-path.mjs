// Files the campaign itself executes from the installed plugin. A leaf whose fix lives here
// cannot see that fix at its own gates/merge (pi-agile-xa0.1, pi-agile-p7l.1): the frozen def
// points at the live install, not at the leaf worktree. Shared by launch-time validation and
// the prelaunch plan validator so the rule has exactly one source.
export const INSTALLED_HOT_PATHS = new Set([
  "docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs",
  "docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs",
  "docs/plans/taskflow-pilot/mvp/scripts/merge.mjs",
  "docs/plans/taskflow-pilot/mvp/flow.json",
  "docs/plans/taskflow-pilot/mvp/loop-flow.json",
  "docs/plans/taskflow-pilot/mvp/final-cycle.json",
  "docs/plans/taskflow-pilot/campaign/integration.mjs",
  "docs/plans/taskflow-pilot/campaign/report.mjs",
]);

/** Return the offending entry from filesHint, or null when the scope is campaign-safe. */
export function installedHotPathScope(leaf) {
  const hints = typeof leaf === "string" ? leaf : leaf?.filesHint ?? "";
  for (const raw of String(hints).split(",").map((entry) => entry.trim()).filter(Boolean)) {
    const normalized = raw.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
    if (INSTALLED_HOT_PATHS.has(normalized) || normalized.startsWith("extensions/pi-agile/")) return raw;
  }
  return null;
}
