// tests/blocks.test.mjs — drift guards for the test partition (tests/blocks.mjs).
//
// These are the reason the manifest exists: a block that silently stops covering a file, or a
// package.json gate that drifts away from the integration block, must go red here rather than quietly
// change what the leaf gate runs. Property style, matching mvp/scripts/lib's rule tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BLOCK_ORDER,
  CONCURRENCY,
  blockOf,
  filesOf,
  gateFiles,
  isIntegration,
  isOutOfGate,
  testFiles,
} from './blocks.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stem = (file) => path.basename(file).replace(/\.test\.mjs$/, '');

// A glob pattern from the test:unit exclusion list -> a predicate over a base name.
// `pi-rpc-*` is a prefix; a bare name is an exact match. Enough for the two patterns in use.
function globPred(pattern) {
  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return (base) => base.startsWith(prefix);
  }
  return (base) => base === pattern;
}

test('totality: every tests/*.test.mjs resolves to exactly one known block', () => {
  const all = testFiles();
  assert.ok(all.length > 0, 'no test files found — glob is wrong');
  const counts = new Map(BLOCK_ORDER.map((b) => [b, 0]));
  for (const base of all) {
    const block = blockOf(base);
    assert.ok(BLOCK_ORDER.includes(block), `${base} resolved to unknown block "${block}"`);
    counts.set(block, counts.get(block) + 1);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  assert.equal(total, all.length, 'partition is not total: a file was lost or double-counted');
});

test('disjointness: filesOf() blocks are pairwise disjoint and cover every test file', () => {
  const all = new Set(testFiles());
  const seen = new Set();
  for (const block of BLOCK_ORDER) {
    for (const file of filesOf(block)) {
      const base = stem(file);
      assert.ok(!seen.has(base), `${base} appears in more than one block`);
      seen.add(base);
      assert.ok(all.has(base), `${base} is in filesOf("${block}") but not in testFiles()`);
    }
  }
  assert.equal(seen.size, all.size, 'filesOf() does not cover every test file');
});

test('integration block is exactly the isIntegration set (pi-rpc-* and preflight-worktree-bulk)', () => {
  const integration = new Set(filesOf('integration').map(stem));
  const expected = testFiles().filter(isIntegration);
  assert.deepEqual([...integration].sort(), [...expected].sort());
  assert.ok(integration.size > 0, 'integration block is empty — the exclusion matches nothing');
});

test('gate preservation: package.json test:unit excludes exactly the gate-excluded set', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const script = pkg.scripts?.['test:unit'];
  assert.ok(script, 'test:unit script is missing from package.json');

  // The gate's exclusion list lives in the glob's !(a|b) negation. Parse it and apply it, so this
  // proves alignment with the real script rather than re-stating our own rule.
  const negation = script.match(/!\(([^)]*)\)/);
  assert.ok(negation, `could not parse the exclusion list from test:unit: ${script}`);
  const patterns = negation[1].split('|').map((p) => p.trim()).filter(Boolean);
  assert.ok(patterns.length > 0, 'test:unit exclusion list is empty');

  const preds = patterns.map(globPred);
  const excludedByScript = testFiles().filter((base) => preds.some((pred) => pred(base)));
  const excludedByRule = testFiles().filter(isOutOfGate);
  assert.deepEqual(
    [...excludedByScript].sort(),
    [...excludedByRule].sort(),
    'test:unit exclusion drifted from isOutOfGate — the leaf gate would run a different set',
  );
});

test('gateFiles() equals every test file minus the gate-excluded set', () => {
  const gate = new Set(gateFiles().map(stem));
  const expected = testFiles().filter((base) => !isOutOfGate(base));
  assert.deepEqual([...gate].sort(), [...expected].sort());
});

test('every block has a pinned concurrency of at least one', () => {
  for (const block of BLOCK_ORDER) {
    assert.ok(
      Number.isInteger(CONCURRENCY[block]) && CONCURRENCY[block] >= 1,
      `block "${block}" has no valid concurrency pin`,
    );
  }
});