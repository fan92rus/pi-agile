import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

function jsonEnv(name) {
  const value = process.env[name];
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}
function artifact(path) {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return readFileSync(path, 'utf8').trim(); }
}
function newestRunState(repo, flowName) {
  const dir = join(repo, '.pi', 'taskflows', 'runs', flowName);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!files.length) return null;
  try { return JSON.parse(readFileSync(join(dir, files[0].name), 'utf8')); } catch { return null; }
}
// Run-state lookup for a REAL run id (agile-focus-worktree 4.1): the outer def binds no run-state
// interpolation token (Taskflow interpolates only {args.*}/{steps.*}/{item}), so the binding lives
// here, keyed by the run id itself — never a hardcoded flow name or run id (owner rule). Scans
// <root>/.pi/taskflows/runs/*/<runId>.json across every flow dir, newest first, repository root
// first then the flow project root. The legacy tf-leaf-mvp-<taskId> candidates stay below as the
// fallback, so the inline engine is unchanged.
function runStateByRunId(roots, runId) {
  if (!runId || runId === 'legacy') return null;
  for (const root of roots) {
    const runsDir = join(root, '.pi', 'taskflows', 'runs');
    if (!existsSync(runsDir)) continue;
    const candidates = [];
    for (const flowName of readdirSync(runsDir)) {
      const file = join(runsDir, flowName, `${runId}.json`);
      if (existsSync(file)) candidates.push({ file, mtime: statSync(file).mtimeMs });
    }
    if (!candidates.length) continue;
    candidates.sort((a, b) => b.mtime - a.mtime);
    try { return JSON.parse(readFileSync(candidates[0].file, 'utf8')); } catch { return null; }
  }
  return null;
}
function usageFromRunState(state) {
  const total = { input: 0, output: 0, cacheRead: 0, turns: 0 };
  for (const phase of Object.values(state?.phases || {})) {
    const usage = phase?.usage || {};
    total.input += Number(usage.input) || 0;
    total.output += Number(usage.output) || 0;
    total.cacheRead += Number(usage.cacheRead) || 0;
    total.turns += Number(usage.turns) || 0;
  }
  return total;
}
try {
  const root = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
  const dir = join(root, '.taskflow-mvp');
  const taskId = process.env.TF_MVP_TASK_ID || artifact(join(dir, 'task.json'))?.id || '';
  const repo = process.env.TF_MVP_REPO || root;
  const flowRoot = process.env.TF_MVP_FLOW_PROJECT_ROOT || repo;
  const commit = process.env.TF_MVP_COMMIT || (existsSync(join(dir, 'merge-commit.txt')) ? readFileSync(join(dir, 'merge-commit.txt'), 'utf8').trim() : '');
  const runId = process.env.TF_MVP_RUN_ID || 'legacy';
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error('unsafe TF_MVP_RUN_ID');
  const tailFailure = artifact(join(repo, '.pi', 'taskflows', 'tail-failures', `${taskId}.${runId}.json`));
  // Priority: explicit TF_MVP_FRESH_TOKENS/TF_MVP_CACHE_READ_TOKENS env bindings win (below); a
  // real run id's own run state wins over the legacy candidates; the legacy chain is the fallback.
  const runState = runStateByRunId(repo === flowRoot ? [repo] : [repo, flowRoot], runId);
  const repoUsage = usageFromRunState(newestRunState(repo, `tf-leaf-mvp-${taskId}`));
  const hostUsage = usageFromRunState(newestRunState(flowRoot, `tf-leaf-mvp-${taskId}`));
  const legacyUsage = repoUsage.input || repoUsage.output || repoUsage.cacheRead ? repoUsage : hostUsage;
  const usage = runState ? usageFromRunState(runState) : legacyUsage;
  const worker = artifact(join(dir, 'worker.json'));
  const finalCycle = jsonEnv('TF_MVP_FINAL_CYCLE_JSON');
  const reviewGate = jsonEnv('TF_MVP_REVIEW_GATE_JSON');
  const blockersData = finalCycle || reviewGate || artifact(join(dir, 'blockers-final.json')) || artifact(join(dir, 'blockers.json'));
  const gates = process.env.TF_MVP_GATES_OUTPUT || artifact(join(dir, 'gates.log')) || '';
  const recheck = process.env.TF_MVP_RECHECK_OUTPUT || '';
  const blockers = Array.isArray(blockersData?.blockers) ? blockersData.blockers : [];
  const needsAttentionFromCycle = finalCycle?.needsAttention || null;
  let mergeVerified = false;
  if (commit) {
    // The merge commit lives on the merge target (epic worktree in epic mode), not base HEAD —
    // same resolution as br-owner.mjs; validating against the base repo marked every correctly
    // merged leaf 'failed' (script-audit HIGH, 2026-12-13).
    const mergeTarget = process.env.TF_MVP_MERGE_REPO && existsSync(process.env.TF_MVP_MERGE_REPO) ? process.env.TF_MVP_MERGE_REPO : repo;
    const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const parents = spawnSync('git', ['rev-list', '--parents', '-n', '1', commit], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const identity = spawnSync('git', ['rev-parse', `${commit}^{commit}`], { cwd: mergeTarget, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const owner = artifact(join(dir, 'br-owner.json'));
    mergeVerified = !ancestor.error && ancestor.status === 0
      && !parents.error && parents.status === 0 && parents.stdout.trim().split(/\s+/).length >= 3
      && !identity.error && identity.status === 0 && identity.stdout.trim() === commit
      && owner?.closed === true
      && owner?.commit === commit;
  }
  const status = tailFailure ? 'failed' : mergeVerified ? 'merged' : blockersData?.needsFix ? 'blocked' : 'failed';
  // Operator WIP that the merge could not restore (conflicted stash pop) is surfaced in the leaf
  // result and then in the campaign summary: a retained stash must never be silent.
  const operatorStash = artifact(join(dir, 'operator-stash.json'));
  const resumedFrom = String(process.env.TF_MVP_RESUMED_FROM || '');
  const report = {
    taskId,
    runId,
    ...(/^[A-Za-z0-9._-]+$/.test(resumedFrom) ? { resumedFrom } : {}),
    status,
    commit,
    merged: status === 'merged',
    brClosed: Boolean(artifact(join(dir, 'br-owner.json'))?.closed) && mergeVerified,
    blockers,
    planning: artifact(join(dir, 'planning-result.json')),
    needsAttention: status === 'merged' ? null : (tailFailure?.error || needsAttentionFromCycle || blockers.join('; ') || worker?.error || String(gates || recheck || 'Taskflow did not complete successfully')),
    ...(tailFailure ? { tailFailure } : {}),
    ...(operatorStash ? { operatorStash } : {}),
    freshTokens: Number(process.env.TF_MVP_FRESH_TOKENS || usage.input + usage.output),
    cacheReadTokens: Number(process.env.TF_MVP_CACHE_READ_TOKENS || usage.cacheRead)
  };
  mkdirSync(dir, { recursive: true });
  const output = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(dir, 'result.json'), output, 'utf8');
  // The cleanup phase copies this run-owned source, never the shared file another
  // launch may have rewritten between this report and cleanup (adversarial review 2026-12-04).
  writeFileSync(join(dir, `result.${runId}.json`), output, 'utf8');
  console.log(JSON.stringify(report));
} catch (e) { console.error(`REPORT FAIL: ${e.message}`); process.exit(1); }
