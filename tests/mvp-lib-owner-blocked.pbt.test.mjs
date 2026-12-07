import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { parseOwnerBlocked } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/owner-blocked.mjs';

const RUNS = 300;
const artifact = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,15}$/);
const criterion = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 .,!?_-]{0,28}[A-Za-z0-9.!?]$/);

test('only whole lines starting with OWNER_BLOCKED are parsed; inline and ordinary text are ignored', () => {
  fc.assert(fc.property(artifact, criterion, (name, reason) => {
    assert.deepEqual(parseOwnerBlocked(`text OWNER_BLOCKED(${name}): ${reason}\nAcceptance: ${reason}\nOWNER_BLOCKED(${name}): ${reason}`), [
      { artifact: name, criterion: reason },
    ]);
  }), { numRuns: RUNS });
});

test('artifact and criterion are trimmed and CRLF markers are parsed in order', () => {
  fc.assert(fc.property(artifact, artifact, criterion, criterion, (first, second, why1, why2) => {
    assert.deepEqual(parseOwnerBlocked(`OWNER_BLOCKED( ${first} ):  ${why1}  \r\nOWNER_BLOCKED(${second}): ${why2}\r\n`), [
      { artifact: first, criterion: why1 }, { artifact: second, criterion: why2 },
    ]);
  }), { numRuns: RUNS });
});

test('malformed markers report their 1-based line and required form', () => {
  for (const [input, line] of [['ok\nOWNER_BLOCKED nope', 2], ['\nOWNER_BLOCKED()', 2], ['OWNER_BLOCKED(a):', 1], ['OWNER_BLOCKED(a):   ', 1]]) {
    assert.throws(() => parseOwnerBlocked(input), new RegExp(`line ${line}: malformed owner-blocked marker; expected OWNER_BLOCKED\\(<artifact>\\): <criterion>`));
  }
});

test('empty artifact or criterion is refused', () => {
  assert.throws(() => parseOwnerBlocked('OWNER_BLOCKED( ): criterion'), /line 1/);
  assert.throws(() => parseOwnerBlocked('OWNER_BLOCKED(artifact):'), /line 1/);
  assert.deepEqual(parseOwnerBlocked('OWNER_BLOCKED(artifact): criterion\nordinary OWNER_BLOCKED(extra)'), [{ artifact: 'artifact', criterion: 'criterion' }]);
  assert.deepEqual(parseOwnerBlocked('  OWNER_BLOCKED(artifact): criterion  '), [{ artifact: 'artifact', criterion: 'criterion' }]);
});
