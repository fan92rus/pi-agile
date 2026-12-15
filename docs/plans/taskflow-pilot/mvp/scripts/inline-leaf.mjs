export const safeId = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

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
 * @typedef {{filesHint: string, acceptance: string, measure: string, fieldProblems: string[]}} CodeFields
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
    acceptance: pick('acceptance', 'Acceptance:'),
    measure: pick('measure', 'Метод измерения:'),
    fieldProblems,
  };
}
// === SHARED LEAF-FIELDS PARSER: END ===

export { parseFilesHint, codeFields };

// Guardrail rules (1)-(4) were baked into every leaf's review criteria by the removed inline-leaf
// engine. Acceptance text must not positively require one of those actions: a fresh reviewer can
// only block, and the worker has no permitted way to satisfy both instructions. The negation guard
// keeps safety text such as "no br calls from worker" from being mistaken for a requirement.
const GUARDRAIL_PROHIBITIONS = [
  { rule: 1, pattern: /\bbr\s+(?:show|list|ls|query|search|stats|info|where|create|update|close|reopen|edit|delete|export|sync)\b|\b(?:call|run|invoke|execute|add|use|spawn|perform)\s+(?:a\s+|the\s+)?(?:br|br command)\b/i },
  { rule: 2, pattern: /\bgit\s+commit\b|\b(?:make|create)\s+(?:a\s+)?commit\b|\bcommit\s+(?:the\s+)?(?:patch|changes?|tree)\b/i },
  { rule: 3, pattern: /\bgit\s+push\b|\bpush\s+(?:to\s+)?(?:the\s+)?remote\b/i },
  { rule: 4, pattern: /\breset\s+--hard\b|\bauto[- ]revert\b/i },
];
// r9-A9: cannot/can't/won't/shall not join the negation class — prohibitive text must never read
// as a positive requirement (audit probes pinned in tests/acceptance-guardrail-conflict.test.mjs).
const NEGATED = /\b(?:no|not|never|cannot|can't|won't|shall not|must not|do not|don't|forbid|forbidden|prohibit|prohibited)\b/i;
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

