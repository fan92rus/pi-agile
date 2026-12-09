// Shared real-git fixture builder for the agile-focus-worktree group 3 tests. One base repo +
// one leaf worktree per fixture, mirroring the makeRepo pattern in
// tests/agile-focus-worktree-worktree.test.mjs. Every builder returns a cleanup that removes
// the whole fixture directory; pass the test context `t` to register it automatically.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
export const phaseRunner = path.join(scripts, 'phase-runner.mjs');

export function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
  return result.stdout.trim();
}

/**
 * A base repo with `app.mjs`/`notes.txt` (plus any `extraFiles`, committed at base BEFORE the
 * worktree is created so the recorded base SHA stays valid) and a leaf worktree on a fresh
 * branch with `.taskflow-mvp/base-sha.txt` stamped, exactly like workspace-prepare does.
 */
export function makeFocusFixture(t, { branch = 'tf-focus/leaf-1', taskId = 'leaf-1', extraFiles = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-merge-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  if (t && typeof t.after === 'function') t.after(cleanup);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'worker@example.test']);
  git(repo, ['config', 'user.name', 'Worker']);
  fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'base\n');
  for (const [file, content] of Object.entries(extraFiles)) {
    fs.writeFileSync(path.join(repo, file), content);
  }
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  const worktree = path.join(dir, 'leaf');
  git(repo, ['worktree', 'add', '-q', '-b', branch, worktree, baseSha]);
  fs.mkdirSync(path.join(worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), `${baseSha}\n`);
  return {
    dir, repo, worktree, branch, baseSha, taskId, cleanup,
    masterSha: () => git(repo, ['rev-parse', 'HEAD']),
    leafTip: () => git(worktree, ['rev-parse', 'HEAD']),
    /** Commit a file change in the BASE repo (moves master — the base-moved shape). */
    commitInRepo(file, content, message) {
      fs.writeFileSync(path.join(repo, file), content);
      git(repo, ['add', '--', file]);
      git(repo, ['commit', '-qm', message]);
    },
    /** Commit file changes in the LEAF worktree (the focus stage's committed leaf work). */
    commitInWorktree(files, message) {
      for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(worktree, file), content);
      git(worktree, ['add', '--', ...Object.keys(files)]);
      git(worktree, ['commit', '-qm', message]);
    },
  };
}

/** Write the merge agent's decision artifact at its contract path. */
export function writeDecisions(fx, decisions) {
  const file = path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json');
  fs.writeFileSync(file, `${JSON.stringify(decisions, null, 2)}\n`);
  return file;
}

/** Run one phase through the real phase-runner entry with the leaf env bindings. */
export function runPhase(phase, fx, pairs = [], cwd = fx.repo, env) {
  return spawnSync(process.execPath, [phaseRunner, phase,
    `TF_MVP_TASK_ID=${fx.taskId}`,
    `TF_MVP_REPO=${fx.repo}`,
    `TF_MVP_WORKTREE_CWD=${fx.worktree}`,
    ...pairs], { cwd, encoding: 'utf8', windowsHide: true, env });
}