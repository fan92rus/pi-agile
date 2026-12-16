// Regression pin for the spawnGit hardening (d029de4): spawnGit must resolve an absolute git
// binary instead of spawning bare `git` through PATH lookup. r10 audit C-1: the hardening shipped
// with zero test coverage, so reverting it to bare `spawnSync('git', ...)` kept the suite green.
//
// Mechanism: replace PATH with an empty directory, prove a bare `git` spawn ENOENTs under it
// (control — a passing pin cannot then be explained by PATH still containing git), then call the
// real spawnGit and require exit status 0. If spawnGit regresses to a bare PATH-based spawn, the
// control passes but spawnGit ENOENTs and this test goes red.
//
// The hardening is win32-only (GIT_ABSOLUTE_CANDIDATES); on POSIX spawnGit spawns bare `git` by
// design, so the pin skips there.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { spawnGit } from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';

// The absolute candidates spawnGit resolves (preflight.mjs GIT_ABSOLUTE_CANDIDATES), duplicated
// on purpose: the pin must notice if the product stops resolving an absolute binary.
const ABSOLUTE_GIT_CANDIDATES = [
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
];

test('spawnGit resolves an absolute git binary when PATH contains no git (pins d029de4)', (t) => {
  if (process.platform !== 'win32') {
    t.skip('the absolute-resolve hardening is win32-only; POSIX spawnGit spawns bare git by design');
    return;
  }
  const candidate = ABSOLUTE_GIT_CANDIDATES.find((file) => fs.existsSync(file));
  if (!candidate) {
    t.skip('no absolute git candidate exists on this machine; hardened and bare spawn are indistinguishable');
    return;
  }
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spawngit-pin-'));
  const originalPath = process.env.PATH;
  try {
    // Strip PATH down to an empty directory: no git executable is reachable by name.
    process.env.PATH = emptyDir;

    // Control: a bare spawn under the stripped PATH must fail with ENOENT, so a passing pin
    // cannot be explained by PATH still containing git.
    const control = spawnSync('git', ['--version'], { encoding: 'utf8', shell: false, windowsHide: true });
    assert.equal(control.error?.code, 'ENOENT', 'the stripped PATH must not resolve bare git (control)');
    assert.notEqual(control.status, 0, 'the control bare spawn must not succeed under the stripped PATH');

    // The hardened spawnGit resolves the binary by absolute path (PATH-independent) and must run.
    const result = spawnGit(emptyDir, ['--version']);
    assert.ok(!result.error, `spawnGit must not spawn-error under a stripped PATH: ${result.error?.code ?? 'unknown'}`);
    assert.equal(result.status, 0, `spawnGit must exit 0 under a stripped PATH (stderr: ${result.stderr})`);
    assert.match(result.stdout ?? '', /git version/, 'spawnGit must really have run git');
  } finally {
    process.env.PATH = originalPath;
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});