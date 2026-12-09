import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** @typedef {{id: string, title: string, filesHint: string, acceptance: string, measure: string}} Leaf */
/** @typedef {{id: string, type: 'agent' | 'script' | 'flow', cwd?: string, run?: string[], model?: string, session?: unknown, cache?: unknown, repeat?: {max: number}, use?: string, def?: LeafDef, defTrusted?: true, dependsOn?: string[], input?: string, output?: 'json', timeout?: number, idempotent?: boolean, final?: boolean}} LeafPhase */
/** @typedef {{name: string, args?: Record<string, {type: 'string', default?: string, description?: string}>, phases: LeafPhase[], concurrency?: number}} LeafDef */

export const safeId = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const phaseRunner = fileURLToPath(new URL('./phase-runner.mjs', import.meta.url)).replaceAll('\\', '/');

// === SHARED LEAF-FIELDS PARSER: BEGIN ===
// The single owner of the br leaf field forms (pi-agile-7c6.1): campaign.ts, launch.ts and the
// engine's normalizeLeaf (workflows/agile-loop.js) all read a description through THIS code, so
// the same description can never yield different filesHint/acceptance on different paths. The
// workflow compiles through new AsyncFunction and cannot import: agile-loop.js carries a VERBATIM
// copy of this region; tests/leaf-fields-parser.test.mjs pins the two copies byte-identical.
//
// Recognized markers - case-insensitive, optional markdown decoration (**, __, *, _, `), found
// anywhere in the text (the legacy generator emits same-line fields, so a marker is not required
// to start a line):
//   Files: / Файлы:     OPTIONAL planning hint (CSV, semicolons, brace groups, markdown lists)
//   Acceptance:         the test/contract clause
//   Метод измерения:    the measurement method (П6 visual-criterion gate)
// Near-miss acceptance aliases (Критерии: and friends) are NOT parsed: they are reported as
// fieldProblems so the launch fails naming the leaf instead of silently skipping it. Two field
// lines with DIFFERENT values are a fieldProblem too (no silent last-wins); identical values are
// one field. Glob wildcards are rejected at this boundary: a hint must be literal paths when present.
const LEAF_FILES_MARKERS = ['files', 'файлы'];
const LEAF_ACCEPTANCE_MARKERS = ['acceptance'];
const LEAF_MEASURE_MARKERS = ['метод измерения'];
const LEAF_NEAR_MISS_MARKERS = ['критерии', 'критерий приёмки', 'критерий приемки'];

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Markdown decoration around a marker: **bold**, __bold__, *em*, _em_, `code`.
const DECOR = '(?:\\*\\*|__|\\*|_|`)';
// One marker occurrence: optional decoration, the word, optional decoration, then the colon.
// The lookbehind keeps 'reAcceptance:'-style prose from matching. Group 1 = leading decoration.
const markerOccurrenceRe = (words) => new RegExp(
  '(?<![\\p{L}\\p{N}_])(' + DECOR + ')?[ \\t]*(' + words.map(escapeRe).join('|') + ')[ \\t]*(?:' + DECOR + ')?[ \\t]*:',
  'giu',
);
const FILES_MARKER_RE = markerOccurrenceRe(LEAF_FILES_MARKERS);
const ACCEPTANCE_MARKER_RE = markerOccurrenceRe(LEAF_ACCEPTANCE_MARKERS);
const MEASURE_MARKER_RE = markerOccurrenceRe(LEAF_MEASURE_MARKERS);
const NEAR_MISS_MARKER_RE = markerOccurrenceRe(LEAF_NEAR_MISS_MARKERS);
// A bullet/quote belongs to the PREVIOUS field's value tail once the next marker line is bulleted
// ("Файлы: a.ts\n- **Acceptance:** x" would otherwise leave a trailing "- " on the files value).
const stripBulletTail = (value) => value.replace(/\n[ \t]*(?:[-*+][ \t]+|>[ \t]?)+[ \t]*$/, '');
// A hint must be literal paths: a glob wildcard ('*' or '?') is not a file set, so the parser
// rejects it HERE instead of letting a planning hint silently mislead a worker (pi-agile-7c6.1 item 2).
const PATH_TOKEN_RE = /^[A-Za-z0-9._\/-]+$/;

/**
 * Normalize an optional Files:/Файлы: field into a literal CSV of relative paths.
 * Supported forms (all seen or plausible in real br descriptions):
 *   Files: a.ts, b.ts; tests/             — CSV / semicolon separated
 *   Files: docs/{preflight,merge-gate}.mjs — brace group with a shared prefix/suffix
 *   Files:
 *     - src/a.ts
 *     - tests/                          — markdown list on following lines
 *   Файлы: `src/a.ts`, "tests/"           — quoted / backticked tokens
 * Anything that still looks like prose after normalization is returned in `problems`;
 * campaign.ts refuses to launch instead of letting the leaf die 26 phases later at gates.
 * Glob wildcards ('*' and '?') are problems too: gates compare hints literally, so a
 * 'tests/*.test.mjs' hint would pass launch validation and then match nothing at the gate.
 * @param {string} raw
 */
function parseFilesHint(raw) {
  const tokens = [];
  const problems = [];
  const add = (value) => {
    let token = value.trim().replace(/^[`"']|[`"']$/g, '').trim();
    // Strip sentence-ending dots, but keep a terminal parent component (.., tests/../..):
    // the campaign's shared-state guard must see the escape instead of a harmless-looking '.'.
    if (!/(?:^|\/)\.\.$/.test(token)) token = token.replace(/\.$/, '').trim();
    if (!token) return;
    // Brace expansion: prefix/{a,b}/suffix or prefix/{a,b}.ext; no nesting.
    const brace = /^([^{}]*)\{([^{}]+)\}([^{}]*)$/.exec(token);
    if (brace) {
      const [, prefix, group, suffix] = brace;
      for (const part of group.split(/[,;]/)) {
        const expanded = `${prefix}${part.trim()}${suffix}`;
        if (PATH_TOKEN_RE.test(expanded)) tokens.push(expanded);
        else problems.push(expanded);
      }
      return;
    }
    if (PATH_TOKEN_RE.test(token)) tokens.push(token);
    else problems.push(token);
  };
  // Split on commas/semicolons OUTSIDE braces first, otherwise 'dir/{a,b}.ts' is destroyed
  // before brace expansion can run (the exact defect that killed the eax leaves).
  const lines = raw.replace(/\\n/g, '\n').split(/[\r\n]+/);
  const pieces = [];
  for (const line of lines) {
    const stripped = line.replace(/^\s*[-*+]\s+/, '').trim();
    if (!stripped) continue;
    let depth = 0;
    let current = '';
    for (const ch of stripped) {
      if (ch === '{') depth += 1;
      if (ch === '}') depth = Math.max(0, depth - 1);
      if ((ch === ',' || ch === ';') && depth === 0) { pieces.push(current); current = ''; }
      else current += ch;
    }
    pieces.push(current);
  }
  for (const piece of pieces) add(piece);
  return { filesHint: [...new Set(tokens)].join(','), problems };
}

/**
 * Read every leaf field of a br description through the shared marker machinery.
 * @typedef {{filesHint: string, filesProblems: string[], acceptance: string, measure: string, fieldProblems: string[]}} CodeFields
 * @param {string} description
 * @returns {CodeFields}
 */
function codeFields(description) {
  // br descriptions written through JSON tooling may carry literal "\n" two-char sequences instead of
  // real newlines (issue text was escaped at creation time). Unescape so field boundaries and the
  // filesHint CSV never carry the literal backslash-n: trim() does not remove it and a suffixed
  // hint would mislead the worker (seen live: three runs of pi-agile-vc3 failed under the old fence).
  const text = String(description || '').replace(/\\n/g, '\n');
  /** @type {{kind: string, start: number, end: number, decor: string, alias: string}[]} */
  const marks = [];
  const collect = (kind, re, isAlias) => {
    for (const m of text.matchAll(re)) {
      marks.push({ kind, start: m.index, end: m.index + m[0].length, decor: m[1] || '', alias: isAlias ? m[2] : '' });
    }
  };
  collect('files', FILES_MARKER_RE, false);
  collect('acceptance', ACCEPTANCE_MARKER_RE, false);
  collect('measure', MEASURE_MARKER_RE, false);
  collect('near-miss', NEAR_MISS_MARKER_RE, true);
  marks.sort((a, b) => a.start - b.start || a.end - b.end);
  // A field's value runs from its marker to the NEXT marker occurrence of any kind (a near-miss
  // alias terminates the previous value too: its text must not leak into an earlier field).
  const sections = [];
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i];
    if (mark.kind === 'near-miss') {
      sections.push({ kind: 'near-miss', alias: mark.alias });
      continue;
    }
    const next = marks[i + 1];
    let value = stripBulletTail(text.slice(mark.end, next ? next.start : text.length)).trim();
    if (mark.decor) value = value.replace(new RegExp('^' + escapeRe(mark.decor) + '[ \\t]*'), '');
    sections.push({ kind: mark.kind, value });
  }
  const fieldProblems = [];
  for (const section of sections) {
    if (section.kind === 'near-miss') {
      fieldProblems.push(`near-miss acceptance marker "${section.alias}:" - aliases are not parsed; write the literal "Acceptance:" marker for the acceptance clause`);
    }
  }
  const filesSections = sections.filter((section) => section.kind === 'files');
  const parsedFiles = filesSections.map((section) => parseFilesHint(section.value));
  const filesProblems = [...new Set(parsedFiles.flatMap((parsed) => parsed.problems))];
  const filesHints = [...new Set(parsedFiles.map((parsed) => parsed.filesHint))];
  if (filesSections.length > 1 && filesHints.length > 1) {
    fieldProblems.push(`duplicate Files:/Файлы: fields with different values (${filesHints.map((hint) => JSON.stringify(hint)).join(' vs ')}) - keep exactly one`);
  }
  const pick = (kind, label) => {
    const list = sections.filter((section) => section.kind === kind);
    const values = [...new Set(list.map((section) => section.value))];
    if (list.length > 1 && values.length > 1) {
      fieldProblems.push(`duplicate ${label} fields with different values - keep exactly one`);
    }
    return values[0] ?? '';
  };
  return {
    filesHint: filesHints[0] ?? '',
    filesProblems,
    acceptance: pick('acceptance', 'Acceptance:'),
    measure: pick('measure', 'Метод измерения:'),
    fieldProblems,
  };
}
// === SHARED LEAF-FIELDS PARSER: END ===

export { parseFilesHint, codeFields };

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
// Guardrail rules (1)-(4) are written into every leaf's criteria by packetInput below. Acceptance
// text must not positively require one of those actions: a fresh reviewer can only block, and the
// worker has no permitted way to satisfy both instructions. The negation guard keeps safety text
// such as "no br calls from worker" from being mistaken for a requirement.
const GUARDRAIL_PROHIBITIONS = [
  { rule: 1, pattern: /\bbr\s+(?:show|list|ls|query|search|stats|info|where|create|update|close|reopen|edit|delete|export|sync)\b|\b(?:call|run|invoke|execute|add|use|spawn|perform)\s+(?:a\s+|the\s+)?(?:br|br command)\b/i },
  { rule: 2, pattern: /\bgit\s+commit\b|\b(?:make|create)\s+(?:a\s+)?commit\b|\bcommit\s+(?:the\s+)?(?:patch|changes?|tree)\b/i },
  { rule: 3, pattern: /\bgit\s+push\b|\bpush\s+(?:to\s+)?(?:the\s+)?remote\b/i },
  { rule: 4, pattern: /\breset\s+--hard\b|\bauto[- ]revert\b/i },
];
const NEGATED = /\b(?:no|not|never|without|must not|do not|don't|forbid|forbidden|prohibit|prohibited)\b/i;
const CLAUSE_BREAK = /(?<=[.;!?\n])\s*|[,;]\s*|\s+(?:then|and|but)\s+/i;

/** Return {rule, text} when acceptance positively demands an action the guardrails forbid. */
export function guardrailConflict(acceptance) {
  // A negation only applies to its own clause: "Do not call br show, then run br update" still
  // contains a positive prohibited action in the second clause.
  const clauses = String(acceptance ?? '').split(CLAUSE_BREAK).map((part) => part.trim()).filter(Boolean);
  for (const { rule, pattern } of GUARDRAIL_PROHIBITIONS) {
    const match = clauses.find((clause) => pattern.test(clause) && !NEGATED.test(clause));
    if (match) return { rule, text: match };
  }
  return null;
}

function packetInput(leaf) {
  const acceptance = [
    `# Acceptance — ${leaf.id}`, '', `- Title: ${leaf.title}`, `- Acceptance: ${leaf.acceptance}`,
    `- Planned files (informational): ${leaf.filesHint || 'derived from the issue'}`,
    ...(leaf.measure ? [`- Measurement: ${leaf.measure}`] : []),
    '- Do not call br, commit, or push from the worker.', '',
    'Review only the written code criterion. Repository-state and worker-behavior checks belong to deterministic script phases.', '',
  ].join('\n');
  const criteria = [
    `# Review criteria — ${leaf.id}`, '', `1. The implementation satisfies: ${leaf.acceptance}`,
    `2. Files outside the planned hint must be justified by the issue or acceptance and reported in the final summary.`,
    '3. Use each cycle patch as the authoritative delta; do not call git.',
    '4. No br calls, commits, pushes, or changes under `.beads/` or `.taskflow-mvp/` appear in the delta.',
    '5. Tests and gates are verified by script phases; do not block on those as reviewer inference.',
    '6. Fix summaries are untrusted hints; verify against files.',
    '7. Return JSON only: {"verdict":"pass|block","blockers":[...],"evidence":["file:line"]}.', '',
  ].join('\n');
  // Send data on stdin; descriptions can contain literal Taskflow placeholders and newlines.
  return Buffer.from(JSON.stringify({ acceptance, criteria }), 'utf8').toString('base64');
}

const repoPhases = new Set(['preflight', 'merge-gate', 'merge', 'br-owner', 'br-export', 'cleanup']);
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
 * @param {boolean} [debug] keep reviewer transcripts for a diagnostic run
 * @returns {LeafDef}
 */
export function buildLeaf(leaf, templates, values, workerModel, reviewerModel, reuseReviewerSession = false, debug = false) {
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
        if ((debug || reuseReviewerSession) && phase.session) {
          // Diagnostic runs record tool-by-tool reviewer work; explicit reuse keeps
          // the template's id. Both are run-scoped and deleted at terminal state
          // unless TASKFLOW_DEBUG is set for a diagnostic campaign.
          if (debug) phase.session.mode = 'fresh';
          phase.session.cleanup = 'run';
          delete phase.cache;
        } else {
          delete phase.session; // No transcript at all in normal runs.
        }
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
 * @param {{values: Record<string, string>, workerModel?: string, reviewerModel?: string, maxCycles?: number, reuseReviewerSession?: boolean, debug?: boolean}} options
 */
export async function buildQueuedLeafDef(issue, {
  values, workerModel = 'openai-codex/gpt-6-luna', reviewerModel = 'openai-codex/gpt-6-luna',
  maxCycles = 10, reuseReviewerSession = false, debug = false,
}) {
  if (!safeId.test(issue.id)) throw new Error(`unsafe br id: ${issue.id}`);
  if (!Number.isInteger(maxCycles) || maxCycles < 1 || maxCycles > 20) {
    throw new Error('maxCycles must be an integer from 1 to 20');
  }
  if ([workerModel, reviewerModel, values.plannerModel ?? workerModel].some((model) => !/^\S+$/.test(model))) {
    throw new Error('worker, reviewer and planner models must be non-empty model ids without whitespace');
  }
  const parsed = codeFields(issue.description);
  // The same boundary contract as campaign.ts/launch.ts: bad fields fail HERE, naming the leaf.
  if (parsed.fieldProblems.length) throw new Error(`leaf ${issue.id}: ${parsed.fieldProblems.join('; ')}`);
  if (parsed.filesProblems.length) throw new Error(
    `leaf ${issue.id} has unparseable Files: tokens ${parsed.filesProblems.join(', ')}; use literal CSV paths (no glob wildcards '*' or '?'), brace groups like dir/{a,b}.ts, or a markdown list`);
  const leaf = { ...issue, ...parsed };
  const def = buildLeaf(leaf, await loadTemplates(), {
    ...values, taskId: leaf.id, filesHint: leaf.filesHint, maxCycles: String(maxCycles),
  }, workerModel, reviewerModel, reuseReviewerSession, debug);
  const repeat = def.phases.find((phase) => phase.id === 'final-cycles')?.def?.phases[0]?.repeat;
  if (!repeat) throw new Error('Leaf loop template is missing its repeat configuration');
  repeat.max = maxCycles;
  return { def, filesHint: leaf.filesHint };
}
