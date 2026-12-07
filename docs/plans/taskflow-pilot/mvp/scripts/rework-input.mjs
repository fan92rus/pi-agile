import fs from 'node:fs';
import path from 'node:path';
import { reviewExcerpt, reviewObject } from './reviewer-json.mjs';
const fail = (m) => { console.error(m); process.exit(1); };
const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const reviewVars = ['TF_MVP_REVIEW_CORRECTNESS_JSON', 'TF_MVP_REVIEW_GUARDRAILS_JSON'];
const inputs = reviewVars.map((name) => process.env[name]);
if (inputs.some(v => !v)) fail(`Missing reviewer JSON environment variable (${reviewVars.find((name) => !process.env[name])})`);

const reviews = inputs.map((raw, i) => {
  const parsed = reviewObject(raw);
  if (!parsed) fail(`${reviewVars[i]} does not contain a valid reviewer JSON object; excerpt: ${reviewExcerpt(raw)}`);
  return parsed;
});
const blockers = [];
for (const [i, review] of reviews.entries()) {
  const label = i === 0 ? 'correctness' : 'guardrails';
  const verdict = String(review.verdict || '').toLowerCase();
  const list = Array.isArray(review.blockers) ? [...review.blockers] : [];
  if (verdict !== 'pass' && !list.length) list.push(review.reason || 'review did not pass');
  for (const item of list) blockers.push(`[-${label}] ${typeof item === 'string' ? item : JSON.stringify(item)}`);
}
const needsFix = blockers.length > 0;
const dir = path.join(cwd, '.taskflow-mvp');
fs.mkdirSync(dir, { recursive: true });
const outName = process.env.TF_MVP_BLOCKERS_FILE || 'blockers.json';
const runId = String(process.env.TF_MVP_RUN_ID || '');
const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};
fs.writeFileSync(path.join(dir, outName), `${JSON.stringify({ ...stamp, needsFix, blockers }, null, 2)}\n`, 'utf8');
console.log(needsFix ? 'NEEDS FIX' : 'NO FIX');
