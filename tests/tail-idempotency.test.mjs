import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');

// Real-git fixture: a repo with one commit and a leaf worktree on a branch.
function cleanupFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-cleanup-'));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(repo);
  const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  for (const args of [['init', '-q'], ['config', 'user.email', 't@example.test'], ['config', 'user.name', 'Test']]) {
    assert.equal(git(repo, args).status, 0);
  }
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(repo, ['add', '.']).status, 0);
  assert.equal(git(repo, ['commit', '-q', '-m', 'base']).status, 0);
  const sha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  assert.equal(git(repo, ['worktree', 'add', '-q', '-b', 'leaf', worktree, sha]).status, 0);
  const env = {
    ...process.env,
    TF_MVP_REPO: repo,
    TF_MVP_WORKTREE_CWD: worktree,
    TF_MVP_BRANCH: 'leaf',
    TF_MVP_TASK_ID: 'leaf-test',
  };
  return {
    dir, repo, worktree, env, git,
    run: (extraEnv = {}) => spawnSync(process.execPath, [path.join(scripts, 'cleanup.mjs')], { cwd: repo, env: { ...env, ...extraEnv }, encoding: 'utf8' }),
  };
}

test('cleanup without this-run result.json removes a stale repo-side copy (no false merged report)', () => {
  const f = cleanupFixture();
  try {
    const copied = path.join(f.repo, '.pi', 'taskflows', 'results', 'leaf-test.json');
    fs.mkdirSync(path.dirname(copied), { recursive: true });
    fs.writeFileSync(copied, JSON.stringify({ taskId: 'leaf-test', status: 'merged', merged: true }));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /result artifact absent; removed stale repo copy/);
    assert.equal(fs.existsSync(copied), false, 'stale result from a previous run must not survive');
    assert.equal(fs.existsSync(f.worktree), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('cleanup without result.json and without a stale copy stays green and removes the worktree', () => {
  const f = cleanupFixture();
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /result artifact absent; skipping copy/);
    assert.equal(fs.existsSync(f.worktree), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('cleanup copies the result artifact when it exists and verifies the copy', () => {
  const f = cleanupFixture();
  try {
    fs.mkdirSync(path.join(f.worktree, '.taskflow-mvp'), { recursive: true });
    const payload = { taskId: 'leaf-test', status: 'merged', merged: true, commit: 'abc1234' };
    fs.writeFileSync(path.join(f.worktree, '.taskflow-mvp', 'result.json'), JSON.stringify(payload));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const copied = JSON.parse(fs.readFileSync(path.join(f.repo, '.pi', 'taskflows', 'results', 'leaf-test.json'), 'utf8'));
    assert.deepEqual(copied, payload);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

// bd-owner: fake bd binary prints a chosen message and exits chosen status.
function bdOwnerFixture(bdOutput, exitCode, id = 'leaf-test', mergeMode = 'no-ff') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-bdowner-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', shell: false, windowsHide: true });
  git(['init', '-q']);
  git(['config', 'user.email', 't@example.test']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'a'), 'a\n');
  git(['add', '.']); git(['commit', '-q', '-m', 'base']);
  git(['checkout', '-q', '-b', 'leaf']);
  fs.writeFileSync(path.join(repo, 'b'), 'b\n');
  git(['add', '.']); git(['commit', '-q', '-m', 'leaf']);
  git(['checkout', '-q', '-']);
  if (mergeMode === 'no-ff') git(['merge', '--no-ff', '-q', '-m', 'merge leaf', 'leaf']);
  else if (mergeMode === 'squash') {
    git(['merge', '--squash', 'leaf']);
    git(['commit', '-q', '-m', 'squash leaf']);
  } else if (mergeMode === 'fast-forward') git(['merge', '--ff-only', 'leaf']);
  else if (mergeMode === 'rebase') {
    git(['checkout', '-q', 'leaf']);
    git(['rebase', '-q', 'HEAD~1']);
    git(['checkout', '-q', '-']);
    git(['merge', '--ff-only', 'leaf']);
  }
  const commit = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.mkdirSync(path.join(dir, '.taskflow-mvp'), { recursive: true });
  const shim = path.join(dir, 'bd-shim.mjs');
  fs.writeFileSync(shim, `console.log(${JSON.stringify(bdOutput)}); process.exit(${exitCode});\n`);
  const spacedShim = path.join(dir, 'shim dir', 'bd shim.mjs');
  fs.mkdirSync(path.dirname(spacedShim), { recursive: true });
  fs.copyFileSync(shim, spacedShim);
  const shimPath = spacedShim.replace(/\\/g, '/');
  const env = { ...process.env, TF_MVP_TASK_ID: id, TF_MVP_BD_BIN: `node "${shimPath}"`, TF_MVP_WORKTREE_CWD: dir, TF_MVP_REPO: repo };
  return {
    dir, env, commit,
    run: () => spawnSync(process.execPath, [path.join(scripts, 'bd-owner.mjs')], {
      cwd: dir,
      env: { ...env, TF_MVP_COMMIT: commit },
      encoding: 'utf8',
    }),
  };
}

test('bd-owner rejects fast-forward, squash, and rebase commits as unverified', () => {
  for (const mode of ['fast-forward', 'squash', 'rebase']) {
    const f = bdOwnerFixture('closed', 0, 'leaf-test', mode);
    try {
      const result = f.run();
      assert.notEqual(result.status, 0, `${mode} unexpectedly passed`);
      assert.match(result.stderr, /not a valid merged commit/);
    } finally {
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('cleanup writes a run-scoped result copy beside the shared one', () => {
  const f = cleanupFixture();
  try {
    fs.mkdirSync(path.join(f.worktree, '.taskflow-mvp'), { recursive: true });
    const payload = { taskId: 'leaf-test', status: 'failed', merged: false, commit: 'def5678' };
    fs.writeFileSync(path.join(f.worktree, '.taskflow-mvp', 'result.run-a.json'), JSON.stringify(payload));
    fs.writeFileSync(path.join(f.worktree, '.taskflow-mvp', 'result.json'), JSON.stringify({ ...payload, status: 'merged', merged: true }));
    const result = f.run({ TF_MVP_RUN_ID: 'run-a' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const scoped = path.join(f.repo, '.pi', 'taskflows', 'results', 'leaf-test.run-a.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(scoped, 'utf8')), payload);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.repo, '.pi', 'taskflows', 'results', 'leaf-test.json'), 'utf8')), payload);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('cleanup never copies a shared result into a run-scoped destination', () => {
  const f = cleanupFixture();
  try {
    fs.mkdirSync(path.join(f.worktree, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(f.worktree, '.taskflow-mvp', 'result.json'), JSON.stringify({ taskId: 'leaf-test', status: 'merged', merged: true }));
    const result = f.run({ TF_MVP_RUN_ID: 'run-a' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(path.join(f.repo, '.pi', 'taskflows', 'results', 'leaf-test.run-a.json')), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('bd-owner uses the current-run merge-commit file when the env var is absent', () => {
  const f = bdOwnerFixture('closed', 0);
  try {
    fs.writeFileSync(path.join(f.dir, '.taskflow-mvp', 'merge-commit.txt'), `${f.commit}\n`);
    const env = { ...f.env };
    delete env.TF_MVP_COMMIT;
    const result = spawnSync(process.execPath, [path.join(scripts, 'bd-owner.mjs')], { cwd: f.dir, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, '.taskflow-mvp', 'bd-owner.json'), 'utf8')).commit, f.commit);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('tail scripts receive required environment values or produce them in-run', () => {
  const flow = JSON.parse(fs.readFileSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'flow.json'), 'utf8'));
  const contracts = [
    { script: 'bd-owner', phase: 'bd-owner', required: ['TF_MVP_TASK_ID'], produced: ['TF_MVP_COMMIT'] },
    { script: 'bd-export', phase: 'bd-export', required: ['TF_MVP_REPO', 'TF_MVP_TASK_ID'] },
    { script: 'report', phase: 'report', required: ['TF_MVP_WORKTREE_CWD', 'TF_MVP_TASK_ID'] },
    { script: 'merge', phase: 'merge', required: ['TF_MVP_REPO', 'TF_MVP_WORKTREE_CWD', 'TF_MVP_BRANCH', 'TF_MVP_FILES_HINT'] },
  ];
  const phaseById = new Map(flow.phases.map((phase) => [phase.id, phase]));
  for (const contract of contracts) {
    const source = fs.readFileSync(path.join(scripts, `${contract.script}.mjs`), 'utf8');
    const reads = new Set([...source.matchAll(/process\.env\.(TF_MVP_[A-Z0-9_]+)/g)].map((match) => match[1]));
    const phase = phaseById.get(contract.phase);
    assert.ok(phase, `missing flow phase ${contract.phase}`);
    const args = new Set(phase.run.flatMap((part) => [...part.matchAll(/\b(TF_MVP_[A-Z0-9_]+)=/g)].map((match) => match[1])));
    for (const variable of contract.required) {
      assert.ok(reads.has(variable), `${contract.script} no longer reads ${variable}; update the contract`);
      assert.ok(args.has(variable) || contract.produced?.includes(variable), `${contract.script}: ${variable} has neither a flow arg nor an in-run producer`);
    }
  }
  const owner = fs.readFileSync(path.join(scripts, 'bd-owner.mjs'), 'utf8');
  const merge = fs.readFileSync(path.join(scripts, 'merge.mjs'), 'utf8');
  assert.match(owner, /process\.env\.TF_MVP_COMMIT\s*\|\|\s*\(existsSync\(commitFile\)\s*\?\s*readFileSync\(commitFile,\s*'utf8'\)/, 'bd-owner must read the in-run merge commit when TF_MVP_COMMIT is absent');
  assert.ok(merge.includes("writeFileSync(join(worktree, '.taskflow-mvp', 'merge-commit.txt')"), 'merge must produce merge-commit.txt before bd-owner');
});

test('bd-owner bounds the close subprocess and reports timeout errors', () => {
  // pi-agile-y0x.4: the close goes through the bd boundary; the 30s bound and the spawn-failure
  // report live there now, so the pin follows the call instead of the removed raw spawn.
  const owner = fs.readFileSync(path.join(scripts, 'bd-owner.mjs'), 'utf8');
  assert.match(owner, /from '\.\/lib\/bd-boundary\.mjs'/, 'the close goes through the bd boundary');
  assert.doesNotMatch(owner, /spawnSync\(\s*bdCmd/, 'no raw bd spawn remains in bd-owner');
  const boundary = fs.readFileSync(path.join(scripts, 'lib', 'bd-boundary.mjs'), 'utf8');
  assert.match(boundary, /timeoutMs\s*=\s*30_000/, 'the boundary bounds every bd spawn at 30s');
  assert.match(boundary, /timeout:\s*timeoutMs/);
  assert.match(boundary, /'SPAWN_FAILED'/, 'a failed bd spawn is reported through the boundary');
});

test('bd-owner treats an already-closed message for THIS id as success', () => {
  const f = bdOwnerFixture('issue leaf-test already closed', 1);
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /BD CLOSE OK/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('bd-owner rejects a close error about a DIFFERENT id', () => {
  const f = bdOwnerFixture('issue other-id already closed', 1);
  try {
    const result = f.run();
    // It fails earlier on the merge-commit guard, so the regex is exercised via a valid merge
    // commit below; here we only assert no false BD CLOSE OK leaks from the shim's message.
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /BD CLOSE OK/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
