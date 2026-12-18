// Change-based test selection for the per-iteration gate (OpenSpec change change-based-test-gate).
//
// Edge sources (union, four classes):
//   1. relative load-time imports resolved with the repo tokenizer (lib/import-specifiers.mjs);
//   2. string literals that are existing repo-root paths or paths relative to the declaring file
//      (subprocess spawn targets, `new URL()` dynamic imports);
//   3. mechanism basenames and runPhase()-argument phase names under docs/plans/**;
//   4. the curated data node for .beads/ literals.
// Selection = reverse BFS from changed files to gate test files, intersected with gateFiles()
// (tests/blocks.mjs). Fail-open to the full gate set on selector infrastructure or unknown bases.
//
// Ported from the validated spike prototype (offline clone, 2026-12-18): fault injection miss=0 on
// merge.mjs and phase-runner.mjs. The spike's GATE export is intentionally NOT ported (its
// /^release-check/ regex never matches tests/-prefixed paths); the gate set comes from blocks.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { relativeImportSpecifiers, tokenize } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/import-specifiers.mjs';
import { gateFiles } from './blocks.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(REPO, p).split(path.sep).join('/');
const exists = (p) => fs.existsSync(path.join(REPO, p));

const SCAN_DIRS = [
  ['tests', ['.mjs']],
  ['extensions', ['.ts', '.mjs']],
  ['scripts', ['.mjs']],
  ['docs/plans', ['.mjs', '.ts', '.json']],
];

function walk(dir, exts, out) {
  for (const entry of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
    const relPath = path.join(dir, entry.name);
    const abs = path.join(REPO, relPath);
    if (entry.isDirectory()) walk(relPath, exts, out);
    else if (exts.includes(path.extname(entry.name))) out.push(rel(abs));
  }
  return out;
}

// Fail-open: changes here invalidate the selection itself, so the full gate runs.
export const FAIL_OPEN_PATTERNS = [
  /^package(-lock)?\.json$/,
  /^\.taskflow\//,
  /^\.pi\//,
  /^tests\/blocks\.mjs$/,
  /^tests\/run-block\.mjs$/,
  /^scripts\/run-gate\.mjs$/,
  /^tests\/gate-select\.mjs$/,
  /^docs\/plans\/taskflow-pilot\/mvp\/scripts\/lib\/import-specifiers\.mjs$/,
];
const BINARY_EXT = /\.(png|jpg|svg|ico|woff2?|tgz)$/;
export const isFailOpen = (f) => FAIL_OPEN_PATTERNS.some((re) => re.test(f)) || BINARY_EXT.test(f);

const DATA_BEADS = 'DATA:.beads';

let cached = null;
export function buildGraph() {
  if (cached) return cached;
  const sources = [];
  for (const [dir, exts] of SCAN_DIRS) if (fs.existsSync(path.join(REPO, dir))) walk(dir, exts, sources);

  const mechBases = new Map();
  for (const f of sources) {
    if (f.startsWith('docs/plans/')) {
      const b = path.basename(f);
      if (!mechBases.has(b)) mechBases.set(b, []);
      mechBases.get(b).push(f);
    }
  }
  // Phase names: phase-runner dispatches to mvp scripts by runtime-computed path, so the dispatch
  // edge is invisible statically; a runPhase() argument literal is the visible half. Restricted to
  // runPhase() arguments because bare 'merge' is also a git subcommand (inflated selection 3x).
  const phaseBases = new Map();
  for (const f of sources) {
    if (f.startsWith('docs/plans/taskflow-pilot/mvp/scripts/') && f.endsWith('.mjs')) {
      const b = path.basename(f, '.mjs');
      if (!phaseBases.has(b)) phaseBases.set(b, f);
    }
  }

  const fwd = new Map();
  const reasons = new Map();
  const addEdge = (from, to, kind) => {
    if (to === from) return;
    if (!fwd.has(from)) fwd.set(from, new Set());
    fwd.get(from).add(to);
    if (!reasons.has(from)) reasons.set(from, new Map());
    const m = reasons.get(from);
    if (!m.has(to)) m.set(to, new Set());
    m.get(to).add(kind);
  };

  for (const file of sources) {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8');
    const base = path.posix.dirname(file);
    for (const spec of relativeImportSpecifiers(src)) {
      const resolved = path.posix.normalize(path.posix.join(base, spec));
      const candidates = [resolved, resolved + '.mjs', resolved + '.ts', resolved + '.js', resolved + '/index.mjs', resolved + '/index.ts'];
      const hit = candidates.find(exists);
      if (hit && !hit.includes('..')) addEdge(file, hit, 'import');
    }
    const tokens = tokenize(src);
    for (let ti = 0; ti < tokens.length; ti++) {
      const t = tokens[ti];
      if (t.type !== 'string') continue;
      const v = t.value;
      if (v.includes('.beads/')) { addEdge(file, DATA_BEADS, 'data'); continue; }
      if (mechBases.has(v)) { for (const m of mechBases.get(v)) addEdge(file, m, 'mech-basename'); continue; }
      if (v.startsWith('./') || v.startsWith('../')) {
        const clean = v.split(/[?#]/)[0];
        const resolved = path.posix.normalize(path.posix.join(base, clean));
        if (exists(resolved) && !resolved.startsWith('..')) addEdge(file, resolved, 'path-literal-rel');
        continue;
      }
      const prev1 = tokens[ti - 1];
      const prev2 = tokens[ti - 2];
      if (phaseBases.has(v) && prev1?.type === 'punct' && prev1.value === '(' && prev2?.type === 'ident' && prev2.value === 'runPhase') {
        addEdge(file, phaseBases.get(v), 'phase-name');
      }
      if (/^(docs\/|tests\/|extensions\/|scripts\/)/.test(v)) {
        const clean = v.split(/[?#]/)[0];
        if (exists(clean)) addEdge(file, clean, 'path-literal');
      }
    }
  }

  const rev = new Map();
  for (const [from, targets] of fwd) for (const to of targets) {
    if (!rev.has(to)) rev.set(to, new Set());
    rev.get(to).add(from);
  }

  // Mechanism files (docs/plans mvp scripts) with zero reverse coverage FROM TEST FILES: the
  // pre-existing gap, pinned here so a new uncovered mechanism fails the drift guard instead of
  // silently selecting nothing. Non-test reverse edges (other scripts) do not count: selection is
  // over test files.
  const mechFiles = sources.filter((f) => f.startsWith('docs/plans/taskflow-pilot/mvp/scripts/') && f.endsWith('.mjs'));
  const testSourcesOf = (f) => [...(rev.get(f) || [])].filter((s) => s.startsWith('tests/') && s !== 'tests/gate-select.test.mjs');
  const zeroCoverage = mechFiles.filter((f) => testSourcesOf(f).length === 0).sort();

  cached = { sources, fwd, rev, reasons, mechFiles, zeroCoverage };
  return cached;
}

/** {mode:'full'|'select', reason, tests (gate-intersected, sorted), raw, why} */
export function select(changed) {
  const fo = changed.filter(isFailOpen);
  if (fo.length) return { mode: 'full', reason: 'fail-open: ' + fo.join(','), tests: null, raw: null, why: {} };
  const g = buildGraph();
  const gate = new Set(gateFiles());
  const why = new Map();
  const queue = [...changed];
  for (const s of queue) if (!why.has(s)) why.set(s, 'seed');
  while (queue.length) {
    const cur = queue.shift();
    for (const srcFile of g.rev.get(cur) || []) {
      if (!why.has(srcFile)) { why.set(srcFile, why.get(cur) + ' -> ' + cur); queue.push(srcFile); }
    }
  }
  const raw = [...why.keys()].filter((f) => f.startsWith('tests/') && f.endsWith('.test.mjs')).sort();
  const tests = raw.filter((f) => gate.has(f));
  return { mode: 'select', reason: 'graph', tests, raw, why: Object.fromEntries(tests.map((t) => [t, why.get(t)])) };
}