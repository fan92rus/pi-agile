// Epic-campaign landing phase: merge the epic branch into master under the master merge lock, once
// per epic (owner decision 2026-12-12, D5). Belt-and-braces red-evidence guard: refuses when any
// exported leaf gate artifact for THIS run carries status != ok/skipped. A failed leaf normally
// never reaches here at all — epic-land has no join:'any', so a failed leaf flow skips it; the
// guard exists for artifacts that exist while the phase still runs. Absent evidence logs a warning
// instead of blocking (absence means an export failure, stalling the landing on it is worse).
// A tasks-mode launch never reaches this phase (campaign.ts only emits it for an epic launch).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { restoreOperatorWip, stashOperatorWip } from './merge.mjs';
import { releaseWorkspace } from './preflight.mjs';
import { withLock, parseLockWaitMs } from './merge-lock.mjs';

const GIT_TIMEOUT_MS = 30_000;
const MERGE_TIMEOUT_MS = 120_000;
// audit r10 A-F3 (work-review blocker): epic-land is a campaign-launched phase that acquires the
// master merge lock, so its wait budget is the campaign-bound per-call value; the campaign binds
// TF_MVP_TEST_LOCK_WAIT_MS (CAMPAIGN_LOCK_WAIT_MS = 30-min phase-cap hold). Unset keeps this
// gate-class floor instead of the 5-minute shared default — same pattern as post-merge-gate.mjs;
// merge-lock.mjs defaults stay unchanged for other callers.
const EPIC_LAND_LOCK_WAIT_MS = 1_800_000;

function run(args, cwd, timeoutMs = GIT_TIMEOUT_MS) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: timeoutMs });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git exited ${r.status}`).trim());
  return r.stdout.trim();
}
function runAllow(args, cwd, timeoutMs = GIT_TIMEOUT_MS) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: timeoutMs });
  if (r.error) throw r.error;
  return r;
}

// Leaf-gate evidence guard: cleanup exports <taskId>.<runId>.post-merge-gate.json into the repo's
// results dir. Only artifacts of THIS run count; a red status refuses the landing by name.
function collectRedLeaves(repo, runId) {
  const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
  if (!existsSync(resultsDir)) return { red: [], scanned: 0 };
  const red = [];
  let scanned = 0;
  for (const name of readdirSync(resultsDir)) {
    if (!name.endsWith('.post-merge-gate.json')) continue;
    if (runId && !name.includes(`.${runId}.`)) continue;
    scanned += 1;
    try {
      const data = JSON.parse(readFileSync(path.join(resultsDir, name), 'utf8'));
      if (data.status !== 'ok' && data.status !== 'skipped') red.push(`${name} (status=${data.status ?? 'unknown'})`);
    } catch (error) {
      red.push(`${name} (unreadable: ${error.message})`);
    }
  }
  return { red, scanned };
}

try {
  const [repo, epicBranch] = process.argv.slice(2);
  const taskId = process.env.TF_MVP_TASK_ID || 'epic';
  const runId = process.env.TF_MVP_RUN_ID || '';
  const masterLock = process.env.TF_MVP_MERGE_LOCK;
  if (!repo || !epicBranch) throw new Error('usage: epic-land.mjs <repo> <epicBranch>');
  if (!masterLock) throw new Error('TF_MVP_MERGE_LOCK is required for the epic landing');
  await withLock(masterLock, () => {
    const baseBranch = run(['branch', '--show-current'], repo);
    if (baseBranch !== 'master' && baseBranch !== 'main') {
      throw new Error(`epic-land: base repo is on ${baseBranch}, expected master/main`);
    }
    const evidence = collectRedLeaves(repo, runId);
    if (evidence.scanned === 0) {
      // se8c remainder N1 + owner 2026-12-16: absence of leaf gate evidence is EXPECTED now that
      // post-merge-gate is disabled in the def — it is neither an export failure nor a green-run
      // claim. Warn loudly by name (results dir, artifact pattern, run id) but still land: stalling
      // the epic landing on absent optional evidence is worse.
      const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
      const pattern = runId ? `*.${runId}.post-merge-gate.json` : '*.post-merge-gate.json';
      console.error(`EPIC LAND WARNING: no leaf gate evidence exported for run ${runId || '(unset)'}; proceeding without the red-leaf guard. Scanned ${resultsDir} for ${pattern} — absence is expected with post-merge-gate disabled in the def (owner 2026-12-16), so the landing is NOT stalled on it`);
    }
    if (evidence.red.length) throw new Error(`epic-land: refusing to land red leaf evidence: ${evidence.red.join(', ')}`);
    // Operator WIP window around the landing merge, same containment as focus-merge: incidental
    // local dirt must not kill the single epic landing.
    const operatorWip = stashOperatorWip(repo, epicBranch);
    let popError = '';
    try {
      const merged = runAllow(['merge', '--no-edit', '--no-ff', epicBranch], repo, MERGE_TIMEOUT_MS);
      if (merged.status !== 0) {
        const conflicts = runAllow(['diff', '--name-only', '--diff-filter=U'], repo).stdout.split(/\r?\n/).filter(Boolean);
        runAllow(['merge', '--abort'], repo);
        if (conflicts.length) throw new Error(`epic-land: unresolved conflict in ${conflicts.join(', ')}; master unchanged, issues stay open`);
        throw new Error((merged.stderr || merged.stdout || `git merge exited ${merged.status}`).trim());
      }
    } finally {
      popError = restoreOperatorWip(repo, operatorWip.stashed, operatorWip.wip);
    }
    if (popError) console.error(`EPIC LAND: operator WIP conflicts with the merged files; it remains in git stash — recover with: git -C ${repo} stash pop`);
    const sha = run(['rev-parse', 'HEAD'], repo);
    console.log(`EPIC LAND OK ${sha} epic=${epicBranch} task=${taskId}`);
  }, { waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, EPIC_LAND_LOCK_WAIT_MS) });

  // The epic worktree is dead weight after landing: the epic branch is merged into
  // master, so keep no registration behind (leaf cleanup releases its worktree the
  // same way; a stale epic worktree breaks later prepares and the RPC fixture
  // invariant "only the base worktree remains"). Release failure never fails the
  // landing - the merge already landed - it is logged instead.
  const wtList = runAllow(['worktree', 'list', '--porcelain'], repo);
  const block = (wtList.stdout || '').split(/\r?\n\r?\n/).filter(Boolean)
    .find((candidate) => candidate.split(/\r?\n/).some((line) => line === `branch refs/heads/${epicBranch}`));
  if (block) {
    const worktree = block.split(/\r?\n/)[0].replace(/^worktree /, '');
    try {
      releaseWorkspace({ repo, worktree, branch: epicBranch });
      console.log(`EPIC LAND: released epic worktree ${worktree}`);
    } catch (error) {
      console.error(`EPIC LAND: epic worktree release failed (${error.message}); left in place`);
    }
  }
} catch (e) { console.error(`EPIC LAND FAIL: ${e.message}`); process.exit(1); }
