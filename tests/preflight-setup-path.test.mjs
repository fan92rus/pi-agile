// Regression for the campaign-env failure (post-merge-gate.log, run mxoevavj): host-spawned
// campaign processes carry a PATH without the Git Bash bin dirs, so prepareWorkspace's bash still
// resolves (absolute probe) but coreutils inside .taskflow/setup.sh — `mkdir -p node_modules/dep`,
// line 3 of the fixture — exit 127 ("mkdir: command not found"). Green standalone, deterministically
// red in-campaign. This pins PATH-independence: prepare must succeed with a stripped PATH env.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');

// Same absolute probe as preflight.mjs WIN_BASH_CANDIDATES: without a Git Bash install the scenario
// cannot reproduce the campaign condition (the shell itself would not resolve either).
const GIT_BASH_CANDIDATES = [
  'C:/Program Files/Git/usr/bin/bash.exe',
  'C:/Program Files (x86)/Git/usr/bin/bash.exe',
];
// Git Bash coreutils dirs to strip from the ambient PATH; `cmd` stays so bare-name git/node spawns
// outside the boundary (br-boundary, br shim) keep working and the failure stays attributable.
const GIT_COREUTILS_BIN_RE = /[\\\/](usr|mingw64)[\\\/]bin$/i;

test('prepareWorkspace runs .taskflow/setup.sh with a stripped PATH (host-spawned campaign condition)', (t) => {
  if (process.platform !== 'win32') { t.skip('stripped-PATH campaign condition is Windows Git Bash specific'); return; }
  if (!GIT_BASH_CANDIDATES.some((candidate) => fs.existsSync(candidate))) { t.skip('no Git Bash install to probe'); return; }
  const strippedPath = String(process.env.PATH ?? '')
    .split(';').filter((entry) => entry && !GIT_COREUTILS_BIN_RE.test(entry)).join(';');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-setup-path-'));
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
    // Byte-identical fixture to preflight-deps.test.mjs: `mkdir` on line 3, the evidence's failure point.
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
      // half; bare `node` resolves through the stripped PATH below (node's dir is not a Git dir).
      TF_MVP_BR_BIN: `node ${shim}`,
      // The campaign condition: PATH explicitly stripped of the Git Bash coreutils dirs.
      PATH: strippedPath,
    };
    const result = spawnSync(process.execPath, [preflight], { cwd: repo, encoding: 'utf8', env });
    assert.equal(result.status, 0, `preflight failed under stripped PATH: ${result.stderr || result.stdout}`);
    assert.match(result.stdout, /ran repo \.taskflow\/setup\.sh in the worktree/, 'the repo setup script run must be announced');

    const installed = path.join(worktree, 'node_modules', 'dep', 'index.js');
    assert.ok(fs.existsSync(installed), 'setup.sh must install dependencies into the worktree under stripped PATH');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repo .taskflow/setup.sh skips the install via junction or marker under parallel load', () => {
  const script = fs.readFileSync(path.join(repoRoot, '.taskflow', 'setup.sh'), 'utf8');
  assert.match(script, /mklink \/J node_modules/, 'identical base lockfile reuses the base tree through a junction');
  assert.match(script, /\.pi-agile-setup\.marker/, 'installed lockfile hash marker skips re-install on resume');
  assert.match(script, /--prefer-offline/, 'fallback install reuses the npm cache');
});