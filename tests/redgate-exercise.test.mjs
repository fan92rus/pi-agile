import test from 'node:test';
import assert from 'node:assert/strict';

test('redgate exercise: arithmetic gate', () => {
  // DELIBERATELY RED: gates-repair must fix this assertion to 2 + 2 === 4.
  assert.equal(2 + 2, 5);
});
