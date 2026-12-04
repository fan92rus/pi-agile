import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeFields } from './inline-leaf.mjs';
import { BdBoundaryError, normalizeAfterBdWrite, runBd } from './lib/bd-boundary.mjs';

export function checkFilesHint(filesValue, hintValue) {
  if (hintValue === undefined) return { added: [], removed: [], skipped: true, message: 'PREFLIGHT: drift check skipped (TF_MVP_FILES_HINT not set)' };
  const normalize = (entry) => String(entry).trim().replaceAll('\\', '/');
  const bdFiles = (Array.isArray(filesValue) ? filesValue : String(filesValue || '').split(/[;,\n]/)).map(normalize).filter(Boolean);
  const hints = String(hintValue).split(',').map(normalize).filter(Boolean);
  const inHint = (file) => hints.some((hint) => file === hint || file.startsWith(`${hint.replace(/\/$/, '')}/`));
  const added = bdFiles.filter((file) => !inHint(file));
  const removed = hints.filter((hint) => !bdFiles.some((file) => file === hint || file.startsWith(`${hint.replace(/\/$/, '')}/`)));
  return { added, removed, skipped: false };
}

const fail = (message) => { console.error(message); process.exit(1); };
const { TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: branch, TF_MVP_TASK_ID: taskId, TF_MVP_ACCEPTANCE_FILE: acceptance, TF_MVP_CRITERIA_FILE: criteria } = process.env;
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

function main() {
if (![repo, worktree, branch, taskId, acceptance, criteria].every(Boolean)) fail('Missing required TF_MVP_* environment variable');
const run = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
// The orchestrator's bd create/update auto-stage .beads/** and the dolt-server rewrites it late
// (pi-agile-2wq, pi-agile-czm): normalize that through the one boundary BEFORE the clean check.
// The check itself stays a full `git status --porcelain` — a blanket allowlist that excludes
// .beads would hide real changes outside it, so exclusion is never an option.
try {
  normalizeAfterBdWrite(repo);
} catch (error) {
  fail(`bd boundary: ${error.message}`);
}
const clean = run(repo, ['status', '--porcelain']);
if (clean.error) fail(`git status timed out or failed: ${clean.error.message}`);
if (clean.status !== 0) fail(`git status failed with exit ${clean.status}: ${(clean.stderr || '').trim()}`);
if (clean.stdout.trim()) fail('Base repo must be clean');
for (const [label, file] of [['taskId', taskId], ['acceptanceFile', acceptance], ['criteriaFile', criteria]]) {
  if (label === 'taskId') {
    // Every bd invocation goes through the boundary (pi-agile-y0x.2): validation, the success
    // line and write normalization live there; a read only needs the parsed stdout.
    let stdout;
    try {
      stdout = runBd(['show', file, '--json'], { repo, normalize: false }).stdout;
    } catch (error) {
      if (error instanceof BdBoundaryError && error.code === 'BD_EXIT') fail(`Task does not exist: ${file}`);
      fail(`bd show failed: ${error.message}`);
    }
    let task;
    try { task = JSON.parse(stdout); } catch { fail('Could not parse bd task JSON'); }
    // bd show --json returns the issue with a description and NO Files field (the old
    // task.Files lookup was dead code): parse the Files:/Файлы: field through the SAME parser
    // the campaign launch uses (pi-agile-7c6.1), so drift compares like with like.
    const shown = Array.isArray(task) ? task[0] : task;
    const filesValue = codeFields(String(shown?.description ?? '')).filesHint;
    const drift = checkFilesHint(filesValue, process.env.TF_MVP_FILES_HINT);
    if (drift.skipped) console.log(drift.message);
    if (drift.added.length) fail(`filesHint drift: bd added ${drift.added.join(', ')}; regenerate the campaign`);
    if (drift.removed.length) console.warn(`filesHint drift: bd removed ${drift.removed.join(', ')}; continuing with narrower scope`);
  } else if (!fs.existsSync(file)) fail(`${label} does not exist: ${file}`);
}
const resolvedRepo = run(repo, ['rev-parse', '--show-toplevel']);
if (resolvedRepo.error || resolvedRepo.status !== 0) fail('Could not resolve base repository root');
const commonDir = (cwd) => {
  const result = run(cwd, ['rev-parse', '--git-common-dir']);
  if (result.error) fail(`git rev-parse --git-common-dir timed out or failed in ${cwd}: ${result.error.message}`);
  if (result.status !== 0) fail(`git rev-parse --git-common-dir failed in ${cwd}: ${(result.stderr || '').trim()}`);
  return path.resolve(cwd, result.stdout.trim());
};
const normalizePath = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
const expectedCommonDir = normalizePath(commonDir(repo) || '');
const sha = run(repo, ['rev-parse', 'HEAD']);
if (sha.error || sha.status !== 0) fail('Could not resolve base HEAD');
if (fs.existsSync(worktree)) {
  const actualCommonDir = commonDir(worktree);
  const currentBranch = run(worktree, ['branch', '--show-current']);
  if (currentBranch.error) fail(`git branch --show-current timed out or failed in ${worktree}: ${currentBranch.error.message}`);
  if (currentBranch.status !== 0) fail(`git branch --show-current failed in ${worktree}: ${(currentBranch.stderr || '').trim()}`);
  if (!actualCommonDir) fail(`Could not resolve git common directory for ${worktree}`);
  const worktreeRoot = run(worktree, ['rev-parse', '--show-toplevel']);
  if (worktreeRoot.error || worktreeRoot.status !== 0) fail(`Could not resolve worktree root at ${worktree}: ${worktreeRoot.stderr || worktreeRoot.error?.message || ''}`);
  if (normalizePath(path.resolve(worktreeRoot.stdout.trim())) === normalizePath(path.resolve(resolvedRepo.stdout.trim()))) {
    fail(`Worktree path resolves to the base repository; refusing to modify ${repo}`);
  }
  if (normalizePath(actualCommonDir) !== expectedCommonDir || currentBranch.stdout.trim() !== branch) {
    fail(`Existing worktree at ${worktree} belongs to a different repository or branch (expected ${branch}); remove it and retry`);
  }
  const status = run(worktree, ['status', '--porcelain', '--untracked-files=all']);
  if (status.error || status.status !== 0) fail(`Could not inspect existing worktree at ${worktree}: ${(status.stderr || status.error?.message || '').trim()}`);
  if (status.stdout.trim()) {
    const runId = process.env.TF_MVP_RUN_ID || 'unknown-run';
    const safe = (value) => String(value).replace(/[^a-zA-Z0-9._-]/g, '_');
    const patchPath = path.join(path.dirname(worktree), `${path.basename(worktree)}-salvage-${safe(taskId)}-${safe(runId)}.patch`);
    const tracked = run(worktree, ['diff', '--binary', 'HEAD']);
    if (tracked.error || tracked.status !== 0) fail(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${(tracked.stderr || tracked.error?.message || '').trim()}`);
    let patch = tracked.stdout;
    for (const line of status.stdout.split(/\r?\n/)) {
      if (!line.startsWith('?? ')) continue;
      const relative = line.slice(3);
      const nullPath = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const untracked = run(worktree, ['diff', '--no-index', '--binary', '--', nullPath, relative]);
      // git diff --no-index returns 1 when it successfully reports differences.
      if (untracked.status !== 1 && untracked.status !== 0) fail(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${(untracked.stderr || untracked.error?.message || '').trim()}`);
      patch += untracked.stdout;
    }
    try { fs.writeFileSync(patchPath, patch, { encoding: 'utf8', flag: 'wx' }); }
    catch (error) { fail(`Cannot preserve dirty worktree for task ${taskId}, run ${runId}, path ${worktree}; patch path ${patchPath}: ${error.message}`); }
  }
  const moved = run(worktree, ['checkout', '--force', '-B', branch, sha.stdout.trim()]);
  if (moved.error || moved.status !== 0) fail(`Could not move existing worktree to the new base: ${(moved.stderr || moved.error?.message || '').trim()}`);
  const cleaned = run(worktree, ['clean', '-fd']);
  if (cleaned.error || cleaned.status !== 0) fail(`Could not clean reused worktree after salvage: ${(cleaned.stderr || cleaned.error?.message || '').trim()}`);
  // A reused worktree still carries the PREVIOUS run's cycle bookkeeping (diff-cycle-*.patch,
  // blockers-cycle-*.json, snapshots/cycle-*). merge-gate treats their presence as "a final cycle ran
  // but its result is missing" and fails the leaf before it starts (seen live: pi-agile-vc3 run
  // mx6anz2p died with SNAPSHOT OK cycle-0 then that exact error). Stale cycle artifacts must not
  // survive a preflight; current-run files (base-sha.txt, task.json, acceptance/criteria) are
  // rewritten or harmless.
  // readdirSync returns bare names, so directory entries never contain '/': the previous
  // 'snapshots[/]cycle-' alternative was dead code and stale snapshots/cycle-N dirs survived
  // preflight, killing merge-gate with 'final cycle artifacts exist but its result is missing'
  // (seen live: pi-agile-24h.1 run mx7olwna, stale cycle-1 from 19:40 of run mx7hytcn).
  const metadataDir = path.join(worktree, '.taskflow-mvp');
  if (fs.existsSync(metadataDir)) {
    for (const entry of fs.readdirSync(metadataDir)) {
      if (/^(diff|blockers)-cycle-/.test(entry)
          || ['diff-final.patch', 'diff-final-sha256.txt', 'review-fingerprint-final.txt', 'review-gate.json', 'reviewed-sha.txt'].includes(entry)) {
        fs.rmSync(path.join(metadataDir, entry), { recursive: true, force: true });
      } else if (entry === 'snapshots') {
        for (const snap of fs.readdirSync(path.join(metadataDir, 'snapshots')))
          if (/^cycle-/.test(snap)) fs.rmSync(path.join(metadataDir, 'snapshots', snap), { recursive: true, force: true });
      }
    }
  }
} else {
  const added = run(repo, ['worktree', 'add', '-b', branch, worktree, 'HEAD']);
  if (added.error || added.status !== 0) fail(`Could not create worktree: ${(added.stderr || added.error?.message || '').trim()}`);
}
// A fresh worktree has no dependencies, and `gates` runs the real suite inside it: without this
// every leaf dies at gates on the first bare import ("Cannot find package 'fast-check'") —
// measured on the ic2 campaign 2026-12-01, three leaves in a row. A junction to the base
// repository's node_modules costs nothing and keeps the leaf on the same dependency graph.
const deps = path.join(worktree, 'node_modules');
if (!fs.existsSync(deps)) {
  const baseDeps = path.join(repo, 'node_modules');
  if (!fs.existsSync(baseDeps)) {
    // A fixture repo may have no dependencies at all (its testCommand needs none): warn, do not
    // fail. A real repo whose npm install was forgotten shows up at gates with the same message.
    console.log('PREFLIGHT: no node_modules in the base repo; the worktree suite will not resolve dependencies');
  } else {
    try {
      fs.symlinkSync(baseDeps, deps, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      fail(`Could not link node_modules into the worktree: ${error.message}`);
    }
    console.log('PREFLIGHT: linked node_modules from the base repo (a worktree has no dependencies of its own)');
  }
}
const metadata = path.join(worktree, '.taskflow-mvp');
fs.mkdirSync(metadata, { recursive: true });
fs.writeFileSync(path.join(metadata, 'base-sha.txt'), `${sha.stdout.trim()}\n`, 'utf8');
console.log('PREFLIGHT OK');
}
