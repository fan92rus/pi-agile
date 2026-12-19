import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
// The workspace boundary (preflight.mjs) owns every git worktree/branch mutation (pi-agile-y0x.1):
// cleanup keeps the result-artifact bookkeeping and delegates the workspace release, so the
// success path and the campaign's fatal-path onFail hook (extensions/pi-agile/campaign.ts) run
// the exact same release code.
import { releaseWorkspace, releasePoolSlot, dependencyTreeEntries, assertDependencyTreeIntact, removePrepareExclusions, spawnGit } from './preflight.mjs';
import { isPoolSlotPath, poolRootFor, isSuccessRetentionReason, markQuarantine } from './workspace-pool.mjs';

const fail = (message) => { console.error(`CLEANUP FAIL: ${message}`); process.exit(1); };

try {
  const repo = process.env.TF_MVP_REPO;
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  const branch = process.env.TF_MVP_BRANCH;
  const taskId = process.env.TF_MVP_TASK_ID || 'leaf';
  const runId = process.env.TF_MVP_RUN_ID || 'legacy';
  if (!repo || !worktree || !branch) throw new Error('TF_MVP_REPO, TF_MVP_WORKTREE_CWD and TF_MVP_BRANCH are required');
  if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(taskId)) throw new Error(`unsafe task id: ${taskId}`);
  if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(runId)) throw new Error(`unsafe run id: ${runId}`);

  const sharedResult = path.join(worktree, '.taskflow-mvp', 'result.json');
  const runResult = path.join(worktree, '.taskflow-mvp', `result.${runId}.json`);
  const result = runId === 'legacy' ? sharedResult : runResult;
  const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
  const copied = path.join(resultsDir, `${taskId}.json`);
  const copiedForRun = path.join(resultsDir, `${taskId}.${runId}.json`);
  if (fs.existsSync(result)) {
    fs.mkdirSync(path.dirname(copied), { recursive: true });
    fs.copyFileSync(result, copied);
    fs.copyFileSync(result, copiedForRun);
    if (!fs.readFileSync(copied).equals(fs.readFileSync(result))) throw new Error('result artifact copy verification failed');
    if (!fs.readFileSync(copiedForRun).equals(fs.readFileSync(result))) throw new Error('run-scoped result artifact copy verification failed');
  } else {
    // A retry after a failed attempt must not inherit the PREVIOUS attempt's merged result:
    // the campaign report reads ${taskId}.json and would exit 0 reporting "merged" for a leaf
    // that never produced a result this run (adversarial review 2026-12-04, real-git
    // fixture). Absent this-run result.json -> the repo-side copy must be absent too.
    if (fs.existsSync(copied)) {
      fs.rmSync(copied);
      console.log(`CLEANUP: result artifact absent; removed stale repo copy (${copied})`);
    } else {
      console.log(`CLEANUP: result artifact absent; skipping copy (${result})`);
    }
    if (fs.existsSync(copiedForRun)) {
      fs.rmSync(copiedForRun);
      console.log(`CLEANUP: result artifact absent; removed stale run-scoped copy (${copiedForRun})`);
    }
  }

  const gatesLog = path.join(worktree, '.taskflow-mvp', 'gates.log');
  const copiedGatesLog = path.join(resultsDir, `${taskId}.gates.log`);
  const copiedGatesLogForRun = path.join(resultsDir, `${taskId}.${runId}.gates.log`);
  if (fs.existsSync(gatesLog)) {
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.copyFileSync(gatesLog, copiedGatesLog);
    fs.copyFileSync(gatesLog, copiedGatesLogForRun);
    if (!fs.readFileSync(copiedGatesLog).equals(fs.readFileSync(gatesLog))) throw new Error('gates log copy verification failed');
    if (!fs.readFileSync(copiedGatesLogForRun).equals(fs.readFileSync(gatesLog))) throw new Error('run-scoped gates log copy verification failed');
  } else {
    for (const destination of [copiedGatesLog, copiedGatesLogForRun]) {
      if (fs.existsSync(destination)) fs.rmSync(destination);
    }
    console.log(`CLEANUP: gates log absent; skipping copy (${gatesLog})`);
  }

  // Evidence artifacts (agile-focus-worktree 4.2): the merge agent's decisions and the conflict
  // artifacts must survive the worktree release. Absent files are skipped with a log line, never
  // fatal — merge-resolution.json is written only by the legacy merge and merge-conflict.json only
  // on the unresolved-conflict path, so their absence is normal. Exported BEFORE exclusion removal
  // and release, so keep mode retains the pointer AND the evidence.
  // post-merge-gate.json is exported so epic-land can refuse a red leaf at landing time.
  // gate-verdict.json is written in-turn by work-review on BOTH outcomes (artifact-first), so a
  // blocked leaf — where the engine latch skips persist-verdict and no result.json exists — still
  // leaves its verdict here for export.
  // worktree-gate.json/.log are the pre-merge gate's status record and full output (worktree-gate.mjs
  // writes both into <worktree>/.taskflow-mvp); se8c remainder N2 exports them so the leaf's gate
  // evidence survives the worktree release, under the same run-scoped names and byte-verification.
  for (const name of ['focus-merge-decisions.json', 'merge-conflict.json', 'merge-resolution.json', 'post-merge-gate.json', 'gate-verdict.json', 'worktree-gate.json', 'worktree-gate.log']) {
    const source = path.join(worktree, '.taskflow-mvp', name);
    if (!fs.existsSync(source)) {
      console.log(`CLEANUP: evidence artifact absent; skipping copy (${source})`);
      continue;
    }
    fs.mkdirSync(resultsDir, { recursive: true });
    const destination = path.join(resultsDir, `${taskId}.${runId}.${name}`);
    fs.copyFileSync(source, destination);
    if (!fs.readFileSync(destination).equals(fs.readFileSync(source))) {
      throw new Error(`evidence artifact copy verification failed: ${name}`);
    }
    console.log(`CLEANUP: evidence artifact exported (${destination})`);
  }

  // Nested-run persistence (relampa BLOCKED-after-green class): the leaf's taskflow state and
  // traces live under <worktree>/.pi/taskflows/runs and die with the released worktree, which made
  // blocked-without-artifacts leaves undiagnosable. Export run-scoped before release; never fatal.
  try {
    const runsSource = path.join(worktree, '.pi', 'taskflows', 'runs');
    if (fs.existsSync(runsSource)) {
      const runsDestination = path.join(resultsDir, `${taskId}.${runId}.runs`);
      fs.rmSync(runsDestination, { recursive: true, force: true });
      fs.cpSync(runsSource, runsDestination, { recursive: true });
      console.log(`CLEANUP: nested run state exported (${runsDestination})`);
    } else {
      console.log(`CLEANUP: nested run state absent; skipping copy (${runsSource})`);
    }
  } catch (e) { console.log(`CLEANUP: nested run export skipped (${e.message})`); }

  // Prepare wrote marker-bounded entries into the common info/exclude. Both the success path and
  // TF_MVP_KEEP_WORKTREE=1 remove ONLY those blocks first; operator lines and other tasks stay.
  // Run-scoped removal (agile-focus-worktree 10.2): with TF_MVP_RUN_ID bound (explicit or the
  // phase-runner derivation from TASKFLOW_DETACHED_CONTROL_RUN_ID) only the exact taskId/runId
  // block goes. Unset — the documented non-detached fallback, where prepare wrote 'unknown-run'
  // while this script reads 'legacy' — keeps today's behavior via the named legacyBlocks option.
  const runIdBound = Boolean(process.env.TF_MVP_RUN_ID);
  removePrepareExclusions({ repo, worktree, taskId, runId, legacyBlocks: !runIdBound, log: (message) => console.log(message) });

  if (process.env.TF_MVP_KEEP_WORKTREE === '1') {
    // Failure containment (agile-focus-worktree 2.3): the retention pointer belongs to cleanup,
    // not to the failing agent. Nothing is released, so the worktree, its branch and the blocker
    // artifacts stay available for inspection after a blocked focus stage.
    // d1pa: preserve pending leaf work on the leaf branch (bookkeeping .taskflow-mvp stays out).
    // Rescue failures are logged, never fatal — containment must not turn into a second failure.
    // The rescue git calls go through the same absolute-binary boundary as every other workspace
    // mutation: a host-spawned PATH can transiently lose git (preflight resolveGitBinary).
    try {
      if (fs.existsSync(path.join(worktree, '.git'))) {
        const status = spawnGit(worktree, ['status', '--porcelain']);
        const pending = (status.status === 0 ? status.stdout : '')
          .split(/\r?\n/).map((line) => line.slice(3)).filter(Boolean)
          .filter((entry) => entry !== '.taskflow-mvp' && !entry.startsWith('.taskflow-mvp/'));
        if (pending.length > 0) {
          const added = spawnGit(worktree, ['add', '-A', '--', '.', ':(exclude).taskflow-mvp']);
          const committed = spawnGit(worktree, ['commit', '-m', `chore(rescue): preserve uncommitted leaf work (${taskId} ${runId})`]);
          console.log(committed.status === 0
            ? `CLEANUP: rescued ${pending.length} pending path(s) onto ${branch}`
            : `CLEANUP: rescue commit failed: ${(committed.stderr || committed.stdout || '').trim()}`);
        } else if (status.status !== 0) {
          console.log('CLEANUP: rescue probe skipped — git status failed');
        }
      }
    } catch (e) { console.log(`CLEANUP: rescue skipped (${e.message})`); }
    fs.mkdirSync(resultsDir, { recursive: true });
    const pointer = path.join(resultsDir, `${taskId}.retained-worktree.json`);
    fs.writeFileSync(pointer, `${JSON.stringify({
      worktree, branch, taskId, runId,
      reason: process.env.TF_MVP_KEEP_REASON || 'focus-failed',
    }, null, 2)}\n`, 'utf8');
    console.log(`CLEANUP: worktree retained at ${worktree}; pointer ${pointer}`);
    // Pool retention quarantine keys on the retention REASON, not the retention flag: a diagnostic
    // retention quarantines the slot (kept for inspection, never leased again until reclaimed);
    // a success retention (integration pending) returns the slot to the pool unquarantined.
    if (isPoolSlotPath(worktree)) {
      const reason = process.env.TF_MVP_KEEP_REASON || 'focus-failed';
      if (isSuccessRetentionReason(reason)) {
        console.log(`POOL: success retention (${reason}); the slot returns to the pool unquarantined`);
      } else {
        markQuarantine(poolRootFor(worktree), path.basename(worktree), `retention:${reason}`);
        console.log(`POOL: slot quarantined (retention reason ${reason}); it will not be leased again until reclaimed`);
      }
    }
  } else {
    if (isPoolSlotPath(worktree)) {
      // Pool release: the slot returns to the pool (tracked reset, branch deleted, directory and
      // declared dependency cache kept) instead of being destroyed. The base-tree guarantee is the
      // same as the destructive path: fingerprint before, re-check after.
      const baseDependencies = dependencyTreeEntries(repo);
      releasePoolSlot({ repo, worktree, branch, taskId });
      assertDependencyTreeIntact({ dir: repo, before: baseDependencies, phase: 'cleanup' });
      console.log(`POOL: slot released at ${worktree}; base dependency tree intact`);
    } else {
      // The boundary releases the workspace: unlink the node_modules junction BEFORE
      // `git worktree remove --force` (a recursive delete walks the link into the base repo's
      // node_modules on Windows), remove the worktree (unlocking a locked one first), prune and
      // delete the branch, tolerating already-absent worktree/branch. Cleanup owns the guarantee
      // that a leaf release never costs the base repository its dependencies: the tree is
      // fingerprinted here and re-checked after release, so any entry a release path still deletes
      // is named instead of showing up later as missing packages in a gate.
      const baseDependencies = dependencyTreeEntries(repo);
      releaseWorkspace({ repo, worktree, branch });
      assertDependencyTreeIntact({ dir: repo, before: baseDependencies, phase: 'cleanup' });
      console.log(`CLEANUP: base dependency tree intact after release (${(baseDependencies ?? []).length} entries)`);
    }
  }
  console.log('CLEANUP OK');
} catch (e) {
  fail(e.message);
}
