// Campaign-end blocking gate (OpenSpec change-based-test-gate, task 3.4; owner decision 2026-12-18).
//
// Opt-in through the agile_run option endGate (owner follow-up 2026-12-18: an option, not a bare
// env variable): the campaign phase carries the --end-gate argv flag, and ONLY that flag enables
// this phase script. The env TF_MVP_END_GATE=1 is deliberately ignored here: a stray export in an
// operator's shell must not silently arm the end gate for campaigns launched without the option.
// The env channel lives in the wrapper itself (scripts/run-gate.mjs --end-gate) for manual runs
// outside a campaign. Off by default because not every project this engine campaigns has
// change-based selection implemented — a project without scripts/run-gate.mjs gets an explicit
// skip, never a module-not-found crash. When on, it spawns the repo's wrapper in --end-gate mode
// (full gate file set on the merged tree) and propagates its exit code, so a red gate fails the
// campaign. Enabling conditions are documented in docs/CAMPAIGN.md and the AGENTS.md pipeline table.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = process.argv[2] ?? process.cwd();
const enabled = process.argv.includes('--end-gate');
if (!enabled) {
  console.log('[end-gate] skipped: not enabled (campaign phase carries no --end-gate flag; launch with agile_run option endGate:true, or run scripts/run-gate.mjs --end-gate manually)');
  process.exit(0);
}
const wrapper = path.join(repo, 'scripts', 'run-gate.mjs');
if (!fs.existsSync(wrapper)) {
  console.log(`[end-gate] skipped: ${wrapper} not present (project has no change-based selector)`);
  process.exit(0);
}
const run = spawnSync(process.execPath, [wrapper, '--end-gate'], {
  cwd: repo, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 1_400_000,
  // The wrapper's own contract is env-based (manual channel); the argv channel above must reach it.
  env: { ...process.env, TF_MVP_END_GATE: '1' },
});
if (run.stdout) process.stdout.write(run.stdout);
if (run.stderr) process.stderr.write(run.stderr);
process.exit(run.status ?? 1);