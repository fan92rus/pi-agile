// Which changed files may a leaf carry?
//
// gates.mjs (before review) and merge.mjs (before commit) both answer this question, and they used
// to answer it with two hand-written loops that drifted: gates ignored `.beads/` after the planner
// ran `br`, merge did not, so the same leaf could pass the gate and die at the merge. One pure
// function now answers for both, and property tests state the rule instead of examples.
//
// The rule:
//   * `.beads/`      — pipeline side effect (br re-exports issues.jsonl on every invocation): ignore
//   * `.taskflow-mvp/` — the leaf's own bookkeeping: never part of a change set
//   * anything else  — in the leaf's Files hint when one was declared; with an empty hint the
//                  scope is not fenced (the issue/plan and reviewers justify every change)

export const PIPELINE_IGNORED = ['.beads/'];
export const PIPELINE_FORBIDDEN = ['.taskflow-mvp/'];

export function normalizePath(file) {
  return String(file).replaceAll('\\', '/').replace(/^\.\//, '');
}

// Windows paths differ only by case for the same file; gates must not invent an out-of-scope
// leaf because a br hint was written with the wrong register (pi-agile-auu.5, pi-agile-teu).
// POSIX keeps the historical byte-exact comparison.
const comparePath = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
const sameOrPrefix = (file, prefix) => file === prefix || file.startsWith(`${prefix}/`);
const sameRawPrefix = (file, prefix) => file === prefix || file.startsWith(prefix);

export function inScope(file, hints) {
  const target = comparePath(normalizePath(file));
  return hints.some((hint) => {
    const normalizedHint = normalizePath(hint);
    const clean = comparePath(normalizedHint.replace(/\/$/, ''));
    // `./`, `/` and `.` mean the repo root; a literal empty hint matches nothing.
    if (!clean && normalizedHint === '') return String(hint) !== '';
    if (clean === '.') return true;
    return sameOrPrefix(target, clean);
  });
}

/**
 * @param {{changed: string[], hints: string[], ignored?: string[], forbidden?: string[]}} input
 * @returns {{scoped: string[], ignored: string[], forbidden: string[], outOfScope: string[]}}
 *   Every input path appears in exactly one bucket.
 */
export function classifyChanges({ changed, hints, ignored = PIPELINE_IGNORED, forbidden = PIPELINE_FORBIDDEN }) {
  const buckets = { scoped: [], ignored: [], forbidden: [], outOfScope: [] };
  const seen = new Set();
  const cleanHints = (hints || []).map(normalizePath).filter(Boolean);
  for (const raw of changed || []) {
    const file = normalizePath(raw);
    const key = comparePath(file);
    if (!file || seen.has(key)) continue;
    seen.add(key);
    if (ignored.some((prefix) => sameRawPrefix(comparePath(file), comparePath(prefix)))) {
      buckets.ignored.push(file);
    } else if (forbidden.some((prefix) => sameRawPrefix(comparePath(file), comparePath(prefix)))) {
      buckets.forbidden.push(file);
    } else if (!cleanHints.length || inScope(file, cleanHints)) {
      // No declared Files hint means no hard fence: the leaf derives its scope from the issue
      // and the approved plan. Forbidden/ignored paths above remain absolute boundaries.
      buckets.scoped.push(file);
    } else {
      buckets.outOfScope.push(file);
    }
  }
  return buckets;
}

/** A single message for both scripts, so a leaf sees the same words at gate time and merge time. */
export function describeChangeSetProblem(buckets) {
  if (buckets.forbidden.length) return `forbidden changed file: ${buckets.forbidden.join(', ')}`;
  if (buckets.outOfScope.length) return `file outside filesHint: ${buckets.outOfScope.join(', ')}`;
  return null;
}
