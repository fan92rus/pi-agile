import process from 'node:process';
import { normalizeAggregate, normalizeFix } from './lib/cycle-contract.mjs';

const fail = (m) => { console.error(`CYCLE RESULT FAIL: ${m}`); process.exit(1); };

try {
  const rawAggregate = process.env.TF_MVP_CYCLE_AGGREGATE_JSON;
  if (!rawAggregate) fail('TF_MVP_CYCLE_AGGREGATE_JSON is missing');
  const aggregate = normalizeAggregate(rawAggregate);
  const rawFix = process.env.TF_MVP_FIX_JSON;
  const fix = rawFix ? normalizeFix(rawFix) : normalizeFix(null);
  console.log(JSON.stringify({
    cycle: String(aggregate.cycle + 1),
    done: aggregate.done,
    blockers: aggregate.blockers,
    needsAttention: aggregate.needsAttention,
    reviewedDir: aggregate.reviewedDir,
    blockersFile: aggregate.blockersFile,
    fixSummary: fix.summary,
  }));
} catch (e) {
  fail(e.message);
}
