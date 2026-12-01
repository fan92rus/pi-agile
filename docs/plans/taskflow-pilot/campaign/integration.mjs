// Runs the integration suite ONCE, after every leaf is merged, in the base repo.
//
// Why here: the RPC tests spawn real pi processes and live campaigns. Inside a leaf gate they are
// slow (30-50 s each) and fragile — measured 2026-12-01, three leaves died at gates and one at the
// merge gate with "No API key found for openai-codex" or with a nested fixture leaf reporting
// "missing", while each test passes standalone. A gate that fails for reasons outside the leaf's
// control teaches the operator to ignore red, which is worse than a narrower gate.
//
// The split is deliberate: leaves prove the unit suite (fast, deterministic), the merge proves it
// again on the merged tree, and integration runs here — once, on the finished result, with the
// leaves already merged. It never fails the campaign: the outcome is recorded and the campaign
// report surfaces it, because "all leaves merged but integration is red" is information, not a
// reason to throw away completed work.

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { withLock } from '../../mvp/scripts/merge-lock.mjs';
import { parseCommand } from '../../mvp/scripts/lib/test-command.mjs';
import { suiteEnv } from '../../mvp/scripts/lib/suite-env.mjs';

const repo = process.argv[2] || process.cwd();
const command = process.env.TF_MVP_INTEGRATION_COMMAND || 'npm run test:integration';
const lock = process.env.TF_MVP_TEST_LOCK || join(os.tmpdir(), 'pi-agile-test-suite.lock');
const waitMs = Number(process.env.TF_MVP_TEST_LOCK_WAIT_MS || 1_800_000);
const ownerEnv = 'TF_MVP_TEST_LOCK_OWNER';
const record = join(repo, '.pi', 'taskflows', 'results', 'campaign-integration.json');

function write(payload) {
  mkdirSync(dirname(record), { recursive: true });
  writeFileSync(record, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

const { executable, args, useShell } = parseCommand(command);

const runSuite = () => {
  const env = suiteEnv(process.env);
  const started = Date.now();
  const result = spawnSync(executable, argv.slice(1), {
    cwd: repo, encoding: 'utf8', shell: useShell, windowsHide: true, timeout: 1_500_000, env,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const failed = output.split(/\r?\n/).filter((line) => /^not ok /.test(line)).slice(0, 20);
  write({
    ok: result.status === 0,
    command,
    exitCode: result.status,
    durationMs: Date.now() - started,
    failedTests: failed,
    tail: output.split(/\r?\n/).slice(-40).join('\n'),
  });
  console.log(`campaign-integration: ${result.status === 0 ? 'ok' : `FAILED (exit ${result.status})`} in ${Math.round((Date.now() - started) / 1000)}s`);
  for (const line of failed) console.log(`  ${line}`);
};

if (!argv.length) {
  write({ ok: false, command, exitCode: null, failedTests: [], tail: 'integration command is empty' });
  console.log('campaign-integration: no command, nothing ran');
  process.exit(0);
}

await withLock(lock, runSuite, { waitMs, ownerEnv });

// Never fail the campaign: see the header.
process.exit(0);
