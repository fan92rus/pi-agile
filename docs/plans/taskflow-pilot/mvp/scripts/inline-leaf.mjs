export const safeId = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

// === SHARED LEAF-FIELDS PARSER: BEGIN ===
// The single owner of the br leaf field forms (pi-agile-7c6.1): campaign.ts, launch.ts and the
// engine's normalizeLeaf (workflows/agile-loop.js) all read a description through THIS code, so
// the same description can never yield different acceptance/measure on different paths. The
// workflow compiles through new AsyncFunction and cannot import: agile-loop.js carries a VERBATIM
// copy of this region; tests/leaf-fields-parser.test.mjs pins the two copies byte-identical.
//
// Recognized markers - case-insensitive, optional markdown decoration (**, __, *, _, `), found
// anywhere in the text (the legacy generator emits same-line fields, so a marker is not required
// to start a line):
//   Acceptance:         the test/contract clause
//   Метод измерения:    the measurement method (П6 visual-criterion gate)
// Near-miss acceptance aliases (Критерии: and friends) are NOT parsed: they are reported as
// fieldProblems so the launch fails naming the leaf instead of silently skipping it. Two field
// lines with DIFFERENT values are a fieldProblem too (no silent last-wins); identical values are
// one field.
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
const ACCEPTANCE_MARKER_RE = markerOccurrenceRe(LEAF_ACCEPTANCE_MARKERS);
const MEASURE_MARKER_RE = markerOccurrenceRe(LEAF_MEASURE_MARKERS);
const NEAR_MISS_MARKER_RE = markerOccurrenceRe(LEAF_NEAR_MISS_MARKERS);
// A bullet/quote belongs to the PREVIOUS field's value tail once the next marker line is bulleted
// ("Метод измерения: x\n- **Acceptance:** y" would otherwise leave a trailing "- " on the value).
const stripBulletTail = (value) => value.replace(/\n[ \t]*(?:[-*+][ \t]+|>[ \t]?)+[ \t]*$/, '');
/**
 * Read every leaf field of a br description through the shared marker machinery.
 * @typedef {{acceptance: string, measure: string, fieldProblems: string[]}} CodeFields
 * @param {string} description
 * @returns {CodeFields}
 */
function codeFields(description) {
  // br descriptions written through JSON tooling may carry literal "\n" two-char sequences instead of
  // real newlines (issue text was escaped at creation time). Unescape so field boundaries never
  // carry the literal backslash-n: trim() does not remove it (seen live: three runs of
  // pi-agile-vc3 failed under the old fence).
  const text = String(description || '').replace(/\\n/g, '\n');
  /** @type {{kind: string, start: number, end: number, decor: string, alias: string}[]} */
  const marks = [];
  const collect = (kind, re, isAlias) => {
    for (const m of text.matchAll(re)) {
      marks.push({ kind, start: m.index, end: m.index + m[0].length, decor: m[1] || '', alias: isAlias ? m[2] : '' });
    }
  };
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
  const pick = (kind, label) => {
    const list = sections.filter((section) => section.kind === kind);
    const values = [...new Set(list.map((section) => section.value))];
    if (list.length > 1 && values.length > 1) {
      fieldProblems.push(`duplicate ${label} fields with different values - keep exactly one`);
    }
    return values[0] ?? '';
  };
  return {
    acceptance: pick('acceptance', 'Acceptance:'),
    measure: pick('measure', 'Метод измерения:'),
    fieldProblems,
  };
}
// === SHARED LEAF-FIELDS PARSER: END ===

export { codeFields };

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

