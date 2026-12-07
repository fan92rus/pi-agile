import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { reviewExcerpt, reviewObject } from './reviewer-json.mjs';
import { gatesRunId } from './lib/resume-plan.mjs';

const fail = (message) => { console.error(`REVIEW GATE FAIL: ${message}`); process.exit(1); };
function reviewedDiffSha256(cwd) {
  if (process.env.TF_MVP_DIFF_SHA256) return process.env.TF_MVP_DIFF_SHA256.trim();
  const result = spawnSync('git', ['diff', '--binary', 'HEAD'], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (result.status !== 0) return null;
  return createHash('sha256').update(result.stdout).digest('hex');
}
function parseJson(value, label) {
  if (!value) return null;
  const parsed = reviewObject(value);
  if (!parsed) fail(`${label} is not valid JSON; excerpt: ${reviewExcerpt(value)}`);
  return parsed;
}
try {
  const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
  const dir = path.join(cwd, '.taskflow-mvp');
  const correctness = parseJson(process.env.TF_MVP_REVIEW_CORRECTNESS_JSON, 'TF_MVP_REVIEW_CORRECTNESS_JSON');
  const guardrails = parseJson(process.env.TF_MVP_REVIEW_GUARDRAILS_JSON, 'TF_MVP_REVIEW_GUARDRAILS_JSON');
  if (!correctness || !guardrails) throw new Error('both initial reviewer JSONs are required');
  const blockers = [];
  const verdictsPass = [correctness, guardrails].every((review) => String(review.verdict || '').toLowerCase() === 'pass');
  for (const [i, review] of [correctness, guardrails].entries()) {
    const label = i === 0 ? 'correctness' : 'guardrails';
    const verdict = String(review.verdict || '').toLowerCase();
    const reported = Array.isArray(review.blockers) ? review.blockers : [];
    if (verdict !== 'pass' && !reported.length) reported.push(review.reason || `${label} review did not pass`);
    for (const item of reported) {
      blockers.push(`[-${label}] ${typeof item === 'string' ? item : JSON.stringify(item)}`);
    }
  }
  const initialPass = verdictsPass && blockers.length === 0;
  const blockersFile = path.join(dir, 'blockers.json');
  const needsFix = blockers.length > 0;
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const gate = {
    ...(/^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {}),
    initialPass,
    needsFix,
    finalCycleNeeded: needsFix,
    skipFinal: !needsFix,
    done: !needsFix,
    blockers: needsFix ? blockers : [],
    needsAttention: null,
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(blockersFile, `${JSON.stringify({ needsFix, blockers }, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'review-gate.json'), `${JSON.stringify(gate, null, 2)}\n`, 'utf8');
  const baseFile = path.join(dir, 'base-sha.txt');
  const gatesLog = path.join(dir, 'gates.log');
  if (initialPass && gate.runId && fs.existsSync(baseFile) && fs.existsSync(gatesLog)) {
    const gates = fs.readFileSync(gatesLog, 'utf8');
    if (gatesRunId(gates) === gate.runId && /^GATES OK\s*$/m.test(gates)) {
      const diffSha256 = reviewedDiffSha256(cwd);
      fs.writeFileSync(path.join(dir, 'resume-checkpoint.json'), `${JSON.stringify({
        runId: gate.runId,
        baseSha: fs.readFileSync(baseFile, 'utf8').trim(),
        phase: 'gates',
        ...(diffSha256 ? { diffSha256 } : {}),
      }, null, 2)}\n`, 'utf8');
    }
  }
  console.log(JSON.stringify(gate));
} catch (e) {
  fail(e.message);
}
