// leaf-fields-parser.test.mjs — the shared leaf-fields parser (inline-leaf.mjs, verbatim
// copy inside workflows/agile-loop.js). Pins:
//  (1) acceptance/measure markers parse case-insensitively and markdown-wrapped;
//      near-miss aliases fail as fieldProblems naming the marker instead of silently
//      becoming acceptance;
//  (2) two different field lines fail — no silent last-wins; identical values are one field;
//  (3) the Files:/Файлы: form is gone (pi-agile-ex4o, filesHint cleanup pi-agile-gnvm):
//      a Files line is ordinary prose, codeFields returns no filesHint;
//  (4) the engine's embedded copy stays byte-identical.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { codeFields } from '../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('markers parse case-insensitively and markdown-wrapped', () => {
  const forms = [
    'Goal.\nacceptance: gates green\nметод измерения: npm test',
    'Goal.\nACCEPTANCE: gates green\nМЕТОД ИЗМЕРЕНИЯ: npm test',
    'Goal.\n**Acceptance:** gates green\n**Метод измерения:** npm test',
    'Goal.\n__Acceptance__: gates green',
    'Goal.\n`Acceptance:` gates green',
    'Goal.\n* Acceptance: gates green',
    'Goal.\n- **Acceptance:** gates green\n- **Метод измерения:** npm test',
    'Goal.\n**Acceptance**: gates green',
  ];
  for (const [index, form] of forms.entries()) {
    const parsed = codeFields(form);
    assert.equal(parsed.acceptance, 'gates green', `form ${index} acceptance`);
    assert.deepEqual(parsed.fieldProblems, [], `form ${index} fieldProblems`);
    assert.equal('filesHint' in parsed, false, `form ${index} has no filesHint`);
  }
  assert.equal(codeFields(forms[0]).measure, 'npm test');
  assert.equal(codeFields(forms[1]).measure, 'npm test');
  assert.equal(codeFields(forms[2]).measure, 'npm test');
  // same-line legacy generator form still works (the marker is not line-anchored)
  const sameLine = codeFields('Acceptance: passes Метод измерения: npm test');
  assert.equal(sameLine.acceptance, 'passes');
  assert.equal(sameLine.measure, 'npm test');
});

test('a Files:/Файлы: line is plain prose now: no filesHint, no fieldProblem', () => {
  const parsed = codeFields('Goal.\nFiles: src/a.ts, tests/\nAcceptance: gates green');
  assert.equal(parsed.acceptance, 'gates green');
  assert.deepEqual(parsed.fieldProblems, []);
  assert.equal('filesHint' in parsed, false);
  // duplicate Files lines with different values are prose too, not a launch failure
  const dup = codeFields('Docs\nФайлы: README.md\nFiles: other.md\nAcceptance: gate green');
  assert.equal(dup.acceptance, 'gate green');
  assert.deepEqual(dup.fieldProblems, []);
});

test('a near-miss acceptance alias is a fieldProblem, never acceptance', () => {
  for (const alias of ['Критерии: gate green', 'Критерий приёмки: gate green', 'Критерий приемки: gate green']) {
    const parsed = codeFields(`Docs\n${alias}`);
    assert.match(parsed.fieldProblems.join('; '), /near-miss acceptance marker/);
    assert.equal(parsed.acceptance, '', 'the alias never becomes acceptance');
  }
});

test('two different acceptance lines fail; identical values are one field', () => {
  assert.match(
    codeFields('Docs\nAcceptance: one\nAcceptance: two').fieldProblems.join('; '),
    /duplicate Acceptance: fields with different values/,
  );
  const same = codeFields('Goal.\\n\\nAcceptance: one run.\\nAcceptance: one run.');
  assert.equal(same.acceptance, 'one run.');
  assert.deepEqual(same.fieldProblems, []);
});

test('the engine embeds a byte-identical copy of the shared parser', () => {
  const region = (file) => {
    const src = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const begin = '// === SHARED LEAF-FIELDS PARSER: BEGIN ===';
    const end = '// === SHARED LEAF-FIELDS PARSER: END ===';
    const start = src.indexOf(begin);
    const stop = src.indexOf(end);
    assert.ok(start >= 0 && stop > start, `${file}: sentinels present exactly once`);
    assert.equal(src.indexOf(begin, start + begin.length), -1, `${file}: single BEGIN sentinel`);
    assert.equal(src.indexOf(end, stop + end.length), -1, `${file}: single END sentinel`);
    return src.slice(start, stop);
  };
  const shared = region(path.join('docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'inline-leaf.mjs'));
  assert.equal(region(path.join('workflows', 'agile-loop.js')), shared,
    'the engine copy drifted: re-copy the region from inline-leaf.mjs verbatim');
  assert.ok(shared.includes('function codeFields'));
  assert.ok(!shared.includes('parseFilesHint') && !shared.includes('FILES_MARKER_RE'));
});
