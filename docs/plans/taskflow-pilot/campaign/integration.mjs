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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { withLock, parseLockWaitMs } from '../mvp/scripts/merge-lock.mjs';
import { parseCommand } from '../mvp/scripts/lib/test-command.mjs';
import { suiteEnv } from '../mvp/scripts/lib/suite-env.mjs';

const [repoArg, ...pairs] = process.argv.slice(2);
const repo = repoArg || process.cwd();
// Script phases cannot set env without a shell; leaf phases use phase-runner.mjs, but this
// campaign-level phase runs the script directly. Accept the same KEY=value convention as an
// argument so the report can match the artifact to this run (observed: a green integration
// phase written as runId 'legacy' was reported as 'phase did not complete successfully').
const pairRunId = pairs.find((pair) => pair.startsWith('TF_MVP_RUN_ID='))?.slice('TF_MVP_RUN_ID='.length);
const runId = process.env.TF_MVP_RUN_ID || pairRunId || 'legacy';
const record = join(repo, '.pi', 'taskflows', 'results', 'campaign-integration.json');
const lock = process.env.TF_MVP_TEST_LOCK || join(os.tmpdir(), 'pi-agile-test-suite.lock');
let waitMs;
try {
  waitMs = parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, 1_800_000);
} catch (error) {
  console.error(`INTEGRATION FAIL: ${error.message}`);
  process.exit(1);
}

function write(payload) {
  mkdirSync(dirname(record), { recursive: true });
  writeFileSync(record, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

// The default command is opt-in. A repo (or a sandbox) without a `test:integration` script must not
// run something that merely looks like integration: an early version spawned pi-agile's own RPC
// suite inside a fixture campaign, which launched a nested campaign that outlived the outer stop.
function declaresIntegrationScript(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return typeof pkg?.scripts?.['test:integration'] === 'string';
  } catch {
    return false;
  }
}

const command = process.env.TF_MVP_INTEGRATION_COMMAND
  || (declaresIntegrationScript(repo) ? 'npm run test:integration' : '');

if (!command) {
  write({ runId, ok: true, skipped: true, command: null, exitCode: null, failedTests: [], tail: 'no test:integration script in this repo: nothing to run' });
  console.log('campaign-integration: skipped (no test:integration script in this repo)');
  process.exit(0);
}

const { executable, args, useShell } = parseCommand(command);

const runSuite = () => {
  const started = Date.now();
  const result = spawnSync(executable, args, {
    cwd: repo,
    encoding: 'utf8',
    shell: useShell,
    windowsHide: true,
    timeout: 1_500_000,
    env: suiteEnv(process.env),
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const failed = output.split(/\r?\n/).filter((line) => /^not ok /.test(line)).slice(0, 20);
  write({
    runId,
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

await withLock(lock, runSuite, { waitMs, ownerEnv: 'TF_MVP_TEST_LOCK_OWNER' });

// Never fail the campaign: see the header.
process.exit(0);
