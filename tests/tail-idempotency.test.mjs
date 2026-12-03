import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (name) => fs.readFileSync(path.join(root, 'docs/plans/taskflow-pilot/mvp/scripts', name), 'utf8');

test('cleanup tolerates a missing result artifact', () => {
  assert.match(source('cleanup.mjs'), /if \(fs\.existsSync\(result\)\) \{[\s\S]*?result artifact absent; skipping copy/);
});

test('bd-owner accepts an already-closed issue but rejects other close errors', () => {
  const text = source('bd-owner.mjs');
  assert.match(text, /already closed\|issue \.\* closed/i);
  assert.match(text, /if \(!\/already closed\|issue \.\* closed\/i\.test\(output\)\) throw new Error\(output\)/);
  assert.match(text, /parents\.stdout\.trim\(\)\.split\(\/\\s\+\/\)\.length < 3/);
});

test('bd-export checks the repository again after its export commit', () => {
  const text = source('bd-export.mjs');
  assert.match(text, /const afterCommit = run\('git', \['status', '--porcelain'\], repo\)/);
  assert.match(text, /base repo dirty after bd export commit/);
});

test('report identifies merge commits by parentage, not subject wording', () => {
  const text = source('report.mjs');
  assert.match(text, /rev-list', '--parents', '-n', '1', commit/);
  assert.match(text, /parents\.stdout\.trim\(\)\.split\(\/\\s\+\/\)\.length >= 3/);
  assert.doesNotMatch(text, /Merge branch/);
});
