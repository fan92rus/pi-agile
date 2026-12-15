// The pre-merge gate of agile-focus-worktree (change worktree-gate-before-merge): the launch-bound
// full gate command, executed in the leaf worktree AFTER the focus stage and BEFORE the merge
// decision, so a red suite is discovered before any merge activity instead of by the post-merge
// gate on master. The phase is non-optional: a failure here aborts the run, and the def's onFail
// hook keeps the worktree plus this log for diagnosis.
//
// The command, the environment and the timeout rule are the post-merge gate's, not a second copy:
// TF_MVP_GATE_COMMAND executes verbatim through lib/test-command.mjs parseCommand and
// lib/suite-env.mjs suiteEnv (the same parser the merge test() uses, and the same rule that keeps
// the leaf's TF_MVP_*/TASKFLOW_*/PI_TASKFLOW_* identity and the node test-runner markers out of a
// nested suite). post-merge-gate.mjs stays the authoritative post-merge check on the merged SHA.
//
// Artifacts land beside the other leaf run artifacts: <worktree>/.taskflow-mvp/worktree-gate.log
// (full command output, written even on a red gate) and worktree-gate.json (status, exit code,
// parsed TAP counts and the failing test names). The report phase reads that directory from
// TF_MVP_WORKTREE_CWD and runs before cleanup, so the artifact stays readable.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseCommand } from './lib/test-command.mjs';
import { suiteEnv } from './lib/suite-env.mjs';

// Same cap and same override as post-merge-gate.mjs: the def's phase timeout sits above it, so a
// slow-but-healthy suite is never killed by the engine before the gate can record its own result.
const GATE_TIMEOUT_MS = Number(process.env.TF_MVP_GATE_TIMEOUT_MS) > 0 ? Number(process.env.TF_MVP_GATE_TIMEOUT_MS) : 1_500_000;
// The failure line is a decision input for the merge agent, not a dump: names are capped there.
const FAILURE_NAME_CAP = 10;

const slash = (value) => String(value).replaceAll('\\', '/');

/** TAP summary lines (`# tests 3`, `# pass 2`, ...): the shape `node --test` prints non-interactively. */
function parseCounts(output) {
  const counts = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^#\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/i.exec(line);
    if (match) counts[match[1].toLowerCase()] = Number(match[2]);
  }
  return counts;
}

/** Every red name, de-duplicated and sorted — the same TAP parse post-merge-gate.mjs performs. */
function parseFailingNames(output) {
  return [...new Set(output.split(/\r?\n/)
    .filter((line) => /^not ok /.test(line))
    .map((line) => /^not ok\s+\d+\s+-\s+(.+)$/.exec(line)?.[1].trim())
    .filter(Boolean))].sort();
}

try {
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  const gateCommand = process.env.TF_MVP_GATE_COMMAND;
  if (!worktree || !worktree.trim()) throw new Error('TF_MVP_WORKTREE_CWD is required');
  // Fail-safe precedent (post-merge-gate.mjs): a missing binding is a phase failure, never a
  // silent pass — a leaf that skipped its gate would merge on an unverified tree.
  if (!gateCommand || !gateCommand.trim()) throw new Error('TF_MVP_GATE_COMMAND is required');
  const gateCwd = resolve(process.cwd());
  // The whole point of this phase is that the gate sees the LEAF tree. Running it in the base repo
  // would test unmerged code — the false green the post-merge gate already refuses for the reverse
  // reason — so the cwd is verified instead of assumed.
  if (resolve(worktree) !== gateCwd) {
    throw new Error(`the pre-merge gate must run in the leaf worktree (${worktree}); got ${gateCwd}`);
  }
  const parsed = parseCommand(gateCommand);
  // A command starting with `cd <dir> && ...` has no spawnable executable ('cd' is a shell
  // builtin), so it runs through the shell — the same rule post-merge-gate.mjs applies.
  const useShell = parsed.useShell || parsed.executable === 'cd';
  const artifactDir = join(gateCwd, '.taskflow-mvp');
  const logFile = join(artifactDir, 'worktree-gate.log');
  const result = spawnSync(parsed.executable, parsed.args, {
    cwd: gateCwd, encoding: 'utf8', shell: useShell, windowsHide: true,
    env: suiteEnv(process.env), timeout: GATE_TIMEOUT_MS,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  // The log is written before any decision: a red gate is diagnosed from this file, and a spawn
  // failure must not lose the partial output either.
  try {
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(logFile, output, 'utf8');
  } catch { /* diagnostics must never mask the real result */ }
  const counts = parseCounts(output);
  const failingNames = parseFailingNames(output);
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const summary = `tests ${counts.tests ?? '?'} pass ${counts.pass ?? '?'} fail ${counts.fail ?? '?'}`;
  const detail = failingNames.length
    ? `; failing: ${failingNames.slice(0, FAILURE_NAME_CAP).join(', ')}${failingNames.length > FAILURE_NAME_CAP ? ` (+${failingNames.length - FAILURE_NAME_CAP} more)` : ''}`
    : '';
  const record = {
    ...(/^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {}),
    status: result.status === 0 ? 'ok' : 'failed',
    exitCode: result.status,
    command: gateCommand.trim(),
    cwd: gateCwd,
    logPath: logFile,
    ...counts,
    failingTests: failingNames,
  };
  try {
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(join(artifactDir, 'worktree-gate.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  } catch { /* a red gate must still fail on the gate result, not on the artifact write */ }
  if (result.error) throw new Error(`the gate command could not run: ${result.error.message}; log: ${slash(logFile)}`);
  if (result.status !== 0) {
    throw new Error(`gate command failed (${result.status}): ${summary}${detail}; log: ${slash(logFile)}`);
  }
  console.log(`WORKTREE GATE OK ${summary}${detail ? ` [${failingNames.length} red name(s)]` : ''} log: ${slash(logFile)}`);
} catch (e) { console.error(`WORKTREE GATE FAIL: ${e.message}`); process.exit(1); }