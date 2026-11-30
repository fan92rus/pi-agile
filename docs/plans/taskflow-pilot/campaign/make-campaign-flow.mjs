#!/usr/bin/env node
/**
 * Build a campaign flow from bd leaves by reusing the generated one-task MVP.
 *
 * static mode: one saved leaf flow per initial leaf.
 * dynamic mode: a static chain of slots; prepare emits a task-specific leaf
 * def at runtime and the leaf phase executes it with defTrusted.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const fail = (message) => { console.error(`make-campaign-flow: ${message}`); process.exit(1); };
const slash = (p) => String(p).replaceAll('\\', '/');
export function buildLaunchPlan(flow, taskIds, ownership = 'detached') {
  if (!['session', 'detached'].includes(ownership)) throw new Error('ownership must be session or detached');
  return { flow, args: { taskIds: taskIds.join(',') }, ownership };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) fail(`unexpected argument: ${key}`);
    const name = key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) fail(`missing value for ${key}`);
    opts[name] = value;
    i += 1;
  }
  return opts;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const campaignDir = here;
const pilotDir = path.resolve(campaignDir, '..');
const leafGenerator = slash(path.join(pilotDir, 'mvp', 'scripts', 'make-task-flow.mjs'));
const reportScript = slash(path.join(campaignDir, 'report.mjs'));
const dynamicReportScript = slash(path.join(campaignDir, 'dynamic-report.mjs'));
const queueInitScript = slash(path.join(campaignDir, 'queue-init.mjs'));
const epicContextScript = slash(path.join(campaignDir, 'epic-context.mjs'));
const epicPlanApplyScript = slash(path.join(campaignDir, 'epic-plan-apply.mjs'));
const epicPlanCommitScript = slash(path.join(campaignDir, 'epic-plan-commit.mjs'));
const prepareSlotScript = slash(path.join(campaignDir, 'prepare-slot.mjs'));
const flowProjectRoot = slash(path.resolve(campaignDir, '../../../..'));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
const opts = parseArgs(process.argv.slice(2));
const repo = slash(path.resolve(opts.repo || process.cwd()));
const workerModel = opts.workerModel || 'openai-codex/gpt-6-luna';
const bdBin = opts.bdBin || (process.platform === 'win32' ? 'C:/tools/bd.exe' : 'bd');
const worktreeRoot = slash(path.resolve(opts.worktreeRoot || path.join(path.parse(repo).root, 'tmp', 'tf-campaign-worktrees')));
const mode = opts.mode || 'static';
if (!['static', 'dynamic'].includes(mode)) fail('--mode must be static or dynamic');
const branchPrefix = opts.branchPrefix || 'tf-campaign';
const testCommand = opts.testCommand || 'npm test';
const maxCycles = Number(opts.maxCycles || 3);
if (!Number.isInteger(maxCycles) || maxCycles < 1 || maxCycles > 20) fail('--maxCycles must be an integer from 1 to 20');
const slots = Number(opts.slots || 10);
if (!Number.isInteger(slots) || slots < 1 || slots > 50) fail('--slots must be an integer from 1 to 50');
const reuseReviewerSession = String(opts.reuseReviewerSession || 'false');
if (!['true', 'false'].includes(reuseReviewerSession)) fail('--reuseReviewerSession must be true or false');
const reviewerModel = opts.reviewerModel || 'opencode-go/hy4-flash-free';
const plannerModel = opts.plannerModel || 'openai-codex/gpt-6-luna';
const plannerSessionId = opts.plannerSessionId || `tf-campaign-planner-${opts.name || 'tf-campaign-mvp'}`;
const roundDigest = opts.roundDigest || '';
const planEpic = String(opts.planEpic || 'false');
if (!['true', 'false'].includes(planEpic)) fail('--planEpic must be true or false');
const planEpicEnabled = planEpic === 'true';
const maxEpicTasks = opts.maxEpicTasks === undefined ? 8 : Number(opts.maxEpicTasks);
if (!Number.isInteger(maxEpicTasks) || maxEpicTasks < 1 || maxEpicTasks > 20) fail('--maxEpicTasks must be an integer from 1 to 20');
if (planEpicEnabled && !opts.epic) fail('planEpic requires --epic');
if (planEpicEnabled && mode !== 'dynamic') fail('planEpic requires --mode dynamic');
for (const [label, value] of [['--reviewerModel', reviewerModel], ['--plannerModel', plannerModel]]) {
  if (!/^[^\s]+$/.test(value)) fail(`${label} must be a non-empty model id without whitespace`);
}
const concurrency = Number(opts.concurrency || 3);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) fail('--concurrency must be an integer from 1 to 4');
if (mode === 'dynamic' && concurrency !== 1) fail('--concurrency must be 1 in dynamic mode');
const repoKey = createHash('sha256').update(repo).digest('hex').slice(0, 12);
const mergeLock = slash(path.resolve(opts.mergeLock || path.join(os.tmpdir(), `tf-leaf-mvp-merge-${repoKey}.lock`)));
const name = opts.name || 'tf-campaign-mvp';
if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(name)) fail('--name contains unsafe characters');
const out = slash(path.resolve(opts.out || path.join(repo, '.pi', 'taskflows', `${name}.json`)));
const launchPlanPath = opts.launchPlan ? slash(path.resolve(opts.launchPlan)) : null;
const launchOwnership = opts.launchOwnership || 'detached';
if (!['session', 'detached'].includes(launchOwnership)) fail('--launchOwnership must be session or detached');

const bdParts = bdBin.match(/\S+/g) || ['bd'];
function bd(args) {
  const result = spawnSync(bdParts[0], [...bdParts.slice(1), ...args], {
    cwd: repo, encoding: 'utf8', shell: false, windowsHide: true,
  });
  if (result.error || result.status !== 0) fail(`bd ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout;
}
function eligible(row) {
  const description = String(row?.description || '');
  return row?.id && row?.status !== 'closed' && /(?:Files:|Файлы:)/.test(description) && description.includes('Acceptance:');
}

if (opts.tasks && opts.epic) fail('--tasks and --epic cannot be used together');
let tasks;
if (opts.tasks) {
  const taskIds = [...new Set(opts.tasks.split(',').map((id) => id.trim()).filter(Boolean))];
  tasks = taskIds.map((id) => {
      try { return JSON.parse(bd(['show', id, '--json'])); }
      catch { fail(`invalid bd show JSON for ${id}`); }
    })
    .map((row) => Array.isArray(row) ? row[0] : row);
} else if (opts.epic) {
  let children;
  try { children = JSON.parse(bd(['children', opts.epic, '--json'])); }
  catch { fail(`bd children returned invalid JSON for ${opts.epic}`); }
  tasks = (Array.isArray(children) ? children : []).filter((row) => row?.id).filter((row) => {
    let descendants;
    try { descendants = JSON.parse(bd(['children', String(row.id), '--json'])); }
    catch { fail(`bd children returned invalid JSON for ${row.id}`); }
    return Array.isArray(descendants) && descendants.length === 0 && eligible(row);
  });
} else {
  let rows;
  try { rows = JSON.parse(bd(['ready', '--json'])); }
  catch { fail('bd ready returned invalid JSON'); }
  tasks = (Array.isArray(rows) ? rows : []).filter(eligible);
}
for (const row of tasks) {
  if (!eligible(row)) fail(`task ${row?.id || '?'} is not an eligible code leaf`);
}
if (!tasks.length && !planEpicEnabled) fail('no eligible bd leaves found');
const taskIds = tasks.map((row) => String(row.id));
for (const taskId of taskIds) {
  if (!/^(?!\.\.?$)[A-Za-z0-9._-]+$/.test(taskId)) fail(`unsafe task id: ${taskId}`);
}

let queueParent = opts.queueParent || opts.epic || '';
if (!queueParent && tasks[0]?.dependencies) {
  const parent = tasks[0].dependencies.find((dep) => dep?.type === 'parent-child' || dep?.dependency_type === 'parent-child');
  if (parent?.id) queueParent = String(parent.id);
}

fs.mkdirSync(path.join(path.parse(out).dir), { recursive: true });
const phases = [];
const flowArgs = {
  taskIds: {
    type: 'string',
    default: taskIds.join(','),
    description: 'CSV of initial campaign task ids',
  },
};

if (mode === 'static') {
  for (const taskId of taskIds) {
    const leafFlowName = `tf-leaf-mvp-${name}-${taskId}`;
    const worktree = slash(path.join(worktreeRoot, taskId));
    const genArgs = [
      '--taskId', taskId,
      '--flowName', leafFlowName,
      '--repo', repo,
      '--worktree', worktree,
      '--branch', `${branchPrefix}/${taskId}`,
      '--bdBin', bdBin,
      '--mergeLock', mergeLock,
      '--testCommand', testCommand,
      '--maxCycles', String(maxCycles),
      '--reuseReviewerSession', reuseReviewerSession,
      '--reviewerModel', reviewerModel,
      '--plannerModel', plannerModel,
      '--workerModel', workerModel,
    ];
    if (opts.plannerSessionId) genArgs.push('--plannerSessionId', plannerSessionId);
    else if (concurrency === 1) genArgs.push('--plannerSessionId', `${plannerSessionId}-s0`);
    if (roundDigest) genArgs.push('--roundDigest', roundDigest);
    if (queueParent) genArgs.push('--queueParent', queueParent);
    genArgs.push('--out', slash(path.join(repo, '.pi', 'taskflows', `${leafFlowName}.json`)));
    const generated = spawnSync(process.execPath, [leafGenerator, ...genArgs], { cwd: repo, encoding: 'utf8' });
    if (generated.error || generated.status !== 0) fail(`leaf generator failed for ${taskId}: ${(generated.stderr || generated.error?.message || '').trim()}`);
    phases.push({
      id: `leaf-${taskId}`,
      type: 'flow',
      use: leafFlowName,
      with: { repo, worktreeCwd: worktree },
      output: 'json',
    });
  }
  phases.push({
    id: 'campaign-report',
    type: 'script',
    run: ['node', reportScript, repo, '{args.taskIds}', name, flowProjectRoot],
    timeout: 60000,
    dependsOn: phases.map((phase) => phase.id),
    final: true,
  });
} else {
  const slotArtifactDir = slash(path.join(repo, '.pi', 'taskflows', `slots-${name}`));
  const dynamicDefDir = slash(path.join(flowProjectRoot, '.pi', 'taskflows', `dynamic-defs-${name}`));
  const queuePath = slash(path.join(repo, '.pi', 'taskflows', 'state', `queue-${name}.json`));
  const decisionDir = slash(path.join(flowProjectRoot, '.pi', 'taskflows', 'lead-decisions'));
  const configPath = slash(path.join(slotArtifactDir, 'config.json'));
  const epicContextPath = slash(path.join(slotArtifactDir, 'epic-context.json'));
  const epicPlanApplyPath = slash(path.join(slotArtifactDir, 'epic-plan-apply.json'));
  const slotsNames = Array.from({ length: slots }, (_, index) => `tf-dynamic-slot-${name}-${index}`);
  const config = {
    name, mode, repo, bdBin, worktreeRoot, branchPrefix, testCommand, maxCycles,
    slots: slotsNames, slotsCount: slots, reuseReviewerSession, reviewerModel,
    plannerModel, plannerSessionId, roundDigest, mergeLock, queueParent, queuePath, decisionDir, flowProjectRoot,
    leafGenerator, queueInitScript, epicContextScript, epicPlanApplyScript, epicPlanCommitScript, prepareSlotScript, dynamicReportScript,
    slotArtifactDir, dynamicDefDir, initialTasks: taskIds,
    planEpic: planEpicEnabled, epicId: opts.epic || '', epicContextPath, epicPlanApplyPath, maxEpicTasks,
  };
  fs.mkdirSync(slotArtifactDir, { recursive: true });
  fs.mkdirSync(dynamicDefDir, { recursive: true });
  fs.mkdirSync(decisionDir, { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  flowArgs.configPath = { type: 'string', default: configPath, description: 'dynamic campaign config' };
  if (planEpicEnabled) {
    flowArgs.epicId = { type: 'string', default: opts.epic, description: 'epic decomposed at campaign start' };
    flowArgs.epicContextPath = { type: 'string', default: epicContextPath, description: 'read-only epic planning context' };
    flowArgs.epicPlanApplyPath = { type: 'string', default: epicPlanApplyPath, description: 'epic plan application artifact' };
  }
  phases.push({
    id: 'queue-init',
    type: 'script',
    run: ['node', queueInitScript, configPath],
    timeout: 60000,
  });
  let previous = 'queue-init';
  if (planEpicEnabled) {
    phases.push({
      id: 'epic-context',
      type: 'script',
      run: ['node', epicContextScript, configPath],
      timeout: 60000,
      dependsOn: [previous],
    });
    previous = 'epic-context';
    phases.push({
      id: 'epic-plan',
      type: 'agent',
      agent: 'worker',
      model: plannerModel,
      cwd: repo,
      timeout: 600000,
      tools: ['read', 'grep', 'find', 'ls', 'bash', 'contact_supervisor'],
      session: { id: `${plannerSessionId}-epic`, cleanup: 'keep' },
      supervisor: { target: 'parent', timeoutMs: 600000 },
      idempotent: false,
      output: 'json',
      expect: {
        type: 'object',
        required: ['action', 'createdIds'],
        properties: {
          action: { type: 'string', enum: ['ready', 'needsLeadDecision'] },
          createdIds: { type: 'array' },
          dependencies: { type: 'array' },
          reason: { type: 'string' },
        },
      },
      dependsOn: [previous],
      task: [
        'You are a trusted epic planner at campaign start. Read the deterministic context at ' + epicContextPath + '.',
        'Use bash and bd to inspect EPIC ID ' + opts.epic + ' with `bd show ' + opts.epic + ' --json`, `bd children ' + opts.epic + ' --json`, and `bd ready --json`.',
        'Search existing open and closed children by title before creating anything; update an existing open task rather than duplicating the same work.',
        'Create only missing leaves under --parent ' + opts.epic + ' with `bd create --title ... -d ... --json`. Every description must contain Files: (or Файлы:) and Acceptance:.',
        'Never create files in the repo root and never redirect output to a file named `-`; write any temporary artifacts only under the OS temp directory.',
        'Link related work with `bd dep add <issue-id> <blocker-id>` where appropriate. Do not close or reopen any issue, commit, push, or edit .beads/ manually.',
        'Create at most MAX TASKS: ' + maxEpicTasks + '. If the epic is already covered, return ready with empty createdIds.',
        'Return createdIds in JSON; a deterministic script phase applies them to the campaign queue. Do not hand-edit the queue file.',
        'Before creating, linking or rewording any task, use contact_supervisor with reason need_decision to agree important product/architecture decisions, ambiguous scope, duplicate work, and unclear Files:/Acceptance: boundaries. Ask one concise question with options and your recommendation, wait for the answer, then continue in the same turn; do not ask about trivia.',
        'Return JSON only with action ready/needsLeadDecision, createdIds, dependencies and reason. Optional learned/leadQuestion may be any JSON shape.',
        'ROUND DIGEST: ' + roundDigest,
      ].join('\n'),
    });
    phases.push({
      id: 'epic-plan-apply',
      type: 'script',
      run: ['node', epicPlanApplyScript, configPath, '{steps.epic-plan.output}'],
      timeout: 60000,
      dependsOn: ['epic-plan'],
    });
    previous = 'epic-plan-apply';
    phases.push({
      id: 'epic-plan-commit',
      type: 'script',
      run: ['node', epicPlanCommitScript, configPath],
      timeout: 60000,
      dependsOn: [previous],
    });
    previous = 'epic-plan-commit';
  }
  for (let index = 0; index < slots; index += 1) {
    const prepareId = `prepare-slot-${index}`;
    const leafId = `leaf-slot-${index}`;
    phases.push({
      id: prepareId,
      type: 'script',
      run: ['node', prepareSlotScript, configPath, String(index)],
      timeout: 300000,
      dependsOn: [previous],
    });
    const ref = (field) => `{steps.${prepareId}.json.${field}}`;
    phases.push({
      id: leafId,
      type: 'flow',
      def: ref('def'),
      defTrusted: true,
      output: 'json',
      dependsOn: [prepareId],
    });
    previous = leafId;
  }
  phases.push({
    id: 'campaign-report',
    type: 'script',
    run: ['node', dynamicReportScript, configPath],
    timeout: 60000,
    dependsOn: [previous],
    final: true,
  });
}

const campaignJson = `${JSON.stringify({
  name,
  concurrency: mode === 'dynamic' ? 1 : concurrency,
  strictInterpolation: false,
  args: flowArgs,
  phases,
}, null, 2)}\n`;
fs.writeFileSync(out, campaignJson, 'utf8');
const hostCampaignPath = slash(path.join(flowProjectRoot, '.pi', 'taskflows', `${name}.json`));
if (out !== hostCampaignPath) {
  fs.mkdirSync(path.dirname(hostCampaignPath), { recursive: true });
  fs.writeFileSync(hostCampaignPath, campaignJson, 'utf8');
}
const launchPlan = launchPlanPath ? buildLaunchPlan(name, taskIds, launchOwnership) : null;
if (launchPlanPath) {
  fs.mkdirSync(path.dirname(launchPlanPath), { recursive: true });
  fs.writeFileSync(launchPlanPath, `${JSON.stringify(launchPlan, null, 2)}\n`, 'utf8');
}
console.log(JSON.stringify({
  flow: out,
  launchPlan,
  name,
  mode,
  tasks: taskIds,
  slots: mode === 'dynamic' ? slots : null,
  concurrency: mode === 'dynamic' ? 1 : concurrency,
  maxCycles,
  maxEpicTasks: planEpicEnabled ? maxEpicTasks : null,
  reuseReviewerSession,
  reviewerModel,
  plannerModel,
  planEpic: planEpicEnabled,
  epicId: opts.epic || null,
  queueParent,
  flowProjectRoot,
  worktreeRoot,
  mergeLock,
}, null, 2));
}
