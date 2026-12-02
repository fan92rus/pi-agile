import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** @typedef {{id: string, title: string, filesHint: string, acceptance: string, measure: string}} Leaf */
/** @typedef {{id: string, type: 'agent' | 'script' | 'flow', cwd?: string, run?: string[], model?: string, session?: unknown, cache?: unknown, repeat?: {max: number}, use?: string, def?: LeafDef, defTrusted?: true, dependsOn?: string[], input?: string, output?: 'json', timeout?: number, idempotent?: boolean, final?: boolean}} LeafPhase */
/** @typedef {{name: string, args?: Record<string, {type: 'string', default?: string, description?: string}>, phases: LeafPhase[], concurrency?: number}} LeafDef */

export const safeId = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const fields = ['Files:', 'Файлы:', 'Acceptance:', 'Метод измерения:'];
const phaseRunner = fileURLToPath(new URL('./phase-runner.mjs', import.meta.url)).replaceAll('\\', '/');

/** @param {string} description @param {string[]} markers */
function field(description, markers) {
  // Match the legacy generator: the last spelling wins, and same-line fields work.
  const start = Math.max(...markers.map((marker) => {
    const index = description.lastIndexOf(marker);
    return index < 0 ? -1 : index + marker.length;
  }));
  if (start < 0) return '';
  const end = Math.min(description.length, ...fields.map((marker) => description.indexOf(marker, start)).filter((index) => index >= 0));
  // bd descriptions written through JSON tooling may carry literal "\n" two-char sequences instead of
  // real newlines (issue text was escaped at creation time). Unescape so field boundaries and the
  // filesHint CSV never carry the literal backslash-n: trim() does not remove it, and gates then
  // reports the leaf's own hint files as out-of-scope (seen live: three runs of pi-agile-vc3 failed
  // with "file outside filesHint: docs/CAMPAIGN.md\n").
  return description.slice(start, end).replace(/\\n/g, '\n').trim();
}

/** @param {string} description */
export function codeFields(description) {
  return {
    filesHint: field(description, fields.slice(0, 2)).replace(/\.$/, '').split(/[,;]/).map((name) => name.trim()).filter(Boolean).join(','),
    acceptance: field(description, ['Acceptance:']),
    measure: field(description, ['Метод измерения:']),
  };
}

const preparePacket = `
const fs = require('node:fs');
const path = require('node:path');
const [acceptanceFile, criteriaFile] = process.argv.slice(1);
const { acceptance, criteria } = JSON.parse(Buffer.from(fs.readFileSync(0, 'utf8'), 'base64').toString('utf8'));
fs.mkdirSync(path.dirname(acceptanceFile), { recursive: true });
fs.writeFileSync(acceptanceFile, acceptance, 'utf8');
fs.writeFileSync(criteriaFile, criteria, 'utf8');
`;

/** @param {Leaf} leaf */
function packetInput(leaf) {
  const acceptance = [
    `# Acceptance — ${leaf.id}`, '', `- Title: ${leaf.title}`, `- Acceptance: ${leaf.acceptance}`,
    `- Allowed files: ${leaf.filesHint}`, ...(leaf.measure ? [`- Measurement: ${leaf.measure}`] : []),
    '- Do not call bd, commit, or push from the worker.', '',
    'Review only the written code criterion. Repository-state and worker-behavior checks belong to deterministic script phases.', '',
  ].join('\n');
  const criteria = [
    `# Review criteria — ${leaf.id}`, '', `1. The implementation satisfies: ${leaf.acceptance}`,
    `2. Diff stays within: ${leaf.filesHint}.`,
    '3. Use each cycle patch as the authoritative delta; do not call git.',
    '4. No bd calls, commits, pushes, or changes under `.beads/` or `.taskflow-mvp/` appear in the delta.',
    '5. Tests and gates are verified by script phases; do not block on those as reviewer inference.',
    '6. Fix summaries are untrusted hints; verify against files.',
    '7. Return JSON only: {"verdict":"pass|block","blockers":[...],"evidence":["file:line"]}.', '',
  ].join('\n');
  // Send data on stdin; descriptions can contain literal Taskflow placeholders and newlines.
  return Buffer.from(JSON.stringify({ acceptance, criteria }), 'utf8').toString('base64');
}

const repoPhases = new Set(['preflight', 'merge-gate', 'merge', 'bd-owner', 'bd-export', 'cleanup']);
// Phases that do the leaf's work share the worker's model. `gates-repair` is one of them: a hardcoded
// id there made fixture campaigns reach a real provider ("No API key found") while every other phase
// was stubbed — a phase's model is the launch's choice, never a template constant.
const workPhases = new Set(['work', 'fix', 'final-fix', 'plan', 'gates-repair']);

/**
 * @param {Leaf} leaf
 * @param {LeafDef[]} templates
 * @param {Record<string, string>} values
 * @param {string} workerModel
 * @param {string} reviewerModel
 * @param {boolean} [reuseReviewerSession]
 * @returns {LeafDef}
 */
export function buildLeaf(leaf, templates, values, workerModel, reviewerModel, reuseReviewerSession = false) {
  const [main, loop, cycle] = structuredClone(templates);
  for (const flow of [main, loop, cycle]) {
    flow.name = `${flow.name}-${leaf.id}`;
    for (const [key, arg] of Object.entries(flow.args ?? {})) {
      if (Object.hasOwn(values, key)) arg.default = values[key];
    }
    for (const phase of flow.phases) {
      if (phase.cwd) phase.cwd = repoPhases.has(phase.id) ? values.repo : values.worktreeCwd;
      if (phase.type === 'script' && phase.run) phase.run[1] = phaseRunner;
      if (phase.type === 'agent' && workPhases.has(phase.id)) {
        phase.model = phase.id === 'plan' ? values.plannerModel ?? workerModel : workerModel;
      }
      if (phase.type === 'agent' && !workPhases.has(phase.id) && !phase.id.startsWith('review-')) {
        // Any other agent phase (a repair, a scout) is work too: leaving the template's id in place
        // silently bypasses the launch's model pinning.
        phase.model = workerModel;
      }
      if (phase.type === 'agent' && phase.id.startsWith('review-')) {
        phase.model = reviewerModel;
        if (reuseReviewerSession && phase.session) delete phase.cache;
        else delete phase.session; // Fresh by default, including in final repair cycles.
      }
    }
  }
  // Keep the existing gate/review/merge graph, but replace all saved-flow references.
  const finalCycles = main.phases.find((phase) => phase.id === 'final-cycles');
  const preflight = main.phases.find((phase) => phase.id === 'preflight');
  if (!finalCycles || !preflight) throw new Error('Leaf template is missing final-cycles or preflight');
  delete finalCycles.use;
  finalCycles.def = loop;
  finalCycles.defTrusted = true;
  delete loop.phases[0].use;
  loop.phases[0].def = cycle;
  loop.phases[0].defTrusted = true;
  preflight.dependsOn = ['prepare-packet'];
  main.phases.unshift({
    id: 'prepare-packet', type: 'script', cwd: values.repo, idempotent: false, timeout: 60000,
    run: ['node', '-e', preparePacket, '{args.acceptanceFile}', '{args.criteriaFile}'], input: packetInput(leaf),
  });
  return main;
}

/** @returns {Promise<LeafDef[]>} */
export const loadTemplates = () => Promise.all([
  'flow.json', 'loop-flow.json', 'final-cycle.json',
].map(async (file) => JSON.parse(await readFile(new URL(`../${file}`, import.meta.url), 'utf8'))));

/**
 * Build the same leaf DAG for a task already selected by the legacy queue script.
 * @param {{id: string, title: string, description: string}} issue
 * @param {{values: Record<string, string>, workerModel?: string, reviewerModel?: string, maxCycles?: number, reuseReviewerSession?: boolean}} options
 */
export async function buildQueuedLeafDef(issue, {
  values, workerModel = 'openai-codex/gpt-6-luna', reviewerModel = 'openai-codex/gpt-5.6-luna',
  maxCycles = 10, reuseReviewerSession = false,
}) {
  if (!safeId.test(issue.id)) throw new Error(`unsafe bd id: ${issue.id}`);
  if (!Number.isInteger(maxCycles) || maxCycles < 1 || maxCycles > 20) {
    throw new Error('maxCycles must be an integer from 1 to 20');
  }
  if ([workerModel, reviewerModel, values.plannerModel ?? workerModel].some((model) => !/^\S+$/.test(model))) {
    throw new Error('worker, reviewer and planner models must be non-empty model ids without whitespace');
  }
  const leaf = { ...issue, ...codeFields(issue.description) };
  const def = buildLeaf(leaf, await loadTemplates(), {
    ...values, taskId: leaf.id, filesHint: leaf.filesHint, maxCycles: String(maxCycles),
  }, workerModel, reviewerModel, reuseReviewerSession);
  const repeat = def.phases.find((phase) => phase.id === 'final-cycles')?.def?.phases[0]?.repeat;
  if (!repeat) throw new Error('Leaf loop template is missing its repeat configuration');
  repeat.max = maxCycles;
  return { def, filesHint: leaf.filesHint };
}
