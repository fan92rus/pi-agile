import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseOwnerBlocked, OWNER_BLOCKED_FORM } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/owner-blocked.mjs';

const preflightPath = new URL('../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs', import.meta.url);

test('parses owner-blocked acceptance markers and ignores ordinary lines', () => {
  assert.deepEqual(parseOwnerBlocked('criterion one\nOWNER_BLOCKED(model.bin): supply golden vectors\n'), [
    { artifact: 'model.bin', criterion: 'supply golden vectors' },
  ]);
  assert.deepEqual(parseOwnerBlocked('ordinary acceptance\n'), []);
  assert.deepEqual(parseOwnerBlocked('This explains `OWNER_BLOCKED(<artifact>): <criterion>` inline.\n'), []);
});

test('malformed markers report line and required form', () => {
  assert.throws(() => parseOwnerBlocked('first\nOWNER_BLOCKED: missing artifact'), /line 2:.*OWNER_BLOCKED\(<artifact>\): <criterion>/);
  assert.equal(OWNER_BLOCKED_FORM, 'OWNER_BLOCKED(<artifact>): <criterion>');
});

test('preflight invokes parser and writes its result to owner-blocked.json', () => {
  const source = fs.readFileSync(preflightPath, 'utf8');
  assert.match(source, /import\s*\{\s*parseOwnerBlocked\s*\}\s*from\s*['"]\.\/lib\/owner-blocked\.mjs['"]/);
  assert.match(source, /parseOwnerBlocked\(acceptanceText\)/);
  assert.match(source, /owner-blocked\.json/);
});
