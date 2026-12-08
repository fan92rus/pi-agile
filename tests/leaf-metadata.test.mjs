// Two pipeline artefacts live in a leaf worktree: `.beads/issues.jsonl` (br re-exports it on every
// invocation, including the plan phase's plain reads) and `.taskflow-mvp/` (the leaf's own
// bookkeeping). Measured 2026-12-01: a leaf died with "forbidden changed file:
// .beads/issues.jsonl" purely because the planner read br — the gate could not tell pipeline side
// effect from leaf work. gates now ignores `.beads/` and still refuses `.taskflow-mvp/`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gates = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'gates.mjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-meta-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), '{"id":"a"}\n');
  fs.mkdirSync(path.join(repo, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.taskflow-mvp', 'state.txt'), 'leaf\n');
  fs.writeFileSync(path.join(repo, 'ok.mjs'), 'process.exit(0);\n');
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(path.join(repo, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);
  return { dir, repo, git };
}

const runGates = (repo, hints) => spawnSync(process.execPath, [gates, 'quick'], {
  cwd: repo,
  encoding: 'utf8',
  env: { ...process.env, TF_MVP_WORKTREE_CWD: repo, TF_MVP_FILES_HINT: hints, TF_MVP_TEST_COMMAND: 'node ok.mjs' },
});

test('gates ignores a br sync --flush-only rewrite, because every br read rewrites it', () => {
  const f = fixture();
  try {
    // Same file, new content: exactly what `br show` leaves behind.
    fs.writeFileSync(path.join(f.repo, '.beads', 'issues.jsonl'), '{"id":"a"}\n{"id":"b"}\n');
    const result = runGates(f.repo, 'ok.mjs');
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, `a br side effect must not fail the gate:\n${text}`);
    assert.match(text, /GATES OK/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('gates still refuses a change under .taskflow-mvp/', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.repo, '.taskflow-mvp', 'state.txt'), 'tampered\n');
    const result = runGates(f.repo, 'ok.mjs');
    const text = result.stdout + result.stderr;
    assert.notEqual(result.status, 0, 'leaf bookkeeping must stay out of the change set');
    assert.match(text, /forbidden changed file: \.taskflow-mvp\//);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
