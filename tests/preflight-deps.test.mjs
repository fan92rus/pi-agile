// A leaf worktree starts without node_modules, and gates runs the real suite inside that worktree.
// Measured on the ic2 campaign (2026-12-01): three leaves in a row died at gates with "Cannot find
// package 'fast-check'" — the worker had no dependencies to run against, so the gate could only
// fail. preflight now links the base repository's node_modules into the worktree before the worker
// starts, and this test pins that: a real worktree, a real junction, a package resolvable from it.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-deps-'));

test('preflight links the base node_modules into the worktree, so gates can run the suite there', () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    // The base repo has dependencies; the worktree must inherit them.
    fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'package.json'), '{"name":"dep","main":"index.js"}\n');
    fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'module.exports = 42;\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'base']).status, 0);

    // bd shim: preflight only needs `show <id> --json` to exit 0.
    const shim = path.join(dir, 'bd-shim.mjs');
    fs.writeFileSync(shim, 'console.log("{}");\n');
    const acceptance = path.join(dir, 'acceptance.md');
    const criteria = path.join(dir, 'criteria.md');
    fs.writeFileSync(acceptance, '# acceptance\n');
    fs.writeFileSync(criteria, '# criteria\n');

    const result = spawnSync(process.execPath, [preflight], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_REPO: repo,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_BRANCH: 'tf-campaign/test-leaf',
        TF_MVP_TASK_ID: 'test-1',
        TF_MVP_ACCEPTANCE_FILE: acceptance,
        TF_MVP_CRITERIA_FILE: criteria,
        // `bd` is split on whitespace, so process.execPath ("C:\Program Files\...") would be
        // torn in half; bare `node` is on PATH and the shim lives in a space-free temp dir.
        TF_MVP_BD_BIN: `node ${shim}`,
      },
    });
    assert.equal(result.status, 0, `preflight failed: ${result.stderr || result.stdout}`);
    assert.match(result.stdout, /linked node_modules/, 'the link must be announced, not silent');

    const linked = path.join(worktree, 'node_modules');
    assert.ok(fs.existsSync(linked), 'the worktree must have node_modules after preflight');
    // Prove resolution works through the link, not just that the path exists.
    const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(require("dep")))'], {
      cwd: worktree,
      encoding: 'utf8',
    });
    assert.equal(probe.stdout, '42', `dependency is not resolvable from the worktree: ${probe.stderr}`);

    // Idempotent: a second preflight run keeps the existing link and still exits 0.
    const again = spawnSync(process.execPath, [preflight], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env,
        TF_MVP_REPO: repo,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_BRANCH: 'tf-campaign/test-leaf',
        TF_MVP_TASK_ID: 'test-1',
        TF_MVP_ACCEPTANCE_FILE: acceptance,
        TF_MVP_CRITERIA_FILE: criteria,
        // `bd` is split on whitespace, so process.execPath ("C:\Program Files\...") would be
        // torn in half; bare `node` is on PATH and the shim lives in a space-free temp dir.
        TF_MVP_BD_BIN: `node ${shim}`,
      },
    });
    assert.equal(again.status, 0, `second preflight failed: ${again.stderr || again.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
