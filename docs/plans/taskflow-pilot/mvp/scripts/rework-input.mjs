import fs from 'node:fs';
import path from 'node:path';
const fail = (m) => { console.error(m); process.exit(1); };
const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const reviewVars = ['TF_MVP_REVIEW_CORRECTNESS_JSON', 'TF_MVP_REVIEW_GUARDRAILS_JSON'];
const inputs = reviewVars.map((name) => process.env[name]);
if (inputs.some(v => !v)) fail(`Missing reviewer JSON environment variable (${reviewVars.find((name) => !process.env[name])})`);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const excerpt = (v) => {
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
};

/**
 * Reviewer agents sometimes return a ```json fence and prose after the object even when the prompt
 * asks for JSON only (seen live with vllm-router/qwen4-35b-a3b:high, campaign mx8ylcm2-8f6cc3).
 * Normalize at the boundary instead of trusting the prompt: accept bare JSON, fenced JSON and a
 * first balanced JSON object in prose; reject anything that is not an object with a named error.
 */
function reviewObject(raw) {
  const text = String(raw);
  const fenced = /```(?:json|jsonc)?\s*\n([\s\S]*?)```/g;
  for (let m; (m = fenced.exec(text));) {
    try { const parsed = JSON.parse(m[1]); if (isObject(parsed)) return parsed; } catch { /* try next form */ }
  }
  try { const parsed = JSON.parse(text); if (isObject(parsed)) return parsed; } catch { /* try scan */ }
  const start = text.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try { const parsed = JSON.parse(text.slice(start, i + 1)); if (isObject(parsed)) return parsed; } catch { /* invalid object */ }
          break;
        }
      }
    }
  }
  return null;
}

const reviews = inputs.map((raw, i) => {
  const parsed = reviewObject(raw);
  if (!parsed) fail(`${reviewVars[i]} does not contain a valid reviewer JSON object; excerpt: ${excerpt(raw)}`);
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
fs.writeFileSync(path.join(dir, outName), `${JSON.stringify({ needsFix, blockers }, null, 2)}\n`, 'utf8');
console.log(needsFix ? 'NEEDS FIX' : 'NO FIX');
