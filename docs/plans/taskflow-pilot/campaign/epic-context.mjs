#!/usr/bin/env node
/** Deterministic, read-only planning context for the start-of-campaign epic planner. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const fail = (message) => { console.error(`EPIC CONTEXT FAIL: ${message}`); process.exit(1); };
const [configPath] = process.argv.slice(2);
if (!configPath) fail('usage: node epic-context.mjs <config.json>');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const epicId = String(config.epicId || '');
if (!/^[A-Za-z0-9._-]+$/.test(epicId)) fail(`unsafe epic id ${epicId}`);
const [bin, ...prefix] = (String(config.brBin || 'br').match(/"[^"]*"|'[^']*'|\S+/g) || ['br']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
const br = (args) => spawnSync(bin, [...prefix, ...args], {
  cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000,
});
const json = (args, label) => {
  const result = br(args);
  if (result.error || result.status !== 0) fail(`${label} failed: ${result.stderr || result.error?.message || 'unknown error'}`);
  try {
    const parsed = JSON.parse(result.stdout);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.issues)) return parsed.issues;
    return parsed ? [parsed] : [];
  } catch { fail(`${label} returned invalid JSON`); }
};
const eligible = (row) => {
  const description = String(row?.description || '');
  return row?.id && row.status !== 'closed'
    && /(?:Files:|Файлы:)/.test(description) && description.includes('Acceptance:');
};
const summarize = (row) => ({
  id: String(row.id),
  title: String(row.title || ''),
  status: String(row.status || ''),
  // Full br description verbatim (pi-agile-7c6.6): the planner must see the whole
  // Files:/Acceptance: text; any future size guard must be explicit (truncated:true + reason), never silent.
  description: String(row.description || ''),
});
const epic = json(['show', epicId, '--json'], `br show ${epicId}`)[0];
if (!epic) fail(`epic ${epicId} not found`);
const childRefs = json(['dep', 'list', epicId, '--direction', 'up', '--type', 'parent-child', '--json'], `br dep list ${epicId}`);
const childIdList = childRefs.map((row) => String(row.issue_id || row.id)).filter(Boolean);
const children = (childIdList.length ? json(['show', ...childIdList, '--json'], 'br show epic children') : []).map(summarize);
const ready = json(['ready', '--json'], 'br ready').map(summarize);
const childIdSet = new Set(children.map((row) => row.id));
const eligibleIds = [...new Set(children.filter(eligible).map((row) => String(row.id)))];
const backlog = ready.filter((row) => eligible(row) && !childIdSet.has(row.id)).slice(0, 100);
let repoFiles = [];
try {
  const listed = spawnSync('git', ['ls-files'], { cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
  if (listed.error) fail(`git ls-files timed out or failed: ${listed.error.message}`);
  if (listed.status !== 0) fail(`git ls-files failed with exit ${listed.status}: ${(listed.stderr || '').trim()}`);
  repoFiles = listed.stdout.split(/\r?\n/).filter(Boolean).slice(0, 500);
} catch { /* repo map is best-effort */ }
const context = {
  // Full epic br description verbatim; any future size guard must be explicit
  // (truncated:true plus reason), never silent.
  epic: { id: String(epic.id), title: String(epic.title || ''), description: String(epic.description || '') },
  generatedAt: new Date().toISOString(),
  openChildren: children.filter((row) => row.status !== 'closed'),
  closedChildren: children.filter((row) => row.status === 'closed'),
  eligibleIds,
  backlog,
  repoFiles,
};
fs.mkdirSync(path.dirname(config.epicContextPath), { recursive: true });
fs.writeFileSync(config.epicContextPath, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify({ epicId, children: children.length, eligibleIds: eligibleIds.length, repoFiles: repoFiles.length })}\n`);
