// The SHA-bound post-merge gate of agile-focus-worktree group 3: rerun the full gate on the exact
// merged master SHA under the same repository merge lock phase-runner wraps around this phase.
// The gate runs at repoCwd on the verified commit — never in the worktree, which is still on the
// leaf branch. TF_MVP_GATE_COMMAND executes verbatim through parseCommand + suiteEnv, the same
// rule merge.mjs's test() uses.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseCommand } from './lib/test-command.mjs';
import { suiteEnv } from './lib/suite-env.mjs';

function run(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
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
  const handoff = worktree ? join(worktree, '.taskflow-mvp', 'merge-commit.txt') : '';
  if (!handoff || !existsSync(handoff)) throw new Error('merge-commit.txt handoff is missing; the merge phase did not complete');
  const sha = readFileSync(handoff, 'utf8').trim();
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error(`merge-commit.txt does not contain a commit SHA: ${sha || '(empty)'}`);
  const head = run(['rev-parse', 'HEAD'], gateCwd);
  if (head !== sha) throw new Error(`HEAD (${head}) differs from the merge handoff (${sha}); the base repo changed under the gate`);
  // Same environment rule as the legacy merge test() and gates (lib/suite-env.mjs): the suite sees
  // an operator's environment, never the leaf's TF_MVP_*/TASKFLOW_* identity.
  const { executable, args, useShell } = parseCommand(gateCommand);
  const env = suiteEnv(process.env);
  const result = spawnSync(executable, args, { cwd: gateCwd, encoding: 'utf8', shell: useShell, windowsHide: true, env });
  const log = `${result.stdout || ''}${result.stderr || ''}`;
  const artifactDir = worktree ? join(worktree, '.taskflow-mvp') : join(gateCwd, '.taskflow-mvp');
  try {
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(join(artifactDir, 'post-merge-gate.log'), log, 'utf8');
  } catch { /* diagnostics must never mask the real result */ }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const failed = log.split(/\r?\n/).filter((line) => /^not ok /.test(line)).slice(0, 10);
    const detail = failed.length ? `\nfailing tests:\n${failed.join('\n')}` : '';
    throw new Error(`gate command failed (${result.status})${detail}\nlog: ${join(artifactDir, 'post-merge-gate.log')}`);
  }
  // Pin the verified SHA in the leaf-result artifacts: the report phase reads the run-scoped files.
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(join(artifactDir, 'post-merge-gate.json'), `${JSON.stringify({ ...stamp, status: 'ok', sha, command: gateCommand.trim(), cwd: gateCwd }, null, 2)}\n`, 'utf8');
  console.log(`POST-MERGE GATE OK ${sha}`);
} catch (e) { console.error(`POST-MERGE GATE FAIL: ${e.message}`); process.exit(1); }