import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { delimiter, extname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { hasConflictMarkers, resolveUnionConflicts } from './merge-resolution.mjs';
import { withLock, parseLockWaitMs } from './merge-lock.mjs';
import { classifyChanges, describeChangeSetProblem } from './lib/change-set.mjs';
import { parseCommand } from './lib/test-command.mjs';
import { suiteEnv } from './lib/suite-env.mjs';
import { relativeImportSpecifiers } from './lib/import-specifiers.mjs';
// The workspace boundary owns the dependency-tree rules (pi-agile-1vm.2): the worktree's
// node_modules is a link into the base repository, so the merge window must leave that tree alone.
import { assertDependencyTreeIntact, dependencyTreeEntries } from './preflight.mjs';

const runId = String(process.env.TF_MVP_RUN_ID || '');
const stamp = /^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {};

// Bounded git calls (script-audit r2 LOW): these helpers run under the merge lock in
// focus-merge/epic-land, so a hung git must not pin the lock until siblings' WAIT_MS expires.
const GIT_TIMEOUT_MS = 30_000;
function run(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(gitFailureDetail(r, cwd));
  return r.stdout.trim();
}
function runAllow(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (r.error) throw r.error;
  return r;
}
function test(command, cwd) {
  const { executable, args, useShell } = parseCommand(command);
  // Same environment rule as gates (lib/suite-env.mjs): the suite sees an operator's environment.
  const env = suiteEnv(process.env);
  const r = spawnSync(executable, args, { cwd, encoding: 'utf8', shell: useShell, windowsHide: true, env });
  // A merge-gate failure used to leave no trace: the worktree was removed and the only evidence
  // was "testCommand failed (1)" plus the first lines of the log. Keep the whole thing.
  const log = `${r.stdout || ''}${r.stderr || ''}`;
  try {
    mkdirSync(join(cwd, '.taskflow-mvp'), { recursive: true });
    writeFileSync(join(cwd, '.taskflow-mvp', 'merge-test.log'), log, 'utf8');
  } catch { /* diagnostics must never mask the real failure */ }
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const failed = log.split(/\r?\n/).filter(line => /^not ok /.test(line)).slice(0, 10);
    const detail = failed.length ? `\nfailing tests:\n${failed.join('\n')}` : '';
    throw new Error(`testCommand failed (${r.status})${detail}\nlog: .taskflow-mvp/merge-test.log`);
  }
}

// Build a diagnostic for a failed git command: the child exit code, whether stderr/stdout were
// empty, and whether .git/index.lock is present. A stale zero-byte lock from a killed git process
// blocks index writes and surfaces as "exit 1, empty stderr" (the phnm incident-2 shape, run
// mxh8xk6a) - naming the lock turns that opaque failure into an actionable pointer.
function gitFailureDetail(result, cwd) {
  const detail = `${result.stderr || ''}${result.stdout || ''}`.trim();
  const parts = [`git exited ${result.status}`];
  if (!detail) parts.push('empty stderr and stdout');
  let lockPath = '';
  try { lockPath = runAllow(['rev-parse', '--git-path', 'index.lock'], cwd).stdout.trim(); } catch { lockPath = ''; }
  // rev-parse --git-path returns a cwd-relative path; resolve it against the repo being merged,
  // not process.cwd() (existsSync would otherwise probe the wrong tree).
  const resolvedLock = lockPath ? resolve(cwd, lockPath) : '';
  if (resolvedLock && existsSync(resolvedLock)) {
    parts.push(`${resolvedLock} is present (a stale lock from a killed git process blocks index writes)`);
  }
  if (detail) parts.push(`output: ${detail.split(/\r?\n/)[0]}`);
  return parts.join('; ');
}

// Internal merge commits must not be at the mercy of repository-local git hooks
// (pi-agile-xa0.5, run mx9xvdm9-2b6f45): core.hooksPath pointed at .beads/hooks, whose beads
// pre-commit printed an export line and exited nonzero, so the merge died with a MERGE FAIL
// whose message was only that raw hook output. The explicit br phases own export and close,
// so when a repo-local hook fails we name it and record its exit code, then land the commit
// with --no-verify instead of aborting. Only `pre-commit` is probed: it is the hook named in
// the incident, it takes no arguments, and it is the only --no-verify-suppressible hook whose
// failure can be probed faithfully (`commit-msg` receives the message file as $1, which a
// standalone probe cannot supply — silently skipping message validation would be worse than
// the old hard failure).
const PROBED_HOOKS = ['pre-commit'];
// beads' pre-commit prints this line when it exports issues. `git hook run pre-commit` does not
// set GIT_INDEX_FILE, so a hook whose failure depends on the staged tree can probe green and still
// kill the real commit (pi-agile-eax.7, run mxbgw675-41bb45). Recognising the line in the failed
// commit output is the only reliable signal in that case.
// br prints "Exported N issues and M memories to ..." when memories are configured, so the
// export line from the auu.5 merge (run mxdjkfgq-1d759e) did not match the old issues-only
// pattern and the raw hook output became an opaque MERGE FAIL. Accept the optional memories tail.
const BEADS_EXPORT_OUTPUT = /Exported \d+ issues(?: and \d+ memories)? to .*\.beads[\\/]issues\.jsonl/i;
// git commit --no-verify does not suppress prepare-commit-msg, post-commit or post-merge.
// Internal commits therefore retry with an empty core.hooksPath, which neutralises the whole
// configured hook directory rather than one hook name at a time.
const noHooksDir = mkdtempSync(join(os.tmpdir(), 'tf-mvp-no-hooks-'));

function repoHooksDir(cwd) {
  // --git-path honors core.hooksPath and resolves to the shared hooks dir for worktrees;
  // the value may be cwd-relative, and cwd is always a repo/worktree root here.
  const dir = runAllow(['rev-parse', '--git-path', 'hooks'], cwd).stdout.trim();
  return dir ? resolve(cwd, dir) : null;
}

// Probe the repo-local hooks a failed commit could have died on (`git hook run` needs git
// >= 2.36 and returns the hook's own exit code). Only called after a commit attempt already
// failed, and only for hooks that exist; a healthy hook or an absent `git hook` subcommand
// yields null so the old raw-error path stays in charge.
function failedRepoHook(cwd, first) {
  const dir = repoHooksDir(cwd);
  if (!dir) return null;
  const raw = `${first.stderr || ''}${first.stdout || ''}`;
  for (const name of PROBED_HOOKS) {
    let stats;
    try { stats = statSync(join(dir, name)); } catch { continue; }
    if (!stats.isFile()) continue;
    const probe = spawnSync('git', ['hook', 'run', name], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
    if (probe.error) throw probe.error;
    if (probe.status === 0) continue;
    const output = `${probe.stdout || ''}${probe.stderr || ''}`.trim();
    if (/unknown command|not a git command/i.test(output)) return null;
    return { name, code: probe.status, output };
  }
  if (BEADS_EXPORT_OUTPUT.test(raw) && /\.beads[\\/]hooks/i.test(dir.replace(/\\/g, '/'))) {
    // The probe saw pre-commit green; blame the first existing hook that --no-verify cannot
    // suppress. prepare-commit-msg is the one beads installs and the eax.7/1vm.3 incident used.
    const name = ['prepare-commit-msg', 'commit-msg'].find((hook) => existsSync(join(dir, hook))) ?? 'pre-commit';
    return { name, code: first.status, output: raw.trim() };
  }
  return null;
}

// Commit for the merge pipeline itself. A failing repo-local hook is reported (name, exit
// code, first output line) and skipped via --no-verify; every other failure keeps the old
// behavior: throw with the raw git output.
export function runWithHookIsolation(args, cwd, label, retryArgs = []) {
  const first = runAllow(args, cwd);
  if (first.status === 0) return first;
  const hook = failedRepoHook(cwd, first);
  if (!hook) return first;
  const detail = hook.output ? `: ${hook.output.split(/\r?\n/)[0]}` : '';
  console.error(`MERGE: ${label}: repo-local hook '${hook.name}' exited ${hook.code}${detail}; retrying without repo-local hooks`);
  return runAllow(['-c', `core.hooksPath=${noHooksDir}`, ...args, ...retryArgs], cwd);
}

export function commitInternal(args, cwd, label) {
  const result = runWithHookIsolation(['commit', ...args], cwd, label, ['--no-verify']);
  if (result.status !== 0) {
    const output = (result.stderr || result.stdout || '').trim();
    // A beads hook can rewrite the staged export back to HEAD while it fails. The hookless
    // retry then correctly reports an empty index; that is success for an internal commit,
    // not a merge failure (pi-agile-1vm.4.3, run mxbr70wy-43fe19).
    if (/nothing to commit|no changes added to commit/i.test(output)) {
      console.error(`MERGE: ${label}: no staged changes remained after hook isolation; continuing`);
      return result;
    }
    throw new Error(output || `git commit exited ${result.status}`);
  }
  return result;
}

// === Additive named exports for the locked focus-merge phase (agile-focus-worktree group 3) ===
// focus-merge.mjs imports ONLY these helpers. The legacy body below stays behind the
// direct-run guard, so importing this module never runs the legacy merge.

/** Dependency-tree fingerprint for phases that run git/npm around a linked worktree. */
export function fingerprintDependencyTree(dir) {
  return dependencyTreeEntries(dir);
}

/** Assert the base dependency tree survived a phase that ran git/npm around the worktree link. */
export function assertDependencyTreeIntactAfter({ dir, before, phase }) {
  assertDependencyTreeIntact({ dir, before, phase });
}

/**
 * Restore .beads artifacts in the worktree so br re-exports never block a commit or a rebase.
 * br re-exports .beads/issues.jsonl on every invocation, including the plan phase's reads. That
 * is pipeline side effect, not leaf work: restore it so it never blocks a commit or a rebase
 * (measured 2026-12-01: a leaf died at gates on "forbidden changed file: .beads/issues.jsonl").
 * Returns the tracked change list with .beads/** removed.
 */
export function restoreBeadsArtifacts({ worktree, baseSha }) {
  const trackedRaw = run(['diff', '--name-only', baseSha, '--', '.'], worktree).split(/\r?\n/).filter(Boolean);
  const tracked = trackedRaw.filter((file) => !file.replaceAll('\\', '/').startsWith('.beads/'));
  // full-audit-r8 F10: HEAD-anchored restore — a staged (not committed) br write must not ride
  // into the leaf commit; bare 'checkout --' only resets the index to it.
  if (trackedRaw.length !== tracked.length) runAllow(['checkout', 'HEAD', '--', '.beads/'], worktree);
  return tracked;
}

/**
 * Stash the operator's WIP away for a merge window. Operator WIP is not leaf work: a few
 * uncommitted operator edits used to fail a whole campaign with 'MERGE GATE FAIL: base repo is
 * not clean' (measured 2026-12-02, run mx69lx4x — an hour of leaf work lost to unrelated dirt).
 * The stash is created and popped around the merge window only; if the pop conflicts (the merge
 * touched the same files), the WIP stays in the stash and the operator gets an explicit pointer
 * artifact. Returns { stashed, wip }; wip is the porcelain snapshot taken before the stash.
 */
export function stashOperatorWip(repo, branch) {
  const operatorDirt = run(['status', '--porcelain'], repo).trim();
  if (!operatorDirt) return { stashed: false, wip: '' };
  const stashed = runAllow(['stash', 'push', '--include-untracked', '-m', `taskflow operator WIP before merge of ${branch}`], repo);
  if (stashed.status !== 0) {
    throw new Error(`base repo is dirty and the WIP cannot be stashed: ${gitFailureDetail(stashed, repo)}`);
  }
  const postStashDirt = run(['status', '--porcelain'], repo).trim();
  if (postStashDirt) throw new Error(`stash left the base repo dirty: ${postStashDirt.split('\n').slice(0, 5).join('; ')}`);
  return { stashed: true, wip: operatorDirt };
}

/**
 * Restore the operator's WIP after the merge window, whatever the merge outcome. A conflicted
 * pop keeps the WIP in the stash and resets the tree to the merged state: a conflicted pop leaves
 * UU (unmerged) entries behind, which would poison every later phase running in the base repo.
 * Returns the pop error, or '' when there was no stash or the pop was clean.
 */
export function restoreOperatorWip(repo, stashed, wip) {
  if (!stashed) return '';
  const popped = runAllow(['stash', 'pop'], repo);
  if (popped.status === 0) return '';
  const popError = gitFailureDetail(popped, repo);
  runAllow(['reset', '--mixed', '-q'], repo);
  const cleaned = runAllow(['checkout', '--', '.'], repo);
  const leftDirt = run(['status', '--porcelain'], repo).trim();
  if (cleaned.status === 0 && !leftDirt) {
    console.error(`MERGE: operator WIP conflicts with the merged files; it remains in git stash (${wip.split('\n').filter(Boolean).length} paths)`);
    return popError;
  }
  const error = `stash pop conflicted and the tree could not be cleaned: ${leftDirt.split('\n').slice(0, 5).join('; ')}`;
  console.error(`MERGE: ${error}`);
  return error;
}

// Direct-run guard (group 3): `node merge.mjs` and the phase-runner entry (which splices argv[1]
// to this script's path) run the legacy merge below; importing the module as a library never does.
function isDirectRun() {
  return Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
}
if (isDirectRun()) {
try {
  // Validate the shared suite-lock wait before anything else (audit 2026-12-04, leaf
  // pi-agile-7c6.2): 'abc' used to become a NaN deadline and withLock waited on
  // `Date.now() > NaN` forever, so the merge template killed the window before the
  // operator-stash restore. The shared parser fails here, naming variable and value.
  const suiteWaitMs = parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS);
  const repo = process.env.TF_MVP_REPO;
  const worktree = process.env.TF_MVP_WORKTREE_CWD;
  const branch = process.env.TF_MVP_BRANCH;
  const command = process.env.TF_MVP_TEST_COMMAND || 'npm test';
  if (!repo || !worktree || !branch) throw new Error('TF_MVP_REPO, TF_MVP_WORKTREE_CWD, and TF_MVP_BRANCH are required');
  const baseSha = readFileSync(join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim();
  if (!baseSha) throw new Error('saved base SHA is empty');
  // Fingerprint the base dependency tree before anything runs: the merge window executes the suite
  // through the worktree's link and merges in the base repo, and neither may cost the base
  // repository its dependencies (pi-agile-1vm.2: five unmet packages turned 480 of 524 tests into
  // anonymous ERR_MODULE_NOT_FOUND lines).
  const baseDependencies = dependencyTreeEntries(repo);
  const tracked = restoreBeadsArtifacts({ worktree, baseSha });
  const untracked = run(['ls-files', '--others', '--exclude-standard', '--', '.'], worktree).split(/\r?\n/).filter(Boolean);
  // Same rule the gate enforced before review (lib/change-set.mjs), so a leaf cannot pass the gate
  // and then die at the merge over the same file set. No Files: fence exists any more (pi-agile-ex4o).
  const trackedSet = classifyChanges({ changed: tracked });
  const trackedProblem = describeChangeSetProblem(trackedSet);
  if (trackedProblem) throw new Error(`tracked ${trackedProblem}`);
  const untrackedSet = classifyChanges({ changed: untracked });
  // Untracked leaf bookkeeping (`.taskflow-mvp/*`) is normal — it is simply never added. Only what
  // the merge would actually commit has to obey the rule.
  const changed = [...new Set([...trackedSet.scoped, ...untrackedSet.scoped])];
  const insideWorktree = (target) => {
    const path = relative(worktree, target);
    return path !== '..' && !path.startsWith(`..${sep}`);
  };
  const resolveFile = (target) => {
    const extensions = extname(target) ? [] : ['.js', '.mjs', '.cjs', '.json'];
    const candidates = [target, ...extensions.map((extension) => `${target}${extension}`),
      ...['index.js', 'index.mjs', 'index.cjs', 'index.json'].map((index) => join(target, index))];
    return candidates.find((candidate) => {
      try { return statSync(candidate).isFile(); }
      catch { return false; }
    });
  };
  for (const file of changed) {
    let source;
    try { source = readFileSync(join(worktree, file), 'utf8'); }
    catch { continue; }
    for (const specifier of relativeImportSpecifiers(source)) {
      const target = resolve(worktree, file, '..', specifier);
      const targetPath = relative(worktree, target).split(sep).join('/');
      // An import escaping the worktree is never a dependency import: never exempt it.
      if (!insideWorktree(target)) throw new Error(`merge would create dangling import: ${specifier} from ${file} -> ${targetPath}`);
      const resolved = resolveFile(target);
      const resolvedPath = resolved && relative(worktree, resolved).split(sep).join('/');
      const trackedTarget = runAllow(['ls-files', '--error-unmatch', '--', resolvedPath || targetPath], worktree).status === 0;
      // Only a real dependency junction can bypass repository tracked-target checks.
      if ((`/${targetPath}/`).includes('/node_modules/') && !trackedTarget && resolved) {
        const parts = targetPath.split('/');
        const nodeModulesIndex = parts.lastIndexOf('node_modules');
        if (nodeModulesIndex >= 0) {
          try {
            const junction = join(worktree, ...parts.slice(0, nodeModulesIndex + 1));
            if (lstatSync(junction).isSymbolicLink()) continue;
          } catch { /* not a dependency junction */ }
        }
      }
      if (!resolved) throw new Error(`merge would create dangling import: ${specifier} from ${file} -> ${targetPath}`);
      if (!untrackedSet.scoped.includes(resolvedPath) && !trackedTarget) {
        throw new Error(`merge would create dangling import: ${specifier} from ${file} -> ${resolvedPath}`);
      }
    }
  }
  if (changed.length) {
    run(['add', '--', ...changed], worktree);
    commitInternal(['-m', `taskflow MVP: ${process.env.TF_MVP_TASK_ID || 'leaf'}`], worktree, 'leaf commit');
  }
  const baseBranch = run(['branch', '--show-current'], repo);
  if (!baseBranch) throw new Error('base repo is in detached HEAD state');
  run(['checkout', baseBranch], repo);
  // br close/export can leave .beads staged or unstaged even under the lock.
  // Commit it before merging so git merge never refuses to overwrite it.
  const otherBeadsDirt = runAllow(
    ['status', '--porcelain', '--', '.beads/', ':(exclude).beads/issues.jsonl'], repo,
  ).stdout.trim();
  if (otherBeadsDirt) throw new Error(`unexpected .beads changes before merge: ${otherBeadsDirt}`);
  const exportDirt = runAllow(['status', '--porcelain', '--', '.beads/issues.jsonl'], repo).stdout.trim();
  if (exportDirt) {
    run(['add', '--', '.beads/issues.jsonl'], repo);
    commitInternal(['-m', 'chore(br): export issues before merge'], repo, 'br sync --flush-only commit');
  }
  // stashOperatorWip/restoreOperatorWip own the stash window around the merge (see their docs).
  const { stashed: operatorStash, wip: operatorWip } = stashOperatorWip(repo, branch);
  let popError;
  let sha = '';
  try {
  run(['rebase', baseSha], worktree);
  // Same machine-wide suite lock as gates.mjs: a merge test run must never
  // compete with a leaf's gate run for the same CPU/memory.
  // Budget rule (review 2026-12-03): the default wait + up to TWO full suite runs
  // (rebase test + union-resolve re-test, ~360s each) must stay inside the merge
  // phase template budget (1800000 = the engine script cap, pinned by
  // tests/campaign-timeouts.test.mjs): a template-timeout kill in the merge window
  // skips the finally block, losing the operator-stash restore/artifact and
  // orphaning the merge lock (audit 2026-12-03).
  const suiteLock = process.env.TF_MVP_TEST_LOCK || join(os.tmpdir(), 'pi-agile-test-suite.lock');
  await withLock(suiteLock, () => test(command, worktree), { waitMs: suiteWaitMs, ownerEnv: 'TF_MVP_TEST_LOCK_OWNER' });
  const merged = runAllow(['merge', '--no-edit', '--no-ff', branch], repo);
  if (merged.status !== 0) {
    const conflicts = runAllow(['diff', '--name-only', '--diff-filter=U'], repo).stdout.split(/\r?\n/).filter(Boolean);
    if (conflicts.length) {
      const resolvedFiles = [];
      const unresolved = [];
      for (const file of conflicts) {
        const absolute = join(repo, file);
        let content;
        try { content = readFileSync(absolute, 'utf8'); }
        catch { unresolved.push(file); continue; }
        if (!hasConflictMarkers(content)) { unresolved.push(file); continue; }
        try {
          writeFileSync(absolute, resolveUnionConflicts(content), 'utf8');
          run(['add', '--', file], repo);
          resolvedFiles.push(file);
        } catch { unresolved.push(file); }
      }
      if (resolvedFiles.length) {
        writeFileSync(join(worktree, '.taskflow-mvp', 'merge-resolution.json'), `${JSON.stringify({ ...stamp, status: 'union-resolved', files: resolvedFiles, branch }, null, 2)}\n`, 'utf8');
      }
      if (unresolved.length) {
        writeFileSync(join(worktree, '.taskflow-mvp', 'merge-conflict.json'), `${JSON.stringify({ ...stamp, status: 'conflict', files: unresolved, branch }, null, 2)}\n`, 'utf8');
        runAllow(['merge', '--abort'], repo);
        throw new Error(`unresolved merge conflict in ${unresolved.join(', ')}; resolve manually or rerun a conflict workflow`);
      }
      try { test(command, repo); }
      catch (error) {
        runAllow(['merge', '--abort'], repo);
        throw error;
      }
      try {
        commitInternal(['--no-edit'], repo, 'merge commit');
      } catch (error) {
        runAllow(['merge', '--abort'], repo);
        throw error;
      }
    } else {
      // A hook can kill `git merge` after it has already staged the merge and left MERGE_HEAD.
      // Re-running `git merge` would fail with "not concluded"; completing the same merge with
      // an isolated internal commit is the only safe retry.
      const hook = failedRepoHook(repo, merged);
      if (!hook) throw new Error(gitFailureDetail(merged, repo));
      const detail = hook.output ? `: ${hook.output.split(/\r?\n/)[0]}` : '';
      console.error(`MERGE: merge: repo-local hook '${hook.name}' exited ${hook.code}${detail}; completing the merge without repo-local hooks`);
      try {
        commitInternal(['--no-edit'], repo, 'merge commit');
      } catch (error) {
        runAllow(['merge', '--abort'], repo);
        throw error;
      }
    }
  }
  sha = run(['rev-parse', 'HEAD'], repo);
  } finally {
    // restoreOperatorWip owns the restore; a conflicted pop keeps the WIP in the stash (the
    // artifact below says exactly where) and returns the reason.
    popError = restoreOperatorWip(repo, operatorStash, operatorWip);
  }
  if (popError && operatorStash) {
    const artifactDir = join(worktree, '.taskflow-mvp');
    try {
      mkdirSync(artifactDir, { recursive: true });
      writeFileSync(join(artifactDir, 'operator-stash.json'), `${JSON.stringify({
        ...stamp,
        status: 'stash-retained',
        reason: popError,
        wip: operatorWip.split(/\r?\n/).filter(Boolean),
        recover: `git -C ${repo} stash pop  # conflicts: resolve, then git stash drop`,
      }, null, 2)}\n`, 'utf8');
    } catch { /* diagnostics must never mask the merge result */ }
  }
  // Nothing in the merge path writes into node_modules; anything missing now was lost by it, and
  // the operator gets the phase and the entry names instead of a broken suite on the next leaf.
  assertDependencyTreeIntact({ dir: repo, before: baseDependencies, phase: 'merge' });
  const operatorStashRetained = Boolean(popError && operatorStash);
  mkdirSync(join(worktree, '.taskflow-mvp'), { recursive: true });
  writeFileSync(join(worktree, '.taskflow-mvp', 'merge-commit.txt'), `${sha}\n`, 'utf8');
  writeFileSync(join(worktree, '.taskflow-mvp', 'merge-state.json'), `${JSON.stringify({ ...stamp, sha }, null, 2)}\n`, 'utf8');
  let campaignId;
  try { campaignId = JSON.parse(readFileSync(join(worktree, '.taskflow-mvp', 'task.json'), 'utf8')).parent; }
  catch { campaignId = undefined; }
  // Refresh surviving campaign worktrees after the base advances. Preserve their live,
  // uncommitted edits while replacing the old base with the newly merged main.
  // Only the campaign supervisor can authoritatively identify live sibling workers.
  // Never infer liveness from task packets or Git dirt: stale worktrees can contain either.
  const activeWorktrees = new Set((process.env.TF_MVP_ACTIVE_WORKTREES || '').split(delimiter)
    .filter(Boolean).map((path) => resolve(path)));
  const worktrees = run(['worktree', 'list', '--porcelain'], repo);
  for (const entry of worktrees.split(/\n\n/)) {
    const pathLine = entry.split('\n').find((line) => line.startsWith('worktree '));
    const branchLine = entry.split('\n').find((line) => line.startsWith('branch refs/heads/tf-campaign/'));
    if (!pathLine || !branchLine) continue;
    const sibling = pathLine.slice('worktree '.length);
    const siblingBranch = branchLine.slice('branch refs/heads/'.length);
    if (resolve(sibling) === resolve(worktree) || !activeWorktrees.has(resolve(sibling))) continue;
    let siblingTask;
    try { siblingTask = JSON.parse(readFileSync(join(sibling, '.taskflow-mvp', 'task.json'), 'utf8')); }
    catch { continue; }
    if (!campaignId || siblingTask.parent !== campaignId) continue;
    const status = runAllow(['status', '--porcelain'], sibling);
    if (status.status !== 0) throw new Error(`active sibling worktree is unavailable: ${sibling}`);
    const dirty = status.stdout.trim().length > 0;
    if (dirty) {
      const stashed = runAllow(['stash', 'push', '--include-untracked', '-m', `taskflow sibling rebase ${sha}`], sibling);
      if (stashed.status !== 0) throw new Error(`cannot stash surviving sibling ${siblingBranch}: ${gitFailureDetail(stashed, sibling)}`);
    }
    const checkout = runAllow(['checkout', '-B', siblingBranch, baseBranch], sibling);
    if (checkout.status !== 0) throw new Error(`cannot reset surviving sibling ${siblingBranch}: ${gitFailureDetail(checkout, sibling)}`);
    if (dirty) {
      const pop = runAllow(['stash', 'pop'], sibling);
      if (pop.status !== 0) throw new Error(`campaign bug: stash pop conflicted while rebasing sibling ${siblingBranch}; resolve its worktree manually`);
    }
    mkdirSync(join(sibling, '.taskflow-mvp'), { recursive: true });
    writeFileSync(join(sibling, '.taskflow-mvp', 'base-sha.txt'), `${sha}\n`, 'utf8');
  }
  if (operatorStash) {
    console.log(`MERGE: operator WIP ${operatorStashRetained ? 'RETAINED IN STASH (conflicted pop; see .taskflow-mvp/operator-stash.json)' : 'restored from stash'}`);
  }
  process.env.TF_MVP_COMMIT = sha;
  console.log(`MERGE OK ${sha}`);
} catch (e) { console.error(`MERGE FAIL: ${e.message}`); process.exit(1); }
}
