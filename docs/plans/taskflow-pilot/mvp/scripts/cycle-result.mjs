import process from 'node:process';

const fail = (m) => { console.error(`CYCLE RESULT FAIL: ${m}`); process.exit(1); };
function parse(name, required = true) {
  const raw = process.env[name];
  if (!raw) {
    if (required) fail(`${name} is missing`);
    return null;
  }
  try { return JSON.parse(raw); } catch { fail(`${name} is not valid JSON`); }
}
try {
  const aggregate = parse('TF_MVP_CYCLE_AGGREGATE_JSON');
  if (!aggregate || typeof aggregate !== 'object' || Array.isArray(aggregate)) {
    throw new Error('cycle-aggregate did not return a JSON object');
  }
  if (!Number.isInteger(Number(aggregate.cycle)) || Number(aggregate.cycle) < 1) {
    throw new Error('cycle-aggregate returned an invalid cycle number');
  }
  if (typeof aggregate.done !== 'boolean') {
    throw new Error('cycle-aggregate returned no boolean done status');
  }
  const fix = parse('TF_MVP_FIX_JSON', false);
  console.log(JSON.stringify({
    cycle: String(Number(aggregate.cycle) + 1),
    done: aggregate.done === true,
    blockers: Array.isArray(aggregate.blockers) ? aggregate.blockers : [],
    needsAttention: aggregate.needsAttention || null,
    reviewedDir: aggregate.reviewedDir,
    blockersFile: aggregate.blockersFile,
    fixSummary: fix?.summary || '',
  }));
} catch (e) {
  fail(e.message);
}
