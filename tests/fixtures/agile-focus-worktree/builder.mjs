// Shared real-git fixture builder for the agile-focus-worktree group 3 tests. One base repo +
// one leaf worktree per fixture, mirroring the makeRepo pattern in
// tests/agile-focus-worktree-worktree.test.mjs. Every builder returns a cleanup that removes
// the whole fixture directory; pass the test context `t` to register it automatically.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
 * Cross-run template cache for the prepared base repo. The base commit (init + config + files +
 * add + commit, ~4 git spawns) is identical for every fixture of a given spec, so it is built once
 * per spec hash and copied per test. Consumers only ever read a COMPLETE template (READY marker is
 * written last); a lost claim race, a builder crash or any other trouble falls back to the inline
 * build, which is always correct. TF_TEST_FIXTURE_NOCACHE=1 disables the cache entirely.
 */
const CACHE_VERSION = 'v1';
const READY_MARKER = 'READY';
const BASE_FILES = { 'app.mjs': 'export const value = 1;\n', 'notes.txt': 'base\n' };
const BASE_COMMIT = 'base';
const WORKER_EMAIL = 'worker@example.test';
const WORKER_NAME = 'Worker';

function templateRoot(spec) {
  const hash = createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
  return path.join(os.tmpdir(), 'pi-agile-fixture-cache', CACHE_VERSION, hash);
}

function writeFixtureFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
}

/** Build the prepared base repo inside an already-claimed template directory. */
function buildTemplate(claimDir, spec) {
  const repo = path.join(claimDir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', WORKER_EMAIL]);
  git(repo, ['config', 'user.name', WORKER_NAME]);
  writeFixtureFiles(repo, { ...spec.base, ...spec.extras });
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', spec.commit]);
  fs.writeFileSync(path.join(claimDir, READY_MARKER), 'ok\n');
}

export function makeFocusFixture(t, { branch = 'tf-focus/leaf-1', taskId = 'leaf-1', extraFiles = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afw-merge-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  if (t && typeof t.after === 'function') t.after(cleanup);
  const repo = path.join(dir, 'repo');
  const spec = { base: BASE_FILES, extras: extraFiles, commit: BASE_COMMIT };
  let fromCache = false;
  if (!process.env.TF_TEST_FIXTURE_NOCACHE) {
    try {
      const cacheRoot = templateRoot(spec);
      fs.mkdirSync(path.dirname(cacheRoot), { recursive: true });
      let claimed = true;
      try {
        fs.mkdirSync(cacheRoot);
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
        claimed = false;
      }
      if (claimed) {
        try {
          buildTemplate(cacheRoot, spec);
          fs.cpSync(path.join(cacheRoot, 'repo'), repo, { recursive: true });
          fromCache = true;
        } catch (error) {
          // A half-built template must never be served: drop it and build inline.
          fs.rmSync(cacheRoot, { recursive: true, force: true });
        }
      } else if (fs.existsSync(path.join(cacheRoot, READY_MARKER))) {
        fs.cpSync(path.join(cacheRoot, 'repo'), repo, { recursive: true });
        fromCache = true;
      }
      // else: another builder is in flight — inline build, no polling.
    } catch {
      // Any cache trouble at all: the inline build below is always correct.
    }
  }
  if (!fromCache) {
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', WORKER_EMAIL]);
    git(repo, ['config', 'user.name', WORKER_NAME]);
    writeFixtureFiles(repo, { ...BASE_FILES, ...extraFiles });
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', BASE_COMMIT]);
  }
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