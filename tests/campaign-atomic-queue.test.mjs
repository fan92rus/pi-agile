import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const campaignDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/campaign');

test('dynamic report preserves queue across interrupted direct writes and leaves no temp file after replace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-queue-'));
  const queuePath = path.join(dir, 'queue.json');
  const slotArtifactDir = path.join(dir, 'slots');
  const resultsDir = path.join(dir, '.pi', 'taskflows', 'results');
  fs.mkdirSync(slotArtifactDir, { recursive: true });
  fs.mkdirSync(resultsDir, { recursive: true });
  const original = { pending: ['keep-me'], active: [], completed: [], sentinel: 'complete-content' };
  const originalBytes = JSON.stringify(original);
  fs.writeFileSync(queuePath, originalBytes);
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ name: 'atomic', repo: dir, flowProjectRoot: dir, queuePath, slotArtifactDir, slots: [] }));
  const preload = path.join(dir, 'preload.cjs');
  fs.writeFileSync(preload, `const fs=require('node:fs'); const write=fs.writeFileSync; fs.writeFileSync=function(file,data,...args){ if(String(file).startsWith(process.env.QUEUE_TARGET+'.')){ write(file,'{truncated',...args); throw Error('simulated interrupted temp write'); } return write(file,data,...args); };`);
  const script = path.join(campaignDir, 'dynamic-report.mjs');
  const interrupted = spawnSync(process.execPath, ['--require', preload, script, configPath], { encoding: 'utf8', windowsHide: true, env: { ...process.env, QUEUE_TARGET: queuePath } });
  assert.equal(interrupted.status, 1);
  assert.match(interrupted.stderr, /simulated interrupted temp write/);
  assert.equal(fs.readFileSync(queuePath, 'utf8'), originalBytes, 'failed temp write must preserve the original queue bytes');
  assert.deepEqual(JSON.parse(fs.readFileSync(queuePath, 'utf8')), original);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('queue.json.') && name.endsWith('.tmp')), []);

  const beforeSuccess = fs.readFileSync(queuePath, 'utf8');
  const successful = spawnSync(process.execPath, [script, configPath], { encoding: 'utf8', windowsHide: true });
  assert.equal(successful.status, 1);
  const afterSuccess = fs.readFileSync(queuePath, 'utf8');
  assert.notEqual(afterSuccess, beforeSuccess, 'successful queue replacement must write the serialized queue');
  assert.deepEqual(JSON.parse(afterSuccess), original);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('queue.json.') && name.endsWith('.tmp')), []);
});
