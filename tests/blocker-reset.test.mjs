import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resetBlockerMirrors } from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';

test('resetBlockerMirrors removes only plan.json and work.json, keeps other entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocker-reset-'));
  try {
    fs.writeFileSync(path.join(dir, 'plan.json'), '{"stale":true}');
    fs.writeFileSync(path.join(dir, 'work.json'), '{"stale":true}');
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
    const removed = resetBlockerMirrors({ blockerDir: dir });
    assert.deepEqual(removed, ['plan.json', 'work.json']);
    assert.equal(fs.existsSync(path.join(dir, 'plan.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'work.json')), false);
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resetBlockerMirrors is a no-op for a missing directory, missing files, or no blockerDir', () => {
  const missing = path.join(os.tmpdir(), 'blocker-reset-missing-' + process.pid);
  assert.deepEqual(resetBlockerMirrors({ blockerDir: missing }), []);
  assert.deepEqual(resetBlockerMirrors({ blockerDir: '' }), []);
  assert.deepEqual(resetBlockerMirrors({ blockerDir: undefined }), []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocker-reset-'));
  try {
    assert.deepEqual(resetBlockerMirrors({ blockerDir: dir }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
