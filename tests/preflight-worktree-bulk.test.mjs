// r10-C4 split of tests/preflight-worktree.test.mjs: the 200-file bulk worktree creation (T6).
// MOVED OUT of the unit gate: every measured run of this single test exceeded the 30 s standalone
// budget (33.9 s under stryker load, 143.9 s under heavy concurrent load; ~26 s is an extrapolation,
// not a measurement), so per the accepted C-4 option it leaves test:unit instead of holding the
// whole gate to its runtime. It still runs under `npm test` and `npm run test:serial` (the globs
// there cover tests/*.test.mjs); package.json test:unit excludes it by exact name. Coverage is
// preserved, not dropped: the timeout/acquire plumbing stays pinned in the gate by T2/T4/T5/T7/T8.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initRepo, initRepoWithOrigin, restoreTimeoutEnv } from './fixtures/preflight-worktree-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');
const { acquireWorkspace, prepareWorkspace, worktreeAddTimeoutMs, WORKTREE_ADD_TIMEOUT_DEFAULT_MS, GIT_CALL_TIMEOUT_MS } = await import(pathToFileURL(preflight));

test('T6 TF_MVP_WORKTREE_TIMEOUT_MS=120000 creates a real worktree with every file present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-slow-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git } = initRepo(dir);
    const files = new Map();
    fs.mkdirSync(path.join(repo, 'bulk'), { recursive: true });
    for (let i = 0; i < 200; i += 1) {
      const relative = `bulk/file-${String(i).padStart(3, '0')}.txt`;
      const content = `content ${i}\n`;
      fs.writeFileSync(path.join(repo, relative), content);
      files.set(relative, content);
    }
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'bulk']).status, 0);
    const head = git(['rev-parse', 'HEAD']).stdout.trim();
    const worktree = path.join(dir, 'wt');
    process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '120000';
    // No injected git: the real spawnGit must receive the env timeout as its third argument.
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t6', head, log() {} });
    assert.equal(outcome.mode, 'created');
    for (const [relative, content] of files) {
      // core.autocrlf=true on Windows rewrites LF to CRLF at checkout; compare line-ending-normalized.
      const actual = fs.readFileSync(path.join(worktree, relative), 'utf8').replaceAll('\r\n', '\n');
      assert.equal(actual, content, `worktree file missing or wrong: ${relative}`);
    }
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), head, 'the worktree HEAD must match the base');
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});