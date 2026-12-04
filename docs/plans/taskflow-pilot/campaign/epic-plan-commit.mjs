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
const bdParts = (String(config.bdBin || 'bd').match(/"[^"]*"|'[^']*'|\S+/g) || ['bd']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));

function run(command, args) {
  return spawnSync(command, args, { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
}

const status = run('git', ['status', '--porcelain']);
if (status.error || status.status !== 0) fail(`git status failed: ${status.stderr || status.error?.message || 'unknown error'}`);
const unrelated = status.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
  .filter((line) => line.slice(3) !== '.beads/issues.jsonl' && !line.slice(3).startsWith('.beads/'));
// Operator work-in-progress is intentionally preserved; only the bd export is staged below.

const issuesPath = path.join(repo, '.beads', 'issues.jsonl');
const originalIssuesExists = fs.existsSync(issuesPath);
const originalIssues = originalIssuesExists ? fs.readFileSync(issuesPath) : null;
const indexResult = run('git', ['rev-parse', '--git-path', 'index']);
if (indexResult.error || indexResult.status !== 0) fail(`git index lookup failed: ${indexResult.stderr || indexResult.error?.message || 'unknown error'}`);
const indexPath = path.resolve(repo, indexResult.stdout.trim());
const originalIndexExists = fs.existsSync(indexPath);
const originalIndex = originalIndexExists ? fs.readFileSync(indexPath) : null;
function restorePhaseState() {
  if (originalIssuesExists) fs.writeFileSync(issuesPath, originalIssues);
  else fs.rmSync(issuesPath, { force: true });
  if (originalIndexExists) fs.writeFileSync(indexPath, originalIndex);
  else fs.rmSync(indexPath, { force: true });
}
function failAndRestore(message) {
  restorePhaseState();
  fail(message);
}
const exported = run(bdParts[0], [...bdParts.slice(1), 'export', '-o', '.beads/issues.jsonl']);
if (exported.error || exported.status !== 0) failAndRestore(`bd export failed: ${exported.stderr || exported.error?.message || 'unknown error'}`);
const added = run('git', ['add', '--', '.beads/issues.jsonl']);
if (added.error || added.status !== 0) failAndRestore(`git add failed: ${added.stderr || added.error?.message || 'unknown error'}`);
const changed = run('git', ['diff', '--cached', '--quiet', '--', '.beads/issues.jsonl']);
if (changed.error) failAndRestore(`git diff failed: ${changed.error.message}`);
let committed = false;
if (changed.status === 1) {
  const beforeCommit = run('git', ['rev-parse', 'HEAD']);
  if (beforeCommit.error || beforeCommit.status !== 0) failAndRestore(`git HEAD lookup failed: ${beforeCommit.stderr || beforeCommit.error?.message || 'unknown error'}`);
  const committedResult = run('git', ['commit', '-m', 'chore(bd): commit epic planner output', '--', '.beads/issues.jsonl']);
  if (committedResult.error || committedResult.status !== 0) {
    const afterCommit = run('git', ['rev-parse', 'HEAD']);
    if (!afterCommit.error && afterCommit.status === 0 && afterCommit.stdout.trim() !== beforeCommit.stdout.trim()) {
      fail(`recovery required: git commit created ${afterCommit.stdout.trim()} but exited nonzero; commit was left intact. ${committedResult.stderr || committedResult.error?.message || 'unknown error'}`);
    }
    failAndRestore(`git commit failed: ${committedResult.stderr || committedResult.error?.message || 'unknown error'}`);
  }
  committed = true;
} else if (changed.status !== 0) {
  fail(`git diff exited with ${changed.status}`);
}
console.log(JSON.stringify({ epicId: config.epicId || '', committed, path: '.beads/issues.jsonl' }));
