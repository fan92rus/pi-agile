import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const fail = (m) => { console.error(`CYCLE AGGREGATE FAIL: ${m}`); process.exit(1); };

// A reviewer can restate the same blocking finding with different words every cycle. Exact
// string matching cannot see that, and structured drift detection only sees blockers carrying
// file:line evidence. Compare the meaningful tokens of string blockers so two restatements of
// one finding still stop the loop with a named needsAttention.
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'prior', 'previous', 'review',
  'reviewer', 'correctness', 'guardrails', 'blocker', 'code', 'fix', 'fixed', 'worker', 'cycle', 'patch', 'empty', 'needs',
  'needed', 'must', 'may', 'can', 'cannot', 'not', 'no', 'same', 'still', 'unresolved', 'without',
  'authorized', 'exception', 'revised', 'requirement', 'requirements', 'requires', 'required',
  'issue', 'found', 'added', 'appears', 'instead', 'because', 'which', 'were', 'was', 'are', 'is',
]);
function topicTokens(text) {
  return new Set(String(text).toLowerCase().match(/[a-z0-9][a-z0-9_.-]{1,}/g)?.filter((token) => !STOP_WORDS.has(token)) ?? []);
}
function sameTopic(a, b) {
  const first = topicTokens(a);
  const second = topicTokens(b);
  if (first.size < 2 || second.size < 2) return false;
  const shared = [...first].filter((token) => second.has(token)).length;
  return shared >= 2 && shared / Math.min(first.size, second.size) >= 0.55;
}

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
  const minorFindings = [];
  const structured = [];
  for (const [i, review] of reviews.entries()) {
    const label = i === 0 ? 'correctness' : 'guardrails';
    const verdict = String(review.verdict || '').toLowerCase();
    const list = Array.isArray(review.blockers) ? [...review.blockers] : [];
    if (verdict !== 'pass' && !list.length) list.push(review.reason || 'review did not pass');
    for (const item of list) {
      if (typeof item === 'string') {
        blockers.push(`[-${label}] ${item}`);
        continue;
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const evidence = typeof item.evidence === 'string' ? item.evidence : '';
      const validEvidence = evidence.trim() && /[^\s:]+:\d+/.test(evidence);
      const source = item.acceptanceItem || item.guardrail || item.guardrailRule || item.regressionSource;
      const gateName = typeof item.deterministicGate === 'string' ? item.deterministicGate
        : typeof item.gateName === 'string' ? item.gateName : '';
      const regressionSource = typeof item.concreteRegression === 'string' ? item.concreteRegression
        : typeof item.regressionSource === 'string' ? item.regressionSource : '';
      const deterministicException = gateName || regressionSource;
      if (!validEvidence || (!source && !deterministicException)) {
        minorFindings.push(item);
        continue;
      }
      const text = item.description || item.title || JSON.stringify(item);
      const blocker = `[-${label}] ${text}`;
      blockers.push(blocker);
      structured.push({ blocker, evidence, source: source || deterministicException });
    }
  }
  const dir = path.join(cwd, '.taskflow-mvp');
  const firstSeen = new Map();
  let immediatelyPrevious = new Set();
  let twoCyclesBack = new Set();
  const recent = [];
  for (let previousCycle = Math.max(1, cycle - 3); previousCycle < cycle; previousCycle += 1) {
    try {
      const artifact = JSON.parse(fs.readFileSync(path.join(dir, `blockers-cycle-${previousCycle}.json`), 'utf8'));
      if (artifact.cycle !== previousCycle || !Array.isArray(artifact.blockers)
        || artifact.blockers.some((blocker) => typeof blocker !== 'string')) continue;
      const validBlockers = artifact.blockers;
      recent.push({ cycle: previousCycle, blockers: validBlockers });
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
  let semanticRepeat = null;
  if (cycle >= 3 && !repeated) {
    for (const blocker of fixableBlockers) {
      const matches = recent.filter((item) => item.blockers.some((old) => sameTopic(old, blocker)));
      if (matches.some((item) => item.cycle === cycle - 1) && matches.length >= 2) {
        semanticRepeat = { blocker, firstCycle: Math.min(...matches.map((item) => item.cycle)) };
        break;
      }
    }
  }
  const driftScopes = [];
  if (cycle >= 4) {
    for (const current of structured.filter((entry) => fixableBlockers.includes(entry.blocker))) {
      const file = current.evidence.match(/([^\s:]+):\d+/)?.[1];
      if (!file) continue;
      const previous = [];
      for (let n = 1; n < cycle; n += 1) {
        try {
          const artifact = JSON.parse(fs.readFileSync(path.join(dir, `blockers-cycle-${n}.json`), 'utf8'));
          const fixableHistory = Array.isArray(artifact.blockers) ? new Set(artifact.blockers) : new Set();
          const match = (artifact.structuredBlockers || []).find((entry) => fixableHistory.has(entry.blocker)
            && entry.source === current.source && entry.evidence.match(/([^\s:]+):\d+/)?.[1] === file);
          if (match) previous.push({ cycle: n, entry: match });
        } catch { /* Missing history does not count toward drift. */ }
      }
      const recent = previous.slice(-3);
      if (recent.length === 3 && recent[0].cycle === cycle - 3
        && recent.every((item) => item.entry.blocker !== current.blocker)
        && new Set([...recent.map((item) => item.entry.blocker), current.blocker]).size === 4) {
        const evidenceIsUnchanged = recent.every((item) => item.entry.evidence === current.evidence);
        driftScopes.push({ file, firstSeen: previous[0].cycle, evidenceIsUnchanged });
      }
    }
  }
  const drift = driftScopes.find((scope) => scope.evidenceIsUnchanged) || driftScopes[0];
  const driftStops = cycle >= 5 && driftScopes.some((scope) => scope.evidenceIsUnchanged);
  const exhausted = cycle >= max;
  const done = blockers.length === 0 || exhausted || Boolean(repeated) || Boolean(semanticRepeat) || parked || driftStops;
  const needsAttention = parked
    ? `parked: owner-blocked artifacts required: ${artifacts.join(', ')}`
    : fixableBlockers.length && exhausted
    ? `final review still blocked after ${max} cycles: ${blockers.join('; ')}`
    : repeated
      ? `unchanged reviewer blocker repeated: ${repeated} (first seen cycle ${firstSeen.get(repeated)})`
      : semanticRepeat
        ? `same reviewer blocker repeated with different wording: ${semanticRepeat.blocker} (first seen cycle ${semanticRepeat.firstCycle})`
        : drift
        ? `same-scope blocker drift at ${drift.file} (first seen cycle ${drift.firstSeen})`
        : null;
  fs.mkdirSync(dir, { recursive: true });
  const blockersFile = `.taskflow-mvp/blockers-cycle-${cycle}.json`;
  const minorFile = `.taskflow-mvp/minor-findings-cycle-${cycle}.json`;
  fs.writeFileSync(path.join(cwd, minorFile), `${JSON.stringify(minorFindings, null, 2)}\n`, 'utf8');
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};
  fs.writeFileSync(path.join(cwd, blockersFile), `${JSON.stringify({ ...stamp, cycle, needsFix: fixableBlockers.length > 0, blockers: fixableBlockers, blocked: ownerBlocked, needsAttention, structuredBlockers: structured.filter((entry) => fixableBlockers.includes(entry.blocker)) }, null, 2)}\n`, 'utf8');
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
