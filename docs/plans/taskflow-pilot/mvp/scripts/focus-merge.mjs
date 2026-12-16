// The locked application phase of agile-focus-worktree group 3: apply the merge agent's recorded
// decisions to master under the repository merge lock (phase-runner wraps this phase in
// withLock(process.env.TF_MVP_MERGE_LOCK, ...)), creating a real --no-ff two-parent merge commit
// and writing the commit handoff the br boundary consumes. Conflict decisions belong to the
// agent: this script imports ONLY the named helper exports from merge.mjs and never uses
// the legacy files-hint or union-conflict policy.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  assertDependencyTreeIntactAfter,
  commitInternal,
  fingerprintDependencyTree,
  restoreBeadsArtifacts,
  restoreOperatorWip,
  stageablePaths,
  stashOperatorWip,
} from './merge.mjs';

// Bounded git calls (script-audit MED): a hung git under the merge lock would cascade into
// sibling leaves' withLock timeouts; preflight caps ordinary git calls at 30 s for the same reason.
const GIT_TIMEOUT_MS = 30_000;
// relampa class-1/3: two environment-level git-spawn failures on this phase (ENOENT, then
// ETIMEDOUT) under parallel campaigns — spawn-level errors are transient; retry with backoff
// instead of killing a leaf whose work and gates are already green.
const SPAWN_RETRY_CODES = new Set(['ETIMEDOUT', 'EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE']);
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function spawnGit(args, cwd) {
  for (let attempt = 0; ; attempt++) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: GIT_TIMEOUT_MS });
    if (!r.error || attempt >= 2 || !SPAWN_RETRY_CODES.has(r.error.code)) return r;
    sleepSync(1000 * (attempt + 1));
  }
}
function run(args, cwd) {
  const r = spawnGit(args, cwd);
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git exited ${r.status}`).trim());
  return r.stdout.trim();
}
function runAllow(args, cwd) {
  const r = spawnGit(args, cwd);
  // N1 (audit r6): keep the legacy error contract — a spawn failure must throw, never return a
  // raw result whose status/stderr callers misread as a git-level conflict.
  if (r.error) throw r.error;
  return r;
}

/**
 * The merge agent's decision artifact. A missing, unparseable or malformed artifact fails the
 * phase BEFORE any mutation: the locked merge never applies an unverifiable decision.
 */
function readDecisions(worktree) {
  // The campaign path passes the merge agent's runtime-persisted verdict via env
  // (TF_MVP_DECISIONS_JSON, interpolated from {steps.merge-agent.json}); that source is
  // deterministic and expect-validated. The model-written file is only a legacy fallback for
  // direct callers and tests that do not bind the env.
  const fromEnv = process.env.TF_MVP_DECISIONS_JSON;
  let parsed;
  if (fromEnv && fromEnv.trim()) {
    try { parsed = JSON.parse(fromEnv); }
    catch (error) { throw new Error(`TF_MVP_DECISIONS_JSON is not valid JSON: ${error.message}`); }
  } else {
    const file = join(worktree, '.taskflow-mvp', 'focus-merge-decisions.json');
    if (!existsSync(file)) throw new Error(`focus-merge-decisions.json is missing at ${file}; the merge agent did not record its decisions`);
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`focus-merge-decisions.json is not valid JSON: ${error.message}`); }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('decisions payload must be a JSON object');
  if (typeof parsed.verdict !== 'string' || !parsed.verdict.trim()) {
    throw new Error(`focus-merge-decisions.json must be the merge agent's returned verdict object with top-level keys verdict, decisions, commit, conflicts, gates, pushed; got top-level keys: ${Object.keys(parsed).join(', ') || '(none)'}`);
  }
  if (!Array.isArray(parsed.decisions)) throw new Error('focus-merge-decisions.json decisions must be an array');
  for (const [index, decision] of parsed.decisions.entries()) {
    if (!decision || typeof decision !== 'object' || Array.isArray(decision)) throw new Error(`focus-merge-decisions.json decisions[${index}] must be an object`);
    if (typeof decision.file !== 'string' || !decision.file.trim()) throw new Error(`focus-merge-decisions.json decisions[${index}].file must be a non-empty string`);
    if (typeof decision.evidence !== 'string' || !decision.evidence.trim()) throw new Error(`focus-merge-decisions.json decisions[${index}].evidence must be a non-empty string`);
  }
  return parsed;
}

/** Bookkeeping never rides into the leaf branch: prepare excludes it, but this filter is
 * deterministic even for a worktree prepared without exclusion markers. */
function isBookkeeping(file) {
  const normalized = file.replaceAll('\\', '/');
  return normalized.startsWith('.taskflow-mvp/') || normalized.startsWith('.pi/agile-focus-blockers/');
}

try {
  const repo = process.env.TF_MVP_REPO;
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  if (!repo || !worktree) throw new Error('TF_MVP_REPO and TF_MVP_WORKTREE_CWD are required');
  // The branch a leaf merges into is the branch it was launched from: for an epic campaign that
  // is the epic branch, checked out in the dedicated epic worktree (TF_MVP_MERGE_REPO); for a
  // tasks-mode or direct launch it is the base repo's current branch (master), so TF_MVP_MERGE_REPO
  // defaults to the base repo and the behavior is unchanged.
  const mergeRepo = process.env.TF_MVP_MERGE_REPO || repo;
  const taskId = process.env.TF_MVP_TASK_ID || 'leaf';
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};
  // 1. The decision artifact first: an invalid shape fails before any mutation.
  const decisions = readDecisions(worktree);
  // B2: a blocked verdict means the merge agent could not resolve its conflicts — refuse the
  // merge instead of landing unreviewed work (there is no engine-level verdict retry for agent
  // phases; this throw IS the refusal channel).
  if (String(decisions.verdict).trim().toLowerCase() === 'blocked') {
    throw new Error('merge-agent reported unresolved conflicts (verdict=blocked); merge refused, decisions retained as evidence');
  }
  // 2. The base SHA: master must still equal the recorded base, else base-moved before any
  // mutation — master untouched, the worktree with its decision artifact retained.
  const baseFile = join(worktree, '.taskflow-mvp', 'base-sha.txt');
  if (!existsSync(baseFile)) throw new Error('base-sha.txt is missing; cannot verify the base');
  const baseSha = readFileSync(baseFile, 'utf8').trim();
  if (!baseSha) throw new Error('saved base SHA is empty');
  const baseBranch = run(['branch', '--show-current'], mergeRepo);
  if (!baseBranch) throw new Error('merge target repo is in detached HEAD state');
  const targetSha = run(['rev-parse', `refs/heads/${baseBranch}`], mergeRepo);
  if (targetSha !== baseSha) {
    // H1 (audit r4): a sibling leaf landing under the lock moved the target between prepare and
    // this merge. Instead of dying on strict equality (which killed every non-first parallel leaf),
    // rebase the leaf branch onto the fresh tip once; on conflict keep the target untouched, record
    // the named artifact for the worker loop, and fail visibly.
    // R8 (owner report b4a-vsd.2): git rebase refuses on a dirty tree — commit the worker's pending
    // changes first instead of dying with REBASE_CONFLICT and losing finished work out of the run.
    // Bookkeeping files (.taskflow-mvp/*) stay untracked: tracking them makes the rebase checkout
    // delete them mid-replay, so the conflict marker below would ENOENT.
    const wipTracked = run(['diff', '--name-only', 'HEAD'], worktree).split(/\r?\n/).filter(Boolean);
    const wipUntracked = run(['ls-files', '--others', '--exclude-standard', '--', '.'], worktree)
      .split(/\r?\n/).filter(Boolean);
    const wipChanged = [...new Set([...wipTracked, ...wipUntracked])].filter((file) => !isBookkeeping(file));
    if (wipChanged.length) {
      // Same deletion-aware staging as the step-3 add below: a `git rm` the worker staged but did
      // not commit is in neither the worktree nor the index, so naming it here dies with
      // "fatal: pathspec ... did not match any files". The index already carries that deletion, so
      // the --cached check below still commits it.
      const wipStageable = stageablePaths({ worktree, paths: wipChanged });
      if (wipStageable.length) run(['add', '--', ...wipStageable], worktree);
      if (runAllow(['diff', '--cached', '--quiet'], worktree).status !== 0) {
        commitInternal(['-m', `taskflow focus: ${taskId} pre-rebase WIP`], worktree, 'pre-rebase WIP commit');
      }
    }
    const rebased = runAllow(['rebase', targetSha], worktree);
    if (rebased.status !== 0) {
      // r7 NIT: write the marker BEFORE the abort — a spawn failure there must not swallow the
      // artifact the worker resolution loop reads.
      try {
        writeFileSync(join(worktree, '.taskflow-mvp', 'rebase-conflict.json'),
          JSON.stringify({ taskId, target: mergeRepo, branch: baseBranch, movedFrom: baseSha, movedTo: targetSha, stderr: String(rebased.stderr || rebased.stdout || '').slice(0, 4000) }, null, 2) + '\n');
      } catch { /* the marker throw below is the primary signal */ }
      runAllow(['rebase', '--abort'], worktree);
      throw new Error(`REBASE_CONFLICT: ${baseBranch} moved ${baseSha.slice(0, 12)} -> ${targetSha.slice(0, 12)} and rebasing the leaf branch onto the fresh tip conflicts; target untouched, rebase-conflict.json written for the worker resolution loop`);
    }
    // Rebased cleanly: continue against the fresh tip. The merge below uses the leaf branch name,
    // so no further state depends on the recorded base.
  }
  // 3. Apply the agent's recorded resolutions inside the worktree ONLY.
  const baseDependencies = fingerprintDependencyTree(mergeRepo);
  const tracked = restoreBeadsArtifacts({ worktree, baseSha });
  const untracked = run(['ls-files', '--others', '--exclude-standard', '--', '.'], worktree).split(/\r?\n/).filter(Boolean);
  const changed = [...new Set([...tracked, ...untracked])].filter((file) => !isBookkeeping(file));
  const leafBranch = run(['branch', '--show-current'], worktree);
  if (!leafBranch) throw new Error('worktree is in detached HEAD state');
  if (changed.length) {
    // Deletion-aware staging: `changed` comes from a diff against the base SHA and can name a file
    // the leaf already deleted, which exists in neither the worktree nor the index and would kill
    // the add with "fatal: pathspec ... did not match any files". The branch merge lands those.
    const stageable = stageablePaths({ worktree, paths: changed });
    if (stageable.length) {
      run(['add', '--', ...stageable], worktree);
      // Only commit when the add actually staged something: already-committed leaf work leaves an
      // empty index, and git's "nothing added to commit but untracked files present" message is not
      // the empty-index case commitInternal tolerates.
      if (runAllow(['diff', '--cached', '--quiet'], worktree).status !== 0) {
        commitInternal(['-m', `taskflow focus: ${taskId} conflict resolutions`], worktree, 'focus resolution commit');
      }
    }
  }
  // 4. The locked merge window: operator WIP is stashed around it (the same helpers the legacy
  // merge uses), then a real --no-ff two-parent merge commit lands on master.
  const { stashed: operatorStash, wip: operatorWip } = stashOperatorWip(mergeRepo, leafBranch);
  let popError = '';
  let sha = '';
  try {
    const merged = runAllow(['merge', '--no-edit', '--no-ff', leafBranch], mergeRepo);
    if (merged.status !== 0) {
      const mergeHead = runAllow(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], mergeRepo);
      if (mergeHead.status === 0) {
        // A hook can kill `git merge` after it has already staged the merge and left MERGE_HEAD
        // (the pi-agile-xa0.5 class): completing with an isolated internal commit is the retry.
        try {
          commitInternal(['--no-edit'], mergeRepo, 'focus merge commit');
        } catch (error) {
          runAllow(['merge', '--abort'], mergeRepo);
          throw error;
        }
      } else {
        // Unreachable while the target equals the recorded base (the leaf contains it), but a
        // conflict here means the decision did not cover the merge: name the files and abort.
        const conflicts = runAllow(['diff', '--name-only', '--diff-filter=U'], mergeRepo).stdout.split(/\r?\n/).filter(Boolean);
        if (conflicts.length) {
          mkdirSync(join(worktree, '.taskflow-mvp'), { recursive: true });
          writeFileSync(join(worktree, '.taskflow-mvp', 'merge-conflict.json'), `${JSON.stringify({ ...stamp, status: 'conflict', files: conflicts, branch: leafBranch }, null, 2)}\n`, 'utf8');
          runAllow(['merge', '--abort'], mergeRepo);
          throw new Error(`unresolved merge conflict in ${conflicts.join(', ')}; the recorded decision did not cover the merge`);
        }
        throw new Error((merged.stderr || merged.stdout || `git merge exited ${merged.status}`).trim());
      }
    }
    sha = run(['rev-parse', 'HEAD'], mergeRepo);
  } finally {
    popError = restoreOperatorWip(mergeRepo, operatorStash, operatorWip);
  }
  if (popError && operatorStash) {
    // Same containment as the legacy merge: the WIP stays in the stash with an explicit pointer.
    try {
      mkdirSync(join(worktree, '.taskflow-mvp'), { recursive: true });
      writeFileSync(join(worktree, '.taskflow-mvp', 'operator-stash.json'), `${JSON.stringify({
        ...stamp,
        status: 'stash-retained',
        reason: popError,
        wip: operatorWip.split(/\r?\n/).filter(Boolean),
        recover: `git -C ${mergeRepo} stash pop  # conflicts: resolve, then git stash drop`,
      }, null, 2)}\n`, 'utf8');
    } catch { /* diagnostics must never mask the merge result */ }
  }
  assertDependencyTreeIntactAfter({ dir: mergeRepo, before: baseDependencies, phase: 'focus-merge' });
  // 5. The commit handoff: post-merge-gate and br-owner read exactly this file.
  mkdirSync(join(worktree, '.taskflow-mvp'), { recursive: true });
  writeFileSync(join(worktree, '.taskflow-mvp', 'merge-commit.txt'), `${sha}\n`, 'utf8');
  if (operatorStash) {
    console.log(`FOCUS MERGE: operator WIP ${popError ? 'RETAINED IN STASH (see .taskflow-mvp/operator-stash.json)' : 'restored from stash'}`);
  }
  console.log(`FOCUS MERGE OK ${sha} verdict=${decisions.verdict} decisions=${decisions.decisions.length}`);
} catch (e) { console.error(`FOCUS MERGE FAIL: ${e.message}`); process.exit(1); }