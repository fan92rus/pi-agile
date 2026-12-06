#!/usr/bin/env node
/** Summarize the dynamic campaign from slot artifacts. */
import fs from 'node:fs';
import path from 'node:path';
import { writeCampaignReport } from './report.mjs';

const fail = (message) => { console.error(`DYNAMIC REPORT FAIL: ${message}`); process.exit(1); };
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
function campaignArtifactPath(config) {
  return path.join(config.repo, '.pi', 'taskflows', 'results', `campaign-${config.name}.json`);
}
const [configPath] = process.argv.slice(2);
if (!configPath) fail('usage: node dynamic-report.mjs <config.json>');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const queuePath = config.queuePath;
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
let queue = {};
if (fs.existsSync(queuePath)) {
  try { queue = JSON.parse(fs.readFileSync(queuePath, 'utf8')); }
  catch (error) { fail(`cannot read queue ${queuePath}: ${error.message}`); }
  if (!isPlainObject(queue)) fail(`queue ${queuePath} is not a JSON object`);
}
// A corrupt artifact must never read as merged: blockers has to be a real (empty) array and the
// result itself has to be an object — a string/number here used to be able to flip a failed
// leaf into ok (pi-agile-7c6.4).
const isMerged = (result) => isPlainObject(result) && result.status === 'merged' && result.merged === true
  && result.bdClosed === true && !result.needsAttention
  && (result.blockers === undefined || (Array.isArray(result.blockers) && result.blockers.length === 0));
const resultsDir = path.join(config.repo, '.pi', 'taskflows', 'results');
const recordArtifactFailure = (id, resultFile, error, raw) => {
  // An explicit artifact-error entry replaces the corrupt file and the id leaves queue.active
  // only into queue.failed: a corrupt result can never silently drop the id, and the queue can
  // never stay stuck without a visible reason (pi-agile-7c6.4).
  const failed = { status: 'failed', taskId: id, error, details: String(error), ...(raw === undefined ? {} : { invalidResult: raw }) };
  try { fs.writeFileSync(resultFile, `${JSON.stringify(failed, null, 2)}\n`, 'utf8'); }
  catch (writeError) { console.error(`DYNAMIC REPORT: cannot rewrite ${resultFile}: ${writeError.message}`); }
  queue.active = (queue.active || []).filter((active) => active !== id);
  queue.failed = queue.failed || [];
  if (!queue.failed.includes(id)) queue.failed.push(id);
};
for (const id of [...(queue.active || [])]) {
  const resultFile = path.join(resultsDir, `${id}.json`);
  if (!fs.existsSync(resultFile)) continue;
  let raw;
  let result;
  try { raw = fs.readFileSync(resultFile, 'utf8'); result = JSON.parse(raw); } catch (error) {
    recordArtifactFailure(id, resultFile, 'invalid result JSON', raw);
    continue;
  }
  if (!isPlainObject(result)) {
    // Valid JSON that is not an object (null, 42, "text") is a corrupt artifact, not a leaf
    // result: it used to fall through isMerged and leave the id stuck in queue.active.
    recordArtifactFailure(id, resultFile, 'result artifact is not a JSON object', raw);
    continue;
  }
  if (!isMerged(result)) continue;
  queue.active = (queue.active || []).filter((active) => active !== id);
  queue.completed = queue.completed || [];
  if (!queue.completed.includes(id)) queue.completed.push(id);
}
if (fs.existsSync(queuePath)) writeQueue(queuePath, queue);
const queueState = {
  pending: queue.pending || [],
  active: queue.active || [],
  completed: queue.completed || [],
  skipped: queue.skipped || [],
};
// Corrupt artifacts move ids into queue.failed; surface them so the summary never hides why an
// id left the active queue.
if ((queue.failed || []).length) queueState.failed = queue.failed;
const taskIds = [];
const usageMap = {};
const failedSlots = [];
for (const slotName of config.slots || []) {
  const file = path.join(config.slotArtifactDir, `${slotName}.json`);
  if (!fs.existsSync(file)) continue;
  let artifact;
  try { artifact = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    // A half-written or unreadable slot file must not kill the report after every leaf
    // finished: record an explicit failed-slot diagnostic (file + parse error) and keep
    // reporting the remaining slots (pi-agile-7c6.4).
    failedSlots.push({ slot: slotName, file, error: `unreadable slot artifact: ${error.message}` });
    continue;
  }
  if (!isPlainObject(artifact)) {
    failedSlots.push({ slot: slotName, file, error: 'slot artifact is not a JSON object' });
    continue;
  }
  if (!artifact.taskId) continue;
  taskIds.push(artifact.taskId);
  usageMap[artifact.taskId] = artifact.phaseId || `leaf-slot-${artifact.slot}`;
}
if (!taskIds.length) {
  const empty = { status: 'failed', tasks: [], tokens: { fresh: 0, cacheRead: 0 }, queue: queueState, reason: 'no dynamic slot selected a task' };
  if (failedSlots.length) {
    empty.failedSlots = failedSlots;
    empty.reason = `${empty.reason}; unreadable slot artifacts: ${failedSlots.map((row) => row.file).join(', ')}`;
  }
  const output = `${JSON.stringify(empty, null, 2)}\n`;
  fs.mkdirSync(path.join(config.repo, '.pi', 'taskflows', 'results'), { recursive: true });
  fs.writeFileSync(path.join(config.repo, '.pi', 'taskflows', 'results', `campaign-${config.name}.json`), output, 'utf8');
  process.stdout.write(output);
  process.exit(1);
}
const { summary, failed } = writeCampaignReport({
  repo: config.repo,
  taskIds,
  campaignName: config.name,
  flowRoot: config.flowProjectRoot,
  usageMap,
});
summary.queue = queueState;
if (failedSlots.length) {
  summary.failedSlots = failedSlots;
  summary.status = 'failed';
  const slotReason = `unreadable slot artifacts: ${failedSlots.map((row) => row.file).join(', ')}`;
  summary.reason = summary.reason ? `${summary.reason}; ${slotReason}` : slotReason;
}
let appliedIds = [];
if (config.epicPlanApplyPath && fs.existsSync(config.epicPlanApplyPath)) {
  try {
    const applyArtifact = JSON.parse(fs.readFileSync(config.epicPlanApplyPath, 'utf8'));
    appliedIds = Array.isArray(applyArtifact.applied) ? [...new Set(applyArtifact.applied.map(String))] : [];
  } catch {
    summary.status = 'failed';
    summary.reason = 'epic-plan-apply artifact is invalid JSON';
  }
}
const missingAppliedResults = appliedIds.filter((id) => {
  const resultFile = path.join(resultsDir, `${id}.json`);
  if (!fs.existsSync(resultFile)) return true;
  try { return !isMerged(JSON.parse(fs.readFileSync(resultFile, 'utf8'))); }
  catch { return true; }
});
if (missingAppliedResults.length) {
  summary.status = 'failed';
  summary.reason = `applied task ids lack merged results: ${missingAppliedResults.join(', ')}`;
}
if (queueState.pending.length || queueState.active.length || queueState.skipped.length) {
  summary.status = 'failed';
  const queueReason = `campaign queue is not clean: ${queueState.pending.length} pending, ${queueState.active.length} active, ${queueState.skipped.length} skipped`;
  summary.reason = summary.reason ? `${summary.reason}; ${queueReason}` : queueReason;
} else if (summary.status === 'failed' && !summary.reason) {
  summary.reason = 'one or more leaf results failed';
}
const output = `${JSON.stringify(summary, null, 2)}\n`;
fs.writeFileSync(campaignArtifactPath(config), output, 'utf8');
process.stdout.write(output);
if (failed || summary.status === 'failed') process.exit(1);
