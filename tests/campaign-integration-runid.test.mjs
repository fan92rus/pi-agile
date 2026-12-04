import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../docs/plans/taskflow-pilot/campaign/integration.mjs', import.meta.url));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integration-runid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // No test:integration script => the integration phase takes its documented skip path fast.
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: {} }));
  return dir;
}

function run(repo, args = [], env = {}) {
  return spawnSync(process.execPath, [script, repo, ...args], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

function artifact(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, '.pi', 'taskflows', 'results', 'campaign-integration.json'), 'utf8'));
}

test('campaign integration stamps the artifact with the run id passed by the phase', (t) => {
  const repo = fixture(t);
  const r = run(repo, ['TF_MVP_RUN_ID=run-abc123']);
  assert.equal(r.status, 0, r.stderr);
  const record = artifact(repo);
  assert.equal(record.runId, 'run-abc123');
  assert.equal(record.ok, true);
  assert.equal(record.skipped, true);
});

test('the inherited env run id still wins over the positional pair', (t) => {
  const repo = fixture(t);
  const r = run(repo, ['TF_MVP_RUN_ID=run-abc123'], { TF_MVP_RUN_ID: 'env-wins' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(artifact(repo).runId, 'env-wins');
});
