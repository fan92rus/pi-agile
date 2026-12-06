#!/usr/bin/env node
/** Deterministic gate for ids created by the trusted epic planner. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { acquireQueueLock } from './queue-lock.mjs';

const fail = (message) => { console.error(`EPIC PLAN APPLY FAIL: ${message}`); process.exit(1); };
function writeQueue(queuePath, queue) {
  const tempPath = `${queuePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(queue, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, queuePath);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}
const [configPath, idsArg = ''] = process.argv.slice(2);
if (!configPath) fail('usage: node epic-plan-apply.mjs <config.json> <planner-json|fenced-json|csv-ids>');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const maxTasks = config.maxEpicTasks === undefined ? 8 : Number(config.maxEpicTasks);
if (!Number.isInteger(maxTasks) || maxTasks < 1) fail(`invalid maxEpicTasks ${maxTasks}`);
const epicId = String(config.epicId || '');
if (!/^[A-Za-z0-9._-]+$/.test(epicId)) fail(`unsafe epic id ${epicId}`);
let parsedIds;
const trimmed = idsArg.trim();
// A fenced ```json/```jsonc block is unwrapped so fenced and bare planner JSON take the same path.
const fence = /^```([A-Za-z0-9_]*)[ \t]*\r?\n([\s\S]*?)```[ \t]*$/.exec(trimmed);
let body = trimmed;
if (fence) {
  const lang = fence[1].toLowerCase();
  if (lang !== 'json' && lang !== 'jsonc') fail(`planner fence must be json or jsonc, got "${fence[1] || '(none)'}"`);
  body = fence[2].trim();
}
if (body.startsWith('[')) {
  try { parsedIds = JSON.parse(body); }
  catch { fail('createdIds JSON is invalid'); }
  if (!Array.isArray(parsedIds)) fail('createdIds JSON must be an array');
} else if (body.startsWith('{')) {
  let plan;
  try { plan = JSON.parse(body); }
  catch { fail('planner JSON is invalid'); }
  if (plan?.action === 'needsLeadDecision') parsedIds = [];
  else {
    parsedIds = plan?.createdIds;
    if (!Array.isArray(parsedIds)) fail('planner JSON must contain a createdIds array');
  }
} else {
  if (fence) fail('fenced planner output must be a JSON array or object');
  // Bare form is a csv/whitespace id list only: every token must already be a valid id, so prose fails here.
  const tokens = trimmed.split(/[,\s]+/).filter(Boolean);
  const bad = tokens.find((token) => !/^[A-Za-z0-9._-]+$/.test(token));
  if (bad) fail(`planner output is neither JSON nor an id list (offending token: "${bad}")`);
  parsedIds = tokens;
}
const ids = [...new Set(parsedIds.map((id) => String(id).trim()).filter(Boolean))];
if (ids.length > maxTasks) fail(`created ${ids.length} ids, limit is ${maxTasks}`);
for (const id of ids) {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) fail(`unsafe task id ${id}`);
}
fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
const releaseQueueLock = acquireQueueLock(config.queuePath);
process.once('exit', releaseQueueLock);
let queue;
try { queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8')); }
catch (error) { fail(`cannot read queue ${config.queuePath}: ${error.message}`); }
if (!queue || typeof queue !== 'object' || Array.isArray(queue)) fail(`queue ${config.queuePath} is not a JSON object`);
queue.pending = Array.isArray(queue.pending) ? queue.pending.map(String) : [];
queue.active = Array.isArray(queue.active) ? queue.active.map(String) : [];
queue.completed = Array.isArray(queue.completed) ? queue.completed.map(String) : [];
queue.skipped = Array.isArray(queue.skipped) ? queue.skipped : [];
const seen = new Set([...queue.pending, ...queue.active, ...queue.completed]);
const [bin, ...prefix] = (String(config.bdBin || 'bd').match(/"[^"]*"|'[^']*'|\S+/g) || ['bd']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
const bd = (args) => spawnSync(bin, [...prefix, ...args], {
  cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000,
});
const applied = [];
const skipped = [];
for (const id of ids) {
  const shown = bd(['show', id, '--json']);
  if (shown.error || shown.status !== 0) fail(`bd show ${id} failed: ${shown.stderr || shown.error?.message || 'unknown error'}`);
  let row;
  try { row = JSON.parse(shown.stdout); } catch { fail(`invalid bd show JSON for ${id}`); }
  row = Array.isArray(row) ? row[0] : row;
  const description = String(row?.description || '');
  const eligible = row?.id === id && row.status !== 'closed'
    && /(?:Files:|Файлы:)/.test(description) && description.includes('Acceptance:');
  const parent = (row?.dependencies || []).some((dep) =>
    (dep?.id === epicId || dep?.dependency?.id === epicId)
    && (dep?.type === 'parent-child' || dep?.dependency_type === 'parent-child'));
  if (!eligible || !parent) {
    queue.skipped.push({ id, reason: 'not an eligible open epic child' });
    skipped.push(id);
    continue;
  }
  if (seen.has(id)) { skipped.push(id); continue; }
  const labeled = bd(['label', 'add', id, 'tf-queued']);
  if (labeled.error || labeled.status !== 0) fail(`bd label add ${id} failed: ${labeled.stderr || labeled.error?.message || 'unknown error'}`);
  queue.pending.push(id);
  seen.add(id);
  applied.push(id);
}
fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
writeQueue(config.queuePath, queue);
const artifact = { epicId, applied, skipped, pending: queue.pending.length, generatedAt: new Date().toISOString() };
fs.mkdirSync(path.dirname(config.epicPlanApplyPath), { recursive: true });
fs.writeFileSync(config.epicPlanApplyPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify(artifact)}\n`);
