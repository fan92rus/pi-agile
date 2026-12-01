// The JSON contract between the review cycle's script phases.
//
// Cycle 2 of a leaf died with the fix agent's raw JSON as the flow error: the aggregate came back
// with no shape at all and nothing said which phase was wrong. The contract now lives here, so
// cycle-result.mjs validates instead of hoping, and the rules can be property-tested: every
// rejection must explain itself and no accepted value may be missing a field the next phase uses.

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @returns {{cycle: number, done: boolean, blockers: string[], needsAttention: unknown, reviewedDir: unknown, blockersFile: unknown}} */
export function normalizeAggregate(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { throw new Error('cycle-aggregate is not valid JSON'); }
  }
  if (!isPlainObject(value)) throw new Error('cycle-aggregate did not return a JSON object');
  const cycle = Number(value.cycle);
  if (!Number.isInteger(cycle) || cycle < 1) throw new Error('cycle-aggregate returned an invalid cycle number');
  if (typeof value.done !== 'boolean') throw new Error('cycle-aggregate returned no boolean done status');
  const blockers = value.blockers;
  if (blockers !== undefined && blockers !== null && !Array.isArray(blockers)) {
    throw new Error('cycle-aggregate returned a non-array blockers list');
  }
  return {
    cycle,
    done: value.done,
    blockers: (blockers || []).map((entry) => String(entry)),
    needsAttention: value.needsAttention ?? null,
    reviewedDir: value.reviewedDir ?? null,
    blockersFile: value.blockersFile ?? null,
  };
}

/** The fix agent's report is optional: a cycle may finish without one. */
export function normalizeFix(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { throw new Error('TF_MVP_FIX_JSON is not valid JSON'); }
  }
  if (value === null || value === undefined) return { summary: '', filesChanged: [] };
  if (!isPlainObject(value)) throw new Error('fix report is not a JSON object');
  const filesChanged = Array.isArray(value.filesChanged) ? value.filesChanged.map((file) => String(file)) : [];
  return { summary: typeof value.summary === 'string' ? value.summary : '', filesChanged };
}
