#!/usr/bin/env node
/** Commit the bd export written by the epic planner before leaf preflight runs. */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { acquireQueueLock } from './queue-lock.mjs';

const fail = (message) => { console.error(`epic-plan-commit: ${message}`); process.exit(1); };
const configPath = process.argv[2];
if (!configPath) fail('missing config path');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const repo = String(config.repo || '');
if (!repo) fail('config.repo is required');
if (!config.queuePath) fail('config.queuePath is required for serialization');
fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
const releaseQueueLock = acquireQueueLock(config.queuePath);
process.once('exit', releaseQueueLock);
const bdParts = String(config.bdBin || 'bd').match(/\S+/g) || ['bd'];

function run(command, args) {
  return spawnSync(command, args, { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true });
}

const status = run('git', ['status', '--porcelain']);
if (status.error || status.status !== 0) fail(`git status failed: ${status.stderr || status.error?.message || 'unknown error'}`);
const unrelated = status.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
  .filter((line) => line.slice(3) !== '.beads/issues.jsonl');
if (unrelated.length > 0) fail(`Base repo has unrelated changes before leaf execution: ${unrelated.join(', ')}`);

const exported = run(bdParts[0], [...bdParts.slice(1), 'export', '-o', '.beads/issues.jsonl']);
if (exported.error || exported.status !== 0) fail(`bd export failed: ${exported.stderr || exported.error?.message || 'unknown error'}`);
const added = run('git', ['add', '--', '.beads/issues.jsonl']);
if (added.error || added.status !== 0) fail(`git add failed: ${added.stderr || added.error?.message || 'unknown error'}`);
const changed = run('git', ['diff', '--cached', '--quiet', '--', '.beads/issues.jsonl']);
if (changed.error) fail(`git diff failed: ${changed.error.message}`);
let committed = false;
if (changed.status === 1) {
  const committedResult = run('git', ['commit', '-m', 'chore(bd): commit epic planner output', '--', '.beads/issues.jsonl']);
  if (committedResult.error || committedResult.status !== 0) fail(`git commit failed: ${committedResult.stderr || committedResult.error?.message || 'unknown error'}`);
  committed = true;
} else if (changed.status !== 0) {
  fail(`git diff exited with ${changed.status}`);
}
console.log(JSON.stringify({ epicId: config.epicId || '', committed, path: '.beads/issues.jsonl' }));
