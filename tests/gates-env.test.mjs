// A leaf's gate must test an operator's environment, not a leaf's.
//
// Measured 2026-12-01 (run agile-campaign-pi-agile--mx4ut47y-be5e43): inside a leaf gate the RPC
// campaign tests died with "No API key found for openai-codex" and with the nested fixture leaf
// reporting status "missing", while the same tests pass standalone. The leaf passes TF_MVP_* (its
// phase contract) and the taskflow runner passes PI_TASKFLOW_*/TASKFLOW_* to every descendant, so
// the suite's own campaign-spawning tests inherited a campaign identity they never asked for.
//
// The suite lock handshake is the exception: gates publishes its owner token so a suite that
// launches a campaign cannot queue behind its own ancestor (the 30-minute self-deadlock).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gates = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'gates.mjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-env-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  // The probe suite records the environment it was started with.
  fs.writeFileSync(path.join(repo, 'probe.mjs'), [
    'import fs from "node:fs";',
    'const keys = Object.keys(process.env).filter((k) => /^(TF_MVP_|TASKFLOW_|PI_TASKFLOW_)/.test(k)).sort();',
    'fs.writeFileSync("seen.json", JSON.stringify(keys));',
    '',
  ].join('\n'));
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.mkdirSync(path.join(repo, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);
  return { dir, repo };
}

test('a full gate run strips the leaf environment from the suite but keeps the lock handshake', () => {
  const f = fixture();
  try {
    const result = spawnSync(process.execPath, [gates, 'full'], {
      cwd: f.repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_TEST_COMMAND: 'node probe.mjs',
        TF_MVP_REPO: f.repo,
        TF_MVP_TASK_ID: 'probe',
        TF_MVP_FILES_HINT: 'probe.mjs',
        TF_MVP_TEST_LOCK: path.join(f.dir, 'suite.lock'),
        TASKFLOW_DETACHED_RUNNER: '1',
        PI_TASKFLOW_PI_ENTRY: 'C:/fake/pi/cli.js',
      },
    });
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, `gate must exit 0:\n${text}`);
    const seen = JSON.parse(fs.readFileSync(path.join(f.repo, 'seen.json'), 'utf8'));
    assert.deepEqual(seen, ['TF_MVP_TEST_LOCK', 'TF_MVP_TEST_LOCK_OWNER'], 'the suite may see the lock path and its owner token, and nothing else from the leaf');
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
