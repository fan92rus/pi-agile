/** Resume-artifact helpers for a reused leaf worktree (br pi-agile-5oj.3).
 *
 * The caller owns all file and git reads. parseResumeCheckpoint validates a stamped resume
 * checkpoint — malformed, wrong-phase or otherwise invalid input returns null, so the caller falls
 * back to a full restart — and gatesRunId extracts the run id a gates log was stamped with. Both
 * back the production resume path (preflight.mjs) and the review gate (review-gate.mjs).
 */
const SAFE = /^[A-Za-z0-9._-]+$/;
export const RESUME_PHASES = ['gates'];

export function parseResumeCheckpoint(raw) {
  if (!raw) return null;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { runId, baseSha, phase, diffSha256 } = parsed;
  if (![runId, baseSha, phase].every((value) => typeof value === 'string' && SAFE.test(value))) return null;
  if (!RESUME_PHASES.includes(phase)) return null;
  if (diffSha256 !== undefined && !(typeof diffSha256 === 'string' && /^[a-f0-9]{64}$/i.test(diffSha256))) return null;
  return { runId, baseSha, phase, ...(diffSha256 ? { diffSha256 } : {}) };
}

export function gatesRunId(log) {
  const match = /^GATES RUN ([A-Za-z0-9._-]+)\r?$/m.exec(String(log ?? ''));
  return match ? match[1] : null;
}
