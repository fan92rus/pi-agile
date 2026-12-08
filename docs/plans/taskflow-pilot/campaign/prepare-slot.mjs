#!/usr/bin/env node
/** Select the next queued br leaf and return its inline flow def. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { acquireQueueLock } from './queue-lock.mjs';
import { buildQueuedLeafDef } from '../mvp/scripts/inline-leaf.mjs';

const fail = (message) => { console.error(`PREPARE SLOT FAIL: ${message}`); process.exit(1); };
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
const slash = (p) => String(p).replaceAll('\\', '/');
const [configPath, slotArg] = process.argv.slice(2);
const slotIndex = Number(slotArg || 0);
if (!configPath || !Number.isInteger(slotIndex) || slotIndex < 0) fail('usage: node prepare-slot.mjs <config.json> <slotIndex>');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (!Array.isArray(config.slots) || slotIndex >= config.slots.length) fail(`slot index ${slotIndex} is outside the configured slot pool`);
const idleDef = () => ({
  name: `tf-dynamic-idle-${config.name || 'campaign'}-${slotIndex}`,
  phases: [{
    id: 'idle', type: 'script', cwd: slash(config.repo),
    run: ['node', '-e', 'console.log("IDLE")'], final: true,
  }],
});
fs.mkdirSync(path.dirname(config.queuePath), { recursive: true });
const releaseQueueLock = acquireQueueLock(config.queuePath);
process.once('exit', releaseQueueLock);
let queue;
try { queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8')); }
catch (error) { fail(`cannot read queue ${config.queuePath}: ${error.message}`); }
if (!queue || typeof queue !== 'object' || Array.isArray(queue)) fail(`queue ${config.queuePath} is not a JSON object`);
const [bin, ...prefix] = (String(config.brBin || 'br').match(/"[^"]*"|'[^']*'|\S+/g) || ['br']).map((part) => part.replace(/^(['"])(.*)\1$/, '$2'));
const br = (args) => spawnSync(bin, [...prefix, ...args], {
  cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000,
});

// Resolve lead decisions before selecting work. A parked task stays invisible
// until the leading agent writes <decisionDir>/<taskId>.json.
const decisionDir = config.decisionDir || path.join(config.flowProjectRoot || config.repo, '.pi', 'taskflows', 'lead-decisions');
if (fs.existsSync(decisionDir)) {
  for (const file of fs.readdirSync(decisionDir).filter((name) => name.endsWith('.json')).sort()) {
    let decision;
    try { decision = JSON.parse(fs.readFileSync(path.join(decisionDir, file), 'utf8')); }
    catch { fail(`invalid lead decision file ${file}`); }
    const taskId = String(decision.taskId || path.basename(file, '.json'));
    if (!/^[A-Za-z0-9._-]+$/.test(taskId)) fail(`unsafe lead decision task id ${taskId}`);
    for (const args of [
      ['label', 'remove', taskId, 'tf-needs-lead'],
      ['label', 'add', taskId, 'tf-queued'],
      ['update', taskId, '--append-notes', `Lead decision: ${String(decision.instructions || decision.decision || 'approved')}`],
    ]) {
      const applied = br(args);
      if (applied.error || applied.status !== 0) {
        fail(`lead decision br ${args.join(' ')} failed: ${applied.stderr || applied.error?.message || 'unknown error'}`);
      }
    }
    if (!queue.pending.includes(taskId) && !queue.active.includes(taskId) && !queue.completed.includes(taskId)) {
      queue.pending.push(taskId);
    }
    fs.renameSync(path.join(decisionDir, file), path.join(decisionDir, `${file}.applied`));
  }
}

const eligible = (row) => {
  const description = String(row?.description || '');
  return row?.id && row.status !== 'closed'
    && /(?:Files:|Файлы:)/.test(description) && description.includes('Acceptance:');
};
queue.skipped = Array.isArray(queue.skipped) ? queue.skipped : [];
queue.pending = [...new Set(queue.pending.map(String))];
queue.active = [...new Set(queue.active.map(String))];
queue.completed = [...new Set(queue.completed.map(String))];
const skip = (id, reason) => {
  if (!queue.skipped.some((row) => row.id === id)) queue.skipped.push({ id, reason });
};
let issue = null;
while (queue.pending.length) {
  const candidate = String(queue.pending[0]);
  const shown = br(['show', candidate, '--json']);
  if (shown.error || shown.status !== 0) {
    queue.pending.shift();
    skip(candidate, shown.stderr || shown.error?.message || 'br show failed');
    continue;
  }
  let parsed;
  try { parsed = JSON.parse(shown.stdout); } catch {
    queue.pending.shift();
    skip(candidate, 'invalid br show JSON');
    continue;
  }
  const row = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!eligible(row)) {
    queue.pending.shift();
    skip(candidate, 'not an eligible open code leaf');
    continue;
  }
  queue.pending.shift();
  issue = row;
  break;
}

const base = { slot: slotIndex, phaseId: `leaf-slot-${slotIndex}`, taskId: null, ready: false };
if (!issue) {
  writeQueue(config.queuePath, queue);
  const artifact = { ...base, repo: config.repo, worktreeCwd: '', branch: '', filesHint: '', acceptanceFile: '', criteriaFile: '' };
  fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[slotIndex]}.json`), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ ...artifact, def: idleDef() })}\n`);
  process.exit(0);
}

const taskId = String(issue.id);
if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(taskId)) fail(`unsafe br id: ${taskId}`);
const packetDir = path.join(config.repo, '.pi', 'taskflows', 'task-packets', taskId);
const acceptanceFile = path.join(packetDir, 'acceptance.md');
const criteriaFile = path.join(packetDir, 'criteria.md');
const name = config.name || 'campaign';
const worktreeCwd = path.join(config.worktreeRoot, name, `slot-${slotIndex}`);
const slug = `${taskId}-s${slotIndex}`;
const branch = `${config.branchPrefix}/${slug}`;
const sessionId = `tf-leaf-${slug}-worker`;
const reviewerCorrectnessSessionId = `tf-leaf-${slug}-reviewer-correctness`;
const reviewerGuardrailsSessionId = `tf-leaf-${slug}-reviewer-guardrails`;
let built;
try {
  built = await buildQueuedLeafDef({ id: taskId, title: issue.title || '', description: issue.description || '' }, {
    values: {
      repo: slash(config.repo), worktreeCwd: slash(worktreeCwd), branch,
      acceptanceFile: slash(acceptanceFile), criteriaFile: slash(criteriaFile),
      brBin: config.brBin || 'br', mergeLock: slash(config.mergeLock || ''), testCommand: config.testCommand || 'npm test',
      flowProjectRoot: slash(config.flowProjectRoot || config.repo),
      sessionId, reviewerCorrectnessSessionId, reviewerGuardrailsSessionId,
      plannerModel: config.plannerModel || 'openai-codex/gpt-6-luna',
      plannerSessionId: `${config.plannerSessionId || `tf-campaign-planner-${name}`}-s${slotIndex}`,
      queueParent: config.queueParent || '', queuePath: slash(config.queuePath), roundDigest: config.roundDigest || '',
    },
    reviewerModel: config.reviewerModel,
    maxCycles: Number(config.maxCycles ?? 10),
    reuseReviewerSession: String(config.reuseReviewerSession) === 'true',
  });
} catch (error) {
  fail(`could not build inline leaf ${taskId}: ${error.message}`);
}
const { def, filesHint } = built;
const artifact = {
  ...base,
  taskId,
  ready: true,
  repo: config.repo,
  worktreeCwd,
  branch,
  filesHint,
  acceptanceFile,
  criteriaFile,
  sessionId,
  reviewerCorrectnessSessionId,
  reviewerGuardrailsSessionId,
};
queue.active.push(taskId);
writeQueue(config.queuePath, queue);
fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[slotIndex]}.json`), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify({ ...artifact, def })}\n`);
