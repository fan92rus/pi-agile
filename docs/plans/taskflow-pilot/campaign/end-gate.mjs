// Campaign-end blocking gate (OpenSpec change-based-test-gate, task 3.4; owner decision 2026-12-18).
//
// Opt-in: TF_MVP_END_GATE=1 enables it. Off by default because not every project this engine
// campaigns has change-based selection implemented — a project without scripts/run-gate.mjs
// gets an explicit skip, never a module-not-found crash. When on, it spawns the repo's wrapper
// in --end-gate mode (full gate file set on the merged tree) and propagates its exit code, so a
// red gate fails the campaign. Enabling conditions are documented in docs/CAMPAIGN.md and the
// AGENTS.md pipeline table.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = process.argv[2] ?? process.cwd();
if (process.env.TF_MVP_END_GATE !== '1') {
  console.log('[end-gate] skipped: TF_MVP_END_GATE unset (campaign-end gate is opt-in)');
  process.exit(0);
}
const wrapper = path.join(repo, 'scripts', 'run-gate.mjs');
if (!fs.existsSync(wrapper)) {
  console.log(`[end-gate] skipped: ${wrapper} not present (project has no change-based selector)`);
  process.exit(0);
}
const run = spawnSync(process.execPath, [wrapper, '--end-gate'], {
  cwd: repo, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 1_400_000,
});
if (run.stdout) process.stdout.write(run.stdout);
if (run.stderr) process.stderr.write(run.stderr);
process.exit(run.status ?? 1);