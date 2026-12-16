// The SHA-bound post-merge gate of agile-focus-worktree group 3: rerun the full gate on the exact
// merged master SHA under the same repository merge lock phase-runner wraps around this phase.
// The gate runs at repoCwd on the verified commit — never in the worktree, which is still on the
// leaf branch. TF_MVP_GATE_COMMAND executes verbatim through parseCommand + suiteEnv, the same
// rule merge.mjs's test() uses. merge-queue-gates: the full gate runs exactly once per moved-main —
// a merge that did not move main (handoff SHA == prepare-time base SHA) skips the gate with a
// status:"skipped" artifact; moved-main runs serialize on a gate lock separate from the merge lock
// and retry the gate-command spawn up to GATE_MAX_ATTEMPTS times.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseCommand } from './lib/test-command.mjs';
import { suiteEnv } from './lib/suite-env.mjs';
import { withLock, parseLockWaitMs } from './merge-lock.mjs';

// merge-queue-gates (design Decision 4): a named cap, no env override — 1 initial attempt + 2
// retries of the gate-command spawn; precondition failures above fail without retry.
const GATE_MAX_ATTEMPTS = 3;

// Bounded git calls (script-audit MED): the gate phase holds its own lock; a hung git must not
// pin it until the engine script cap.
const GIT_TIMEOUT_MS = 30_000;
function runAllow(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (r.error) throw r.error;
  return r;
}
const GATE_TIMEOUT_MS = Number(process.env.TF_MVP_GATE_TIMEOUT_MS) > 0 ? Number(process.env.TF_MVP_GATE_TIMEOUT_MS) : 1_500_000;
// audit r10 A-F3: the gate lock serializes sibling post-merge gates; one moving-main gate holds
// it for up to the 30-minute phase cap (GATE_TIMEOUT_MS 25 min x up to GATE_MAX_ATTEMPTS spawns,
// engine-killed at the cap), so a waiter needs at least that budget. The 5-minute shared default
// times a healthy sibling out (run mxpar9ze). The campaign binds the same raised budget per call
// through TF_MVP_TEST_LOCK_WAIT_MS; unset keeps this gate-specific floor (integration.mjs pattern).
const GATE_LOCK_WAIT_MS = 1_800_000;
function run(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git exited ${r.status}`).trim());
  return r.stdout.trim();
}

try {
  const repo = process.env.TF_MVP_REPO;
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  const gateCommand = process.env.TF_MVP_GATE_COMMAND;
  if (!repo) throw new Error('TF_MVP_REPO is required');
  if (!gateCommand || !gateCommand.trim()) throw new Error('TF_MVP_GATE_COMMAND is required');
  const gateCwd = resolve(process.cwd());
  if (worktree && resolve(worktree) === gateCwd) {
    throw new Error(`the post-merge gate must run on the base repo, not the worktree (${worktree} is still on the leaf branch)`);
  }
  if (resolve(repo) !== gateCwd) {
    throw new Error(`the post-merge gate cwd must be the repository (${repo}); got ${gateCwd}`);
  }
  // baseline-diff-merge-gate: the documented refresh command regenerates .taskflow/gate-baseline.json
  // from one gate-command run at repo root. No merge handoff, no gate lock; a silent red run (no
  // parseable 'not ok' names) refuses instead of overwriting the baseline with an empty set.
  if (process.argv.includes('--refresh-baseline')) {
    const parsed = parseCommand(gateCommand);
    const useShell = parsed.useShell || parsed.executable === 'cd';
    const result = spawnSync(parsed.executable, parsed.args, { cwd: gateCwd, encoding: 'utf8', shell: useShell, windowsHide: true, env: suiteEnv(process.env), timeout: GATE_TIMEOUT_MS });
    if (result.error) throw result.error;
    const names = [...new Set(`${result.stdout || ''}${result.stderr || ''}`.split(/\r?\n/)
      .filter((line) => /^not ok /.test(line))
      .map((line) => /^not ok\s+\d+\s+-\s+(.+)$/.exec(line)?.[1].trim()).filter(Boolean))].sort();
    if (result.status !== 0 && names.length === 0) throw new Error(`refresh refused: gate command exited ${result.status} with no parseable 'not ok' names; baseline left unchanged`);
    const baselineDir = join(gateCwd, '.taskflow');
    mkdirSync(baselineDir, { recursive: true });
    writeFileSync(join(baselineDir, 'gate-baseline.json'), `${JSON.stringify({ failingTests: names }, null, 2)}\n`, 'utf8');
    console.log(`GATE BASELINE REFRESHED: ${names.length} known failure(s) -> ${join(baselineDir, 'gate-baseline.json')}`);
    process.exit(0);
  }
  const handoff = worktree ? join(worktree, '.taskflow-mvp', 'merge-commit.txt') : '';
  if (!handoff || !existsSync(handoff)) throw new Error('merge-commit.txt handoff is missing; the merge phase did not complete');
  const sha = readFileSync(handoff, 'utf8').trim();
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error(`merge-commit.txt does not contain a commit SHA: ${sha || '(empty)'}`);
  // Epic campaigns merge into the epic branch in TF_MVP_MERGE_REPO (dedicated epic worktree);
  // main stays put, so the handoff SHA must be checked there, not in the base repo.
  // Resolve the merge target: the worktree holding the merged tree. Prefer the TF_MVP_MERGE_REPO
  // pointer; fall back to discovering it by handoff SHA (frozen defs that predate the binding).
  const mergeRepoEnv = process.env.TF_MVP_MERGE_REPO;
  let epicPath = mergeRepoEnv && existsSync(mergeRepoEnv) ? resolve(mergeRepoEnv) : '';
  if (!epicPath) {
    const list = spawnSync('git', ['-C', gateCwd, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
    let cur = {};
    for (const line of String(list.stdout || '').split(/\r?\n/)) {
      if (!line.trim()) { if (cur.head === sha) { epicPath = resolve(cur.path); break; } cur = {}; continue; }
      const [key, ...rest] = line.split(' ');
      if (key === 'worktree') cur.path = rest.join(' ');
      if (key === 'HEAD') cur.head = rest.join(' ').trim();
    }
  }
  const headRepo = epicPath && resolve(epicPath) !== gateCwd ? epicPath : gateCwd;
  const head = run(['rev-parse', 'HEAD'], headRepo);
  // M9 (audit r4): strict HEAD equality reds a correctly merged leaf whenever a sibling landed on
  // top between focus-merge and this gate — the phases release the merge lock in between, so no
  // lock choice closes that gap. Verify our handoff is an ANCESTOR of the tip instead: the work
  // landed; anything stacked above it passed its own gate before landing.
  const ancestor = runAllow(['merge-base', '--is-ancestor', sha, 'HEAD'], headRepo);
  if (ancestor.status !== 0) throw new Error(`merge handoff (${sha}) is not an ancestor of merge-target HEAD (${head}); the merged work did not land`);
  // The gate command is repo-relative (campaign.ts validates this at launch), so spawning it with
  // cwd = merge target lands it on the merged tree in both modes — no runtime path rewriting.
  // merge-queue-gates (design Decision 1): the prepare-time base stamp is the only moved-main
  // evidence. Missing or empty base evidence fails safe — the gate runs.
  let baseSha = '';
  try { baseSha = readFileSync(join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim(); } catch { baseSha = ''; }
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};
  const artifactDir = worktree ? join(worktree, '.taskflow-mvp') : join(gateCwd, '.taskflow-mvp');
  if (baseSha && baseSha === sha) {
    // The locked merge did not move main: the tree is exactly the already-gated base. Skip with a
    // durable artifact; the gate command never runs and no lock is taken (design Decision 2).
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(join(artifactDir, 'post-merge-gate.json'), `${JSON.stringify({ ...stamp, status: 'skipped', sha, reason: 'main-not-moved', cwd: gateCwd }, null, 2)}\n`, 'utf8');
    console.log(`POST-MERGE GATE SKIPPED ${sha} (main-not-moved)`);
  } else {
    // Moved main: serialize on a gate lock separate from the repository merge lock, derived from
    // TF_MVP_REPO so no new def binding is needed (design Decision 3). Only the gate-command spawn
    // is retried; the precondition failures above already failed without retry.
    const gateLockWaitMs = parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, GATE_LOCK_WAIT_MS);
    await withLock(join(resolve(repo), '.git', 'tf-agile-focus-worktree-gate.lock'), async () => {
      // Same environment rule as the legacy merge test() and gates (lib/suite-env.mjs): the suite sees
      // an operator's environment, never the leaf's TF_MVP_*/TASKFLOW_* identity.
      const parsed = parseCommand(gateCommand);
      // A gate command starting with `cd <dir> && ...` (campaign.ts embeds the repo root this way)
      // has no spawnable executable: 'cd' is a shell builtin, so it must run through the shell.
      const useShell = parsed.useShell || parsed.executable === 'cd';
      const env = suiteEnv(process.env);
      let log = '';
      let result;
      for (let attempt = 1; attempt <= GATE_MAX_ATTEMPTS; attempt += 1) {
        // Run the gate on the merged tree: headRepo is the merge target (epic worktree in epic mode,
        // base repo otherwise). Running on base master would test unmerged code — a false green.
        result = spawnSync(parsed.executable, parsed.args, { cwd: headRepo, encoding: 'utf8', shell: useShell, windowsHide: true, env, timeout: GATE_TIMEOUT_MS });
        if (result.error) {
          // Keep the partial output of a timed-out/failed attempt in the log before breaking.
          log += `=== post-merge gate attempt ${attempt}/${GATE_MAX_ATTEMPTS} ===\n${result.stdout || ''}${result.stderr || ''}`;
          break; // a spawn failure is not a transient gate red: fail immediately
        }
        log += `=== post-merge gate attempt ${attempt}/${GATE_MAX_ATTEMPTS} ===\n${result.stdout || ''}${result.stderr || ''}`;
        if (result.status === 0) break;
      }
      try {
        mkdirSync(artifactDir, { recursive: true });
        writeFileSync(join(artifactDir, 'post-merge-gate.log'), log, 'utf8');
      } catch { /* diagnostics must never mask the real result */ }
      if (result.error) throw result.error;
      const output = `${result.stdout || ''}${result.stderr || ''}`;
      const logPath = join(artifactDir, 'post-merge-gate.log');
      // baseline-diff-merge-gate: parse EVERY failing name from the TAP lines — the display slice in
      // the error message is capped at 10, the name-set comparison sees all of them.
      const failedLines = output.split(/\r?\n/).filter((line) => /^not ok /.test(line));
      const failingNames = failedLines.map((line) => /^not ok\s+\d+\s+-\s+(.+)$/.exec(line)?.[1].trim()).filter(Boolean);
      // The baseline is repo-root-relative in BOTH modes (epic mode only moves where the command
      // runs, not where the baseline lives). Absent/unreadable/malformed -> strict legacy behavior.
      const baselinePath = join(gateCwd, '.taskflow', 'gate-baseline.json');
      let baseline = null;
      try {
        const parsedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
        if (Array.isArray(parsedBaseline?.failingTests) && parsedBaseline.failingTests.every((name) => typeof name === 'string')) baseline = new Set(parsedBaseline.failingTests);
      } catch { /* keep the strict any-failure behavior */ }
      if (result.status !== 0) {
        // Zero parsed names is a pre-TAP crash: fail like the legacy path even when a baseline exists.
        if (!baseline || failingNames.length === 0) {
          const failed = failedLines.slice(0, 10);
          const detail = failed.length ? `\nfailing tests:\n${failed.join('\n')}` : '';
          throw new Error(`gate command failed (${result.status})${detail}\nlog: ${logPath}`);
        }
        const newFailures = failingNames.filter((name) => !baseline.has(name));
        if (newFailures.length) {
          throw new Error(`gate command failed (${result.status}); new failures not in ${baselinePath}:\n${newFailures.join('\n')}\nlog: ${logPath}`);
        }
      }
      // Pin the verified SHA in the leaf-result artifacts: the report phase reads the run-scoped files.
      mkdirSync(artifactDir, { recursive: true });
      writeFileSync(join(artifactDir, 'post-merge-gate.json'), `${JSON.stringify({ ...stamp, status: 'ok', sha, command: gateCommand.trim(), cwd: gateCwd, knownFailures: failingNames }, null, 2)}\n`, 'utf8');
      console.log(`POST-MERGE GATE OK ${sha}`);
    }, { waitMs: gateLockWaitMs });
  }
} catch (e) { console.error(`POST-MERGE GATE FAIL: ${e.message}`); process.exit(1); }