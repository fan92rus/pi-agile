// A leaf worktree starts without dependencies; the repo declares how to install them via a
// committed `.taskflow/setup.sh`, which prepareWorkspace runs inside the worktree before the worker
// starts. This test pins that: a real worktree whose committed setup script installs a dependency,
// and that dependency resolves from the worktree (a fresh per-worktree install, not a shared link).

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

test('prepareWorkspace runs the repo .taskflow/setup.sh so gates can resolve dependencies in the worktree', () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');
    // The repo declares its own dependency setup; committed so the worktree gets it too.
    fs.mkdirSync(path.join(repo, '.taskflow'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, '.taskflow', 'setup.sh'),
      '#!/usr/bin/env bash\nset -euo pipefail\nmkdir -p node_modules/dep\n' +
        "printf '%s\\n' 'module.exports = 42;' > node_modules/dep/index.js\n" +
        "printf '%s\\n' '{\"name\":\"dep\",\"main\":\"index.js\"}' > node_modules/dep/package.json\n",
    );
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'base']).status, 0);

    const shim = path.join(dir, 'br-shim.mjs');
    fs.writeFileSync(shim, 'console.log("{}");\n');
    const acceptance = path.join(dir, 'acceptance.md');
    const criteria = path.join(dir, 'criteria.md');
    fs.writeFileSync(acceptance, '# acceptance\n');
    fs.writeFileSync(criteria, '# criteria\n');

    const env = {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: worktree,
      TF_MVP_BRANCH: 'tf-campaign/test-leaf',
      TF_MVP_TASK_ID: 'test-1',
      TF_MVP_ACCEPTANCE_FILE: acceptance,
      TF_MVP_CRITERIA_FILE: criteria,
      // `br` is split on whitespace, so process.execPath ("C:\Program Files\...") would be torn in
      // half; bare `node` is on PATH and the shim lives in a space-free temp dir.
      TF_MVP_BR_BIN: `node ${shim}`,
    };
    const result = spawnSync(process.execPath, [preflight], { cwd: repo, encoding: 'utf8', env });
    assert.equal(result.status, 0, `preflight failed: ${result.stderr || result.stdout}`);
    assert.match(result.stdout, /ran repo \.taskflow\/setup\.sh in the worktree/, 'the repo setup script run must be announced');

    // The setup script installed the dependency into the worktree (not a link to the base repo).
    const installed = path.join(worktree, 'node_modules', 'dep', 'index.js');
    assert.ok(fs.existsSync(installed), 'setup.sh must install dependencies into the worktree');
    assert.equal(fs.lstatSync(path.join(worktree, 'node_modules')).isSymbolicLink(), false,
      'dependencies are a fresh per-worktree install, not a symlink to the base repo');
    const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(require("dep")))'], {
      cwd: worktree, encoding: 'utf8',
    });
    assert.equal(probe.stdout, '42', `dependency is not resolvable from the worktree: ${probe.stderr}`);

    // Idempotent: a second prepare keeps the installed tree and still exits 0.
    const again = spawnSync(process.execPath, [preflight], { cwd: repo, encoding: 'utf8', env });
    assert.equal(again.status, 0, `second prepare failed: ${again.stderr || again.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});