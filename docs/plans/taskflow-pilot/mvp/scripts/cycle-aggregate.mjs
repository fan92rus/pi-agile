import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const fail = (m) => { console.error(`CYCLE AGGREGATE FAIL: ${m}`); process.exit(1); };
function parse(name) {
  const raw = process.env[name];
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { fail(`${name} is not valid JSON`); }
}
try {
  const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
  const cycle = Number(process.env.TF_MVP_CYCLE || 0);
  const max = Number(process.env.TF_MVP_MAX_CYCLES || 3);
  if (!Number.isInteger(cycle) || cycle < 1) throw new Error('TF_MVP_CYCLE must be a positive integer');
  if (!Number.isInteger(max) || max < 1) throw new Error('TF_MVP_MAX_CYCLES must be a positive integer');
  const reviews = [parse('TF_MVP_REVIEW_CORRECTNESS_JSON'), parse('TF_MVP_REVIEW_GUARDRAILS_JSON')];
  if (reviews.some((r) => !r)) throw new Error('missing reviewer JSON');
  const blockers = [];
  for (const [i, review] of reviews.entries()) {
    const label = i === 0 ? 'correctness' : 'guardrails';
    const verdict = String(review.verdict || '').toLowerCase();
    const list = Array.isArray(review.blockers) ? [...review.blockers] : [];
    if (verdict !== 'pass' && !list.length) list.push(review.reason || 'review did not pass');
    for (const item of list) blockers.push(`[-${label}] ${typeof item === 'string' ? item : JSON.stringify(item)}`);
  }
  const dir = path.join(cwd, '.taskflow-mvp');
  const firstSeen = new Map();
  let immediatelyPrevious = new Set();
  let twoCyclesBack = new Set();
  for (let previousCycle = Math.max(1, cycle - 2); previousCycle < cycle; previousCycle += 1) {
    try {
      const artifact = JSON.parse(fs.readFileSync(path.join(dir, `blockers-cycle-${previousCycle}.json`), 'utf8'));
      if (artifact.cycle !== previousCycle || !Array.isArray(artifact.blockers)
        || artifact.blockers.some((blocker) => typeof blocker !== 'string')) continue;
      const validBlockers = artifact.blockers;
      if (previousCycle === cycle - 2) twoCyclesBack = new Set(validBlockers);
      if (previousCycle === cycle - 1) immediatelyPrevious = new Set(validBlockers);
      for (const blocker of validBlockers) {
        if (!firstSeen.has(blocker)) firstSeen.set(blocker, previousCycle);
      }
    } catch { /* Missing or malformed history is not evidence of a repeat. */ }
  }
  let ownerBlocked = [];
  try {
    const declarations = JSON.parse(fs.readFileSync(path.join(dir, 'owner-blocked.json'), 'utf8'));
    if (Array.isArray(declarations)) ownerBlocked = blockers.flatMap((blocker) => declarations
      .filter((entry) => {
        if (!entry || typeof entry.artifact !== 'string' || !entry.artifact) return false;
        let index = blocker.indexOf(entry.artifact);
        while (index >= 0) {
          const previous = blocker[index - 1];
          const next = blocker[index + entry.artifact.length];
          if ((previous === undefined || !/[\w.-]/.test(previous))
            && (next === undefined || !/[\w.-]/.test(next))) return true;
          index = blocker.indexOf(entry.artifact, index + 1);
        }
        return false;
      })
      .map((entry) => ({ blocker, artifact: entry.artifact })));
  } catch { /* No declarations means ordinary reviewer blockers. */ }
  const blockedSet = new Set(ownerBlocked.map((entry) => entry.blocker));
  const fixableBlockers = blockers.filter((blocker) => !blockedSet.has(blocker));
  const artifacts = [...new Set(ownerBlocked.map((entry) => entry.artifact))];
  const parked = blockers.length > 0 && fixableBlockers.length === 0 && ownerBlocked.length > 0;
  const repeated = cycle >= 3 && fixableBlockers.find((blocker) => firstSeen.has(blocker)
    && immediatelyPrevious.has(blocker) && twoCyclesBack.has(blocker));
  const exhausted = cycle >= max;
  const done = blockers.length === 0 || exhausted || Boolean(repeated) || parked;
  const needsAttention = parked
    ? `parked: owner-blocked artifacts required: ${artifacts.join(', ')}`
    : fixableBlockers.length && exhausted
    ? `final review still blocked after ${max} cycles: ${blockers.join('; ')}`
    : repeated
      ? `unchanged reviewer blocker repeated: ${repeated} (first seen cycle ${firstSeen.get(repeated)})`
      : null;
  fs.mkdirSync(dir, { recursive: true });
  const blockersFile = `.taskflow-mvp/blockers-cycle-${cycle}.json`;
  fs.writeFileSync(path.join(cwd, blockersFile), `${JSON.stringify({ cycle, needsFix: fixableBlockers.length > 0, blockers: fixableBlockers, blocked: ownerBlocked, needsAttention }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    cycle,
    done,
    blockers: fixableBlockers,
    blocked: ownerBlocked,
    parked,
    artifacts,
    needsAttention,
    reviewedDir: `.taskflow-mvp/snapshots/cycle-${cycle}`,
    blockersFile: `.taskflow-mvp/blockers-cycle-${cycle + 1}.json`,
  }));
} catch (e) {
  fail(e.message);
}
