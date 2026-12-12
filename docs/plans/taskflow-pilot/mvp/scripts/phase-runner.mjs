// Small adapter so Taskflow script phases can set TF_MVP_* env without a shell.
// Usage: node phase-runner.mjs <phase> KEY=value [KEY=value ...]
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLock, parseLockWaitMs, WAIT_MS } from './merge-lock.mjs';

const [phase, ...pairs] = process.argv.slice(2);
if (!phase) {
  console.error('phase-runner: missing phase name');
  process.exit(2);
}
for (const pair of pairs) {
  const idx = pair.indexOf('=');
  // Positional args (e.g. gates mode=full) stay in process.argv and are
  // intentionally skipped here.
  if (idx <= 0) continue;
  process.env[pair.slice(0, idx)] = pair.slice(idx + 1);
}
// Owner decision 2026-12-09 (agile-focus-worktree group 3): a detached control session exposes its
// run id as TASKFLOW_DETACHED_CONTROL_RUN_ID; bind it as TF_MVP_RUN_ID so tail artifacts are
// run-scoped. An explicit TF_MVP_RUN_ID (def binding, caller pair or the failure hook's
// unknown-run) always wins; non-detached calls keep the scripts' unknown-run/legacy fallback.
if (!process.env.TF_MVP_RUN_ID && process.env.TASKFLOW_DETACHED_CONTROL_RUN_ID) {
  process.env.TF_MVP_RUN_ID = process.env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
}
const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(here, `${phase}.mjs`);
// Make the imported script see the same argv layout as a direct `node <script>` call.
process.argv.splice(1, 2, scriptPath);
// merge-queue-gates: br-owner is not a locked phase — br serializes its own writes with its storage
// write-lock, and the phase's read-only git shape checks need no repository merge lock. The def's
// TF_MVP_MERGE_LOCK binding on br-owner stays for saved-def byte-stability but is inert here.
// parallel-10way: the locked set is unchanged. An earlier revision tried to extract `preflight` and
// `merge-gate`, but both are phases of the legacy `mvp/flow.json` flow, invoked via phase-runner with
// `TF_MVP_MERGE_LOCK` set, so they are locked phases. Legacy `preflight` (main() in preflight.mjs) also
// calls normalizeAfterBrWrite, which commits .beads in the base repo — it mutates main, so it must stay
// locked regardless. The agile-focus-worktree flow does not invoke either; its worktree phase runs
// `workspace-prepare` (prepare lock, not merge lock), already outside BASE_REPO_PHASES.
const BASE_REPO_PHASES = new Set(['preflight', 'merge-gate', 'merge', 'focus-merge', 'post-merge-gate', 'br-export', 'cleanup']);
const runPhase = () => import(pathToFileURL(scriptPath).href);
if (BASE_REPO_PHASES.has(phase) && process.env.TF_MVP_MERGE_LOCK) {
  // parallel-10way: the lock-wait budget is configurable via TF_MVP_TEST_LOCK_WAIT_MS (additive —
  // unset keeps the 5-minute WAIT_MS default, so direct callers and tests are unchanged).
  await withLock(process.env.TF_MVP_MERGE_LOCK, runPhase, { waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, WAIT_MS) });
} else {
  await runPhase();
}
