/** Pure resume decision for a reused leaf worktree (br pi-agile-5oj.3).
 *
 * The caller owns all file and git reads. This module only answers one question: does a stamped
 * checkpoint still describe the current main HEAD and a passed gate/review pair? Any doubt is a
 * full restart — resume must never weaken a gate.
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

export function resumePlan({ checkpoint, gatesLog, reviewGate, mainSha }) {
  if (!checkpoint || !mainSha) return { verdict: 'full', reason: 'no stamped checkpoint or main SHA' };
  if (checkpoint.baseSha !== mainSha) return { verdict: 'full', reason: 'checkpoint base moved' };
  if (gatesRunId(gatesLog) !== checkpoint.runId) return { verdict: 'full', reason: 'gates stamp is absent or foreign' };
  if (!/^GATES OK\s*$/m.test(String(gatesLog ?? ''))) return { verdict: 'full', reason: 'gates are not OK' };
  if (!reviewGate || reviewGate.runId !== checkpoint.runId) return { verdict: 'full', reason: 'review gate stamp is absent or foreign' };
  if (reviewGate.initialPass !== true) return { verdict: 'full', reason: 'review gate did not pass' };
  if (!Array.isArray(reviewGate.blockers)) return { verdict: 'full', reason: 'review gate blockers are malformed' };
  if (reviewGate.blockers.length) return { verdict: 'full', reason: 'review gate has blockers' };
  return {
    verdict: `resume at ${checkpoint.phase}`,
    phase: checkpoint.phase,
    runId: checkpoint.runId,
    baseSha: checkpoint.baseSha,
    reviewGate,
  };
}
