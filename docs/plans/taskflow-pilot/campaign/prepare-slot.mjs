#!/usr/bin/env node
/** Select the next queued bd leaf and generate its leaf flow def at runtime. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { acquireQueueLock } from './queue-lock.mjs';

const fail = (message) => { console.error(`PREPARE SLOT FAIL: ${message}`); process.exit(1); };
const slash = (p) => String(p).replaceAll('\\', '/');
const [configPath, slotArg] = process.argv.slice(2);
const slotIndex = Number(slotArg || 0);
if (!configPath || !Number.isInteger(slotIndex) || slotIndex < 0) fail('usage: node prepare-slot.mjs <config.json> <slotIndex>');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (!Array.isArray(config.slots) || slotIndex >= config.slots.length) fail(`slot index ${slotIndex} is outside the configured slot pool`);
const dynamicDefDir = config.dynamicDefDir || path.join(config.flowProjectRoot || config.repo, '.pi', 'taskflows', `dynamic-defs-${config.name || 'campaign'}`);
fs.mkdirSync(dynamicDefDir, { recursive: true });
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
const queue = JSON.parse(fs.readFileSync(config.queuePath, 'utf8'));
const [bin, ...prefix] = String(config.bdBin || 'bd').match(/\S+/g) || ['bd'];
const bd = (args) => spawnSync(bin, [...prefix, ...args], {
  cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true,
});

// Resolve lead decisions before selecting work. A parked task stays invisible
// until the leading agent writes <decisionDir>/<taskId>.json.
const decisionDir = config.decisionDir || path.join(config.flowProjectRoot, '.pi', 'taskflows', 'lead-decisions');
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
      const applied = bd(args);
      if (applied.error || applied.status !== 0) {
        fail(`lead decision bd ${args.join(' ')} failed: ${applied.stderr || applied.error?.message || 'unknown error'}`);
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
  const shown = bd(['show', candidate, '--json']);
  if (shown.error || shown.status !== 0) {
    queue.pending.shift();
    skip(candidate, shown.stderr || shown.error?.message || 'bd show failed');
    continue;
  }
  let parsed;
  try { parsed = JSON.parse(shown.stdout); } catch {
    queue.pending.shift();
    skip(candidate, 'invalid bd show JSON');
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

function field(description, markers) {
  const found = markers
    .map((marker) => ({ marker, at: description.lastIndexOf(marker) }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => b.at - a.at)[0];
  if (!found) return '';
  const rest = description.slice(found.at + found.marker.length);
  const ends = ['Files:', 'Файлы:', 'Acceptance:', 'Метод измерения:']
    .map((marker) => rest.indexOf(marker)).filter((at) => at >= 0);
  return rest.slice(0, ends.length ? Math.min(...ends) : rest.length).trim();
}

function buildLeafDef({ taskId, acceptance, measure, packetDir, worktreeCwd, branch, filesHint, slug }) {
  const safeName = String(taskId).replace(/[^A-Za-z0-9._-]/g, '-');
  const flowName = `tf-dynamic-leaf-${config.name || 'campaign'}-${slotIndex}-${safeName}`;
  const out = slash(path.join(dynamicDefDir, `${flowName}.json`));
  const args = [
    '--generic', 'true',
    '--taskId', taskId,
    '--flowName', flowName,
    '--repo', slash(config.repo),
    '--worktree', slash(worktreeCwd),
    '--branch', branch,
    '--bdBin', config.bdBin,
    '--mergeLock', config.mergeLock,
    '--testCommand', config.testCommand,
    '--maxCycles', String(config.maxCycles),
    '--reuseReviewerSession', String(config.reuseReviewerSession),
    '--reviewerModel', config.reviewerModel,
    '--plannerModel', config.plannerModel,
    '--filesHint', filesHint,
    '--artifactsDir', slash(packetDir),
    '--sessionId', `tf-leaf-${slug}-worker`,
    '--reviewerCorrectnessSessionId', `tf-leaf-${slug}-reviewer-correctness`,
    '--reviewerGuardrailsSessionId', `tf-leaf-${slug}-reviewer-guardrails`,
    '--out', out,
  ];
  const plannerSessionId = config.plannerSessionId
    ? `${config.plannerSessionId}-s${slotIndex}`
    : `tf-campaign-planner-${config.name || 'campaign'}-s${slotIndex}`;
  if (plannerSessionId) args.push('--plannerSessionId', plannerSessionId);
  if (config.roundDigest) args.push('--roundDigest', config.roundDigest);
  if (acceptance) args.push('--acceptance', acceptance);
  if (measure) args.push('--measure', measure);
  if (config.queueParent) args.push('--queueParent', config.queueParent);
  args.push('--queuePath', slash(config.queuePath));
  const generated = spawnSync(process.execPath, [config.leafGenerator, ...args], {
    cwd: config.repo, encoding: 'utf8', shell: false, windowsHide: true,
  });
  if (generated.error || generated.status !== 0) {
    fail(`leaf generator failed for ${taskId}: ${generated.stderr || generated.error?.message || 'unknown error'}`);
  }
  try { return JSON.parse(fs.readFileSync(out, 'utf8')); }
  catch { fail(`generated leaf def is invalid JSON: ${out}`); }
}

const base = { slot: slotIndex, phaseId: `leaf-slot-${slotIndex}`, taskId: null, ready: false };
if (!issue) {
  fs.writeFileSync(config.queuePath, `${JSON.stringify(queue, null, 2)}\n`, 'utf8');
  const artifact = { ...base, repo: config.repo, worktreeCwd: '', branch: '', filesHint: '', acceptanceFile: '', criteriaFile: '', def: idleDef() };
  fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[slotIndex]}.json`), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(artifact)}\n`);
  process.exit(0);
}

const taskId = String(issue.id);
const description = String(issue.description || '');
const filesHint = field(description, ['Files:', 'Файлы:']).replace(/\.$/, '').split(/[,;]/).map((s) => s.trim()).filter(Boolean).join(',');
const acceptanceClause = field(description, ['Acceptance:']);
const measure = field(description, ['Метод измерения:']);
const packetDir = path.join(config.repo, '.pi', 'taskflows', 'task-packets', taskId);
fs.mkdirSync(packetDir, { recursive: true });
const acceptanceFile = path.join(packetDir, 'acceptance.md');
const criteriaFile = path.join(packetDir, 'criteria.md');
const acceptance = [
  `# Acceptance — ${taskId}`, '', `- Title: ${issue.title || ''}`, `- Acceptance: ${acceptanceClause}`,
  `- Allowed files: ${filesHint}`, measure ? `- Measurement: ${measure}` : null,
  '- Do not call bd, commit, or push from the worker.', '',
  'Review only the written code criterion. Repository-state and worker-behavior checks belong to deterministic script phases.', '',
].filter((line) => line !== null).join('\n');
const criteria = [
  `# Review criteria — ${taskId}`, '', `1. The implementation satisfies: ${acceptanceClause}`,
  `2. Diff stays within: ${filesHint}.`,
  '3. Use each cycle patch as the authoritative delta; do not call git.',
  '4. No bd calls, commits, pushes, or changes under `.beads/` or `.taskflow-mvp/` appear in the delta.',
  '5. Tests and gates are verified by script phases; do not block on those as reviewer inference.',
  '6. Fix summaries are untrusted hints; verify against files.',
  '7. Return JSON only: {"verdict":"pass|block","blockers":[...],"evidence":["file:line"]}.', '',
].join('\n');
fs.writeFileSync(acceptanceFile, acceptance, 'utf8');
fs.writeFileSync(criteriaFile, criteria, 'utf8');

const campaignWorktreeRoot = path.join(config.worktreeRoot, String(config.name || 'campaign'));
const worktreeCwd = path.join(campaignWorktreeRoot, `slot-${slotIndex}`);
const slug = `${taskId}-s${slotIndex}`.replace(/[^A-Za-z0-9._-]/g, '-');
const branch = `${config.branchPrefix}/${slug}`;
const def = buildLeafDef({
  taskId, acceptance: acceptanceClause, measure, packetDir, worktreeCwd, branch, filesHint, slug,
});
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
  sessionId: `tf-leaf-${slug}-worker`,
  reviewerCorrectnessSessionId: `tf-leaf-${slug}-reviewer-correctness`,
  reviewerGuardrailsSessionId: `tf-leaf-${slug}-reviewer-guardrails`,
  def,
};
queue.active.push(taskId);
fs.writeFileSync(config.queuePath, `${JSON.stringify(queue, null, 2)}\n`, 'utf8');
fs.writeFileSync(path.join(config.slotArtifactDir, `${config.slots[slotIndex]}.json`), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify(artifact)}\n`);
