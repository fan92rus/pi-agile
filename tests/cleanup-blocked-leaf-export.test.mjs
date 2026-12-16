// Blocked-after-green regression (fix-blocked-after-green-root-defect-nested-run-export-gap):
// a leaf whose work-review blocks leaves NO result.json, and the engine's global gateBlocked latch
// skips persist-verdict — so cleanup is the only exporter left. It must export the agent-written
// .taskflow-mvp/gate-verdict.json AND the nested <worktree>/.pi/taskflows/runs state into the repo's
// results dir, byte-verified, before the worktree release; absent sources are skipped non-fatally.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cleanup = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'cleanup.mjs');

function makeLeaf(dir) {
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'README.md'), '# base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-focus/blocked-leaf', worktree, 'HEAD']).status, 0);
  return { repo, worktree };
}

function runCleanup({ repo, worktree }) {
  return spawnSync(process.execPath, [cleanup], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: worktree,
      TF_MVP_BRANCH: 'tf-focus/blocked-leaf',
      TF_MVP_TASK_ID: 'jk2ih.10',
      TF_MVP_RUN_ID: 'mxo52pu6-08df43',
    },
  });
}

test('blocked leaf exports gate-verdict.json and nested runs before release, with no result.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-blocked-leaf-'));
  try {
    const { repo, worktree } = makeLeaf(dir);

    // Blocked leaf shape: verdict artifact + nested run state present, result.json absent.
    const verdict = { verdict: 'block', blockers: [{ item: 'gate output unparsed', evidence: 'no parseable verdict JSON in stdout' }], minors: [], checks: [] };
    const meta = path.join(worktree, '.taskflow-mvp');
    fs.mkdirSync(meta, { recursive: true });
    fs.writeFileSync(path.join(meta, 'gate-verdict.json'), `${JSON.stringify(verdict)}\n`, 'utf8');
    // se8c remainder N2: the pre-merge gate writes worktree-gate.json + worktree-gate.log into the
    // leaf worktree; cleanup must export both into the results dir under the run-scoped names.
    const gateJson = { status: 'ok', exitCode: 0, command: 'npm test' };
    const gateLog = 'tests 3 pass 3 fail 0\n';
    fs.writeFileSync(path.join(meta, 'worktree-gate.json'), `${JSON.stringify(gateJson)}\n`, 'utf8');
    fs.writeFileSync(path.join(meta, 'worktree-gate.log'), gateLog, 'utf8');
    const runsSource = path.join(worktree, '.pi', 'taskflows', 'runs', 'mxo52pu6-08df43');
    fs.mkdirSync(runsSource, { recursive: true });
    fs.writeFileSync(path.join(runsSource, 'state.json'), '{"status":"blocked"}\n');

    const result = runCleanup({ repo, worktree });
    const text = (result.stdout || '') + (result.stderr || '');
    assert.equal(result.status, 0, `cleanup failed: ${text}`);
    assert.match(text, /result artifact absent/, 'a blocked leaf has no result.json to copy');

    const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
    const exportedVerdict = path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.gate-verdict.json');
    assert.ok(fs.existsSync(exportedVerdict), `gate-verdict export missing (stdout: ${text})`);
    assert.deepEqual(JSON.parse(fs.readFileSync(exportedVerdict, 'utf8')), verdict, 'exported verdict must parse to the source object');
    const exportedGateJson = path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.worktree-gate.json');
    assert.ok(fs.existsSync(exportedGateJson), `worktree-gate.json export missing (stdout: ${text})`);
    assert.deepEqual(JSON.parse(fs.readFileSync(exportedGateJson, 'utf8')), gateJson, 'exported worktree-gate.json must parse to the source object');
    const exportedGateLog = path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.worktree-gate.log');
    assert.ok(fs.existsSync(exportedGateLog), `worktree-gate.log export missing (stdout: ${text})`);
    assert.equal(fs.readFileSync(exportedGateLog, 'utf8'), gateLog, 'worktree-gate.log must be byte-identical to its source');
    const exportedRuns = path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.runs');
    const exportedState = path.join(exportedRuns, 'mxo52pu6-08df43', 'state.json');
    assert.ok(fs.existsSync(exportedState), `nested run state export missing (stdout: ${text})`);
    assert.equal(fs.readFileSync(exportedState, 'utf8'), '{"status":"blocked"}\n', 'nested run state must be byte-identical');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('absent verdict and runs sources are skipped non-fatally, exporting nothing for them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-blocked-leaf-absent-'));
  try {
    const { repo, worktree } = makeLeaf(dir);
    // No .taskflow-mvp/gate-verdict.json and no .pi/taskflows/runs in the worktree.

    const result = runCleanup({ repo, worktree });
    const text = (result.stdout || '') + (result.stderr || '');
    assert.equal(result.status, 0, `cleanup must stay non-fatal on absent sources: ${text}`);
    assert.match(text, /gate-verdict\.json/, 'the skip log names the missing verdict artifact');
    assert.match(text, /worktree-gate\.json/, 'the skip log names the missing worktree-gate.json');
    assert.match(text, /worktree-gate\.log/, 'the skip log names the missing worktree-gate.log');
    assert.match(text, /nested run state absent/, 'the skip log names the missing runs dir');
    const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
    assert.ok(!fs.existsSync(path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.gate-verdict.json')), 'nothing exported for an absent verdict');
    assert.ok(!fs.existsSync(path.join(resultsDir, 'jk2ih.10.mxo52pu6-08df43.runs')), 'nothing exported for an absent runs dir');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});