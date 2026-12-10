#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SAFE_ID = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;
function newestRunState(flowRoot, campaignName, runId = '') {
  if (!campaignName) return null;
  const dir = path.join(flowRoot || '.', '.pi', 'taskflows', 'runs', campaignName);
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!files.length) return null;
  // The fifth CLI arg is the campaign tailRunId used to scope result artifacts; the run-state
  // file is named after the Taskflow run id. Prefer an exact match, but fall back to the newest
  // state of this campaign when the ids differ (the normal detached-launch case).
  const chosen = files.find((file) => file.name === `${runId}.json`) ?? files[0];
  try { return JSON.parse(fs.readFileSync(path.join(dir, chosen.name), 'utf8')); } catch { return null; }
}
function tokensOf(result, usage) {
  const fresh = Number(result?.freshTokens ?? ((Number(usage?.input) || 0) + (Number(usage?.output) || 0))) || 0;
  const cacheRead = Number(result?.cacheReadTokens ?? (Number(usage?.cacheRead) || 0)) || 0;
  return { fresh, cacheRead };
}

/** Write the campaign summary artifact and return it. usageMap maps taskId -> run-state phase id. */
export function writeCampaignReport({ repo, taskIds, campaignName, flowRoot, usageMap = {}, runId = '' }) {
  const tasks = Array.isArray(taskIds) ? taskIds : String(taskIds || '').split(',').map((id) => id.trim()).filter(Boolean);
  if (campaignName && !SAFE_ID.test(campaignName)) throw new Error('campaignName must contain only letters, digits, dot, underscore or dash');
  if (tasks.some((taskId) => !SAFE_ID.test(taskId))) throw new Error('task ids must contain only letters, digits, dot, underscore or dash');
  const runState = newestRunState(flowRoot || repo, campaignName, runId);
  const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
  const rows = [];
  const tokens = { fresh: 0, cacheRead: 0 };
  let failed = tasks.length === 0;
  if (failed) rows.push({ status: 'invalid-task-list', reason: 'task list must contain at least one task' });
  for (const taskId of tasks) {
    const file = runId ? path.join(resultsDir, `${taskId}.${runId}.json`) : path.join(resultsDir, `${taskId}.json`);
    if (!fs.existsSync(file)) {
      const phaseId = usageMap[taskId] || `leaf-${taskId}`;
      const phase = runState?.phases?.[phaseId] || {};
      rows.push({ taskId, phaseId, status: 'missing', file,
        error: phase.error || null,
        stopReason: phase.stopReason || null,
        diagnostics: String(phase.diagnostics ?? phase.stderr ?? phase.error ?? '').split(/\r?\n/).filter(Boolean).slice(0, 5),
      });
      failed = true;
      continue;
    }
    let result;
    try { result = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch {
      rows.push({ taskId, status: 'invalid-json', file });
      failed = true;
      continue;
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      // Valid JSON that is not an object (null, 42, "text") is a corrupt artifact, not a leaf
      // result: it must fail the row explicitly, never throw and never read as merged.
      rows.push({ taskId, status: 'invalid-artifact', file, error: 'result artifact is not a JSON object' });
      failed = true;
      continue;
    }
    // blockers must be a real array: a string or number in a corrupt artifact used to be able
    // to turn a failed leaf into ok (pi-agile-7c6.4).
    const blockersEmpty = result.blockers === undefined || (Array.isArray(result.blockers) && result.blockers.length === 0);
    const ok = result.status === 'merged' && result.merged === true && result.brClosed === true
      && !result.needsAttention && blockersEmpty;
    if (!ok) failed = true;
    const phaseId = usageMap[taskId] || `leaf-${taskId}`;
    const phase = runState?.phases?.[phaseId] || {};
    const usage = phase.usage;
    const diagnostics = String(phase.diagnostics ?? phase.stderr ?? result.diagnostics ?? phase.error ?? result.error ?? '')
      .split(/\r?\n/).filter(Boolean).slice(0, 5);
    const hasUsage = Boolean(usage && typeof usage === 'object');
    const campaignTokens = hasUsage ? tokensOf({}, usage) : null;
    const leafTokens = hasUsage ? campaignTokens : tokensOf(result, null);
    if (hasUsage) {
      result.freshTokens = campaignTokens.fresh;
      result.cacheReadTokens = campaignTokens.cacheRead;
      fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    }
    tokens.fresh += leafTokens.fresh;
    tokens.cacheRead += leafTokens.cacheRead;
    rows.push({
      taskId,
      phaseId,
      file,
      status: result.status,
      ...(ok ? {} : {
        error: phase.error || result.error || null,
        stopReason: phase.stopReason || result.stopReason || null,
        diagnostics,
      }),
      commit: result.commit || null,
      merged: result.merged === true,
      brClosed: result.brClosed === true,
      needsAttention: result.needsAttention || null,
      blockers: Array.isArray(result.blockers) ? result.blockers : [],
      planning: result.planning || null,
      ...(result.resumedFrom ? { resumedFrom: result.resumedFrom } : {}),
      ...(result.operatorStash ? { operatorStash: result.operatorStash } : {}),
      tokens: leafTokens,
    });
  }
  // Integration ran after every leaf merged (see campaign/integration.mjs). A red or skipped
  // integration makes the campaign status non-merged and is named in the summary: a green summary
  // over a red integration suite would be a lie by omission. An empty runId cannot bind the
  // integration to this run (leaf results fall back to legacy <taskId>.json and the newest
  // run-state file), so integration is forced ok:false and the campaign cannot be merged.
  const integrationFile = path.join(resultsDir, 'campaign-integration.json');
  let integration = null;
  try { integration = JSON.parse(fs.readFileSync(integrationFile, 'utf8')); } catch { integration = null; }
  const integrationPhase = runState?.phases?.['campaign-integration'];
  // The fold applies only to campaigns that actually carry a campaign-integration phase in their
  // run state (the buildCampaignDef path). The legacy queue path (dynamic-report) has no such phase
  // and is left unfaild; the condition is the phase's presence, not a runId heuristic.
  const hasIntegrationPhase = Boolean(integrationPhase);
  const integrationRan = integrationPhase?.status === 'done'
    && Boolean(runId)
    && integration?.runId === runId;
  if (!integrationRan) {
    integration = {
      ok: false,
      reason: !integrationPhase || integrationPhase.status !== 'done'
        ? 'campaign-integration phase did not complete successfully in the current run'
        : 'campaign-integration artifact does not belong to the current run',
    };
  }
  const integrationFailed = hasIntegrationPhase && Boolean(integration) && integration.ok === false;
  if (integrationFailed) failed = true;
  // Operator WIP retained in a stash by a leaf merge (conflicted pop) must surface at the top:
  // the campaign can be 'merged' while the operator's own edits sit unrecovered in git stash.
  const operatorStashes = rows
    .filter((row) => row.operatorStash)
    .map((row) => ({ taskId: row.taskId, ...row.operatorStash }));
  const warnings = [];
  if (operatorStashes.length) {
    warnings.push(`${operatorStashes.length} leaf merge(s) could not restore operator WIP: it remains in the base repo's git stash (details in operatorStashes)`);
  }
  if (integrationFailed) {
    warnings.push(`integration did not pass in this run: ${integration.reason ?? 'see the integration field'}`);
  }
  const summary = {
    status: failed ? 'failed' : 'merged',
    ...(operatorStashes.length ? { operatorStashes } : {}),
    ...(warnings.length ? { warning: warnings.join(' | ') } : {}),
    tasks: rows, tokens, integration,
  };
  const output = JSON.stringify(summary, null, 2);
  if (campaignName) {
    fs.mkdirSync(resultsDir, { recursive: true });
    const shared = path.join(resultsDir, `campaign-${campaignName}.json`);
    fs.writeFileSync(shared, `${output}\n`);
    if (runId) fs.writeFileSync(path.join(resultsDir, `campaign-${campaignName}.${runId}.json`), `${output}\n`);
  }
  return { summary, failed };
}

function main() {
  const [repo, taskList, campaignName, flowRoot, runId] = process.argv.slice(2);
  if (!repo || !taskList) {
    console.error('usage: node report.mjs <repo> <taskId,taskId,...> [campaignName] [flowRoot]');
    process.exit(1);
  }
  try {
    const { summary, failed } = writeCampaignReport({ repo, taskIds: taskList, campaignName, flowRoot, runId });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (failed) process.exit(1);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
