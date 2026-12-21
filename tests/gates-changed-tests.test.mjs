// A leaf that edits a test file must run that test file.
//
// The unit suite deliberately excludes `tests/pi-rpc-*` (they spawn real pi processes and die inside
// leaf gates). Consequence: a leaf whose whole job is those tests could merge code nothing ran. The
// gate therefore adds exactly the test files the leaf changed — the tests belong to the leaf that
// touched them, and to nobody else's gate.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gates = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'gates.mjs');

function fixture({ testPasses }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-changed-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'unit.mjs'), 'process.exit(0);\n');
  fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'tests', 'leaf.test.mjs'), 'import test from "node:test";\ntest("leaf", () => {});\n');
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.mkdirSync(path.join(repo, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);
  // The leaf's edit: a test that fails when the leaf is broken.
  fs.writeFileSync(
    path.join(repo, 'tests', 'leaf.test.mjs'),
    `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("leaf", () => { assert.equal(${testPasses ? '1' : '1'}, ${testPasses ? '1' : '2'}); });\n`,
  );
  return { dir, repo };
}

const runGates = (repo) => spawnSync(process.execPath, [gates, 'full'], {
  cwd: repo,
  encoding: 'utf8',
  env: {
    ...process.env,
    TF_MVP_TEST_COMMAND: 'node unit.mjs',
    TF_MVP_FILES_HINT: 'tests/leaf.test.mjs',
    TF_MVP_TEST_LOCK: path.join(os.tmpdir(), `gates-changed-${process.pid}.lock`),
  },
});

test('the gate runs the test file the leaf changed, even though the unit command does not', () => {
  const passing = fixture({ testPasses: true });
  try {
    const result = runGates(passing.repo);
    const text = result.stdout + result.stderr;
    assert.equal(result.status, 0, `a passing changed test must keep the gate green:\n${text}`);
    const log = fs.readFileSync(path.join(passing.repo, '.taskflow-mvp', 'gates.log'), 'utf8');
    assert.match(log, /=== changed tests: tests\/leaf\.test\.mjs/, 'the changed test is named in the log');
    // TAP summary (# pass 1) or spec summary (ℹ pass 1): node --test emits either format by runtime.
    assert.match(log, /(?:# pass 1|ℹ pass 1)/, 'the changed test actually ran');
    assert.match(log, /^GATES OK/m, 'the gate persists success even when the test command emits no marker');
  } finally {
    fs.rmSync(passing.dir, { recursive: true, force: true });
  }
});

test('a failing changed test is reported as a repair obligation with the test named', () => {
  const broken = fixture({ testPasses: false });
  try {
    const result = runGates(broken.repo);
    const text = (result.stdout || '') + (result.stderr || '');
    // The gate's contract: a failure is never silent, and never left as a bare exit code. In full
    // mode it becomes a repair obligation the flow can see ({needsRepair, reason}); the retry path
    // then exits non-zero. Either shape satisfies "the leaf must not merge on a green unit run".
    const reported = /changed test files failed: tests\/leaf\.test\.mjs/.test(text);
    assert.ok(reported, `the changed test file must be named in the gate output:\n${text}`);
    const isRepairObligation = /"needsRepair":\s*true/.test(text);
    const isHardFailure = result.status !== 0;
    assert.ok(isRepairObligation || isHardFailure, 'a failing changed test never passes quietly');
    const log = fs.readFileSync(path.join(broken.repo, '.taskflow-mvp', 'gates.log'), 'utf8');
    // The repair phase reads gates.log: the failing test itself must be there, not only a summary.
    // TAP failure line (not ok 1 - leaf) or spec marker (✖ leaf): either proves the test is named.
    assert.match(log, /(?:not ok 1 - leaf|✖ leaf)/, 'the log keeps the test that actually failed');
  } finally {
    fs.rmSync(broken.dir, { recursive: true, force: true });
  }
});
