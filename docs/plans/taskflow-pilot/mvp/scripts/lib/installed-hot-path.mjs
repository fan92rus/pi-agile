import path from 'node:path';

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

/**
 * Normalize a repo-relative scope entry without folding its case. Callers that compare against
 * the lowercase hot-path set fold it themselves; callers that must preserve the on-disk spelling
 * of a filesHint use this form directly.
 */
export function normalizeRepoRelativePath(raw) {
  const value = String(raw).replaceAll("\\", "/").replace(/^\.\//, "");
  if (!value || /^(?:[a-z]:|\/)/i.test(value)) return null;
  const normalized = path.posix.normalize(value);
  if (normalized === ".." || normalized.startsWith("../")) return null;
  return normalized;
}

/** Lowercase form used by the installed-hot-path comparison. */
export function normalizeScopePath(raw) {
  return normalizeRepoRelativePath(raw)?.toLowerCase() ?? null;
}

/** Return the offending entry from filesHint, or null when the scope is campaign-safe. */
export function installedHotPathScope(leaf) {
  const hints = typeof leaf === "string" ? leaf : leaf?.filesHint ?? "";
  for (const raw of String(hints).split(",").map((entry) => entry.trim()).filter(Boolean)) {
    const normalized = normalizeScopePath(raw);
    // Traversal and rooted paths are handled by the repo/scope guards, not by this list.
    // Resolving dot segments here still keeps a smuggled hot path from escaping the match.
    if (!normalized) continue;
    if (INSTALLED_HOT_PATHS.has(normalized) || normalized.startsWith("extensions/pi-agile/")) return raw;
  }
  return null;
}
