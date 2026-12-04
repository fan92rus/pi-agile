import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts');
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const run = (script, cwd, env) => spawnSync(process.execPath, [path.join(scripts, script)], { cwd, env, encoding: 'utf8' });

test('post-commit dirt records JSON failure, reports failed result, and cleanup removes leaf worktree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-export-tail-'));
  const repo = path.join(dir, 'repo');
  const wt = path.join(dir, 'wt');
  try {
    fs.mkdirSync(repo);
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.test'], ['config', 'user.name', 'Test']]) assert.equal(git(repo, ...args).status, 0);
    fs.mkdirSync(path.join(repo, '.beads'));
    fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'old\n');
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'clean\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'base');
    const base = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    assert.equal(git(repo, 'worktree', 'add', '-q', '-b', 'leaf-tail', wt, base).status, 0);
    const hook = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho dirty >> tracked.txt\n');
    fs.chmodSync(hook, 0o755);
    const bd = path.join(dir, 'bd.mjs');
    fs.writeFileSync(bd, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'exported\\n');\n`);
    const env = { ...process.env, TF_MVP_REPO: repo, TF_MVP_BD_BIN: `"${process.execPath}" "${bd}"`, TF_MVP_TASK_ID: 'tail-test', TF_MVP_RUN_ID: 'run-a', TF_MVP_WORKTREE_CWD: wt, TF_MVP_BRANCH: 'leaf-tail' };
    const exported = run('bd-export.mjs', repo, env);
    assert.equal(exported.status, 0, exported.stderr);
    const commit = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    assert.notEqual(commit, base, 'bead export commit landed');
    const failurePath = path.join(repo, '.pi', 'taskflows', 'tail-failures', 'tail-test.run-a.json');
    assert.equal(JSON.parse(fs.readFileSync(failurePath, 'utf8')).commit, commit);
    fs.mkdirSync(path.join(wt, '.taskflow-mvp'));
    const reported = run('report.mjs', repo, env);
    assert.equal(reported.status, 0, reported.stderr);
    const resultPath = path.join(wt, '.taskflow-mvp', 'result.json');
    const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    assert.equal(result.status, 'failed');
    assert.equal(result.tailFailure.commit, commit);
    const cleaned = run('cleanup.mjs', repo, env);
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.equal(fs.existsSync(wt), false);
    assert.ok(fs.existsSync(path.join(repo, '.pi', 'taskflows', 'results', 'tail-test.json')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a later run cannot erase an earlier run tail failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-export-runs-'));
  const repo = path.join(dir, 'repo');
  const wt = path.join(dir, 'wt');
  const writeMergeArtifacts = (commit) => {
    fs.mkdirSync(path.join(wt, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(wt, '.taskflow-mvp', 'bd-owner.json'), JSON.stringify({ closed: true, id: 'tail-test', commit }));
    fs.writeFileSync(path.join(wt, '.taskflow-mvp', 'merge-commit.txt'), `${commit}\n`);
  };
  try {
    fs.mkdirSync(repo);
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.test'], ['config', 'user.name', 'Test']]) assert.equal(git(repo, ...args).status, 0);
    fs.mkdirSync(path.join(repo, '.beads'));
    fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'old\n');
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'clean\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), '.pi/\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'base');
    const base = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    assert.equal(git(repo, 'worktree', 'add', '-q', '-b', 'leaf-retry', wt, base).status, 0);
    assert.equal(git(repo, 'checkout', '-q', '-b', 'side').status, 0);
    fs.writeFileSync(path.join(repo, 'side.txt'), 'side\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'side');
    assert.equal(git(repo, 'checkout', '-q', '-').status, 0);
    const bd = path.join(dir, 'bd.mjs');
    fs.writeFileSync(bd, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'exported\\n');\n`);
    const envA = { ...process.env, TF_MVP_REPO: repo, TF_MVP_BD_BIN: `"${process.execPath}" "${bd}"`, TF_MVP_TASK_ID: 'tail-test', TF_MVP_RUN_ID: 'run-a', TF_MVP_WORKTREE_CWD: wt, TF_MVP_BRANCH: 'leaf-retry' };
    const envB = { ...envA, TF_MVP_RUN_ID: 'run-b' };
    const failureA = path.join(repo, '.pi', 'taskflows', 'tail-failures', 'tail-test.run-a.json');
    const failureB = path.join(repo, '.pi', 'taskflows', 'tail-failures', 'tail-test.run-b.json');

    // Run A records a post-commit dirt failure before its report phase.
    const hook = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho dirty >> tracked.txt\n');
    fs.chmodSync(hook, 0o755);
    const exportA = run('bd-export.mjs', repo, envA);
    assert.equal(exportA.status, 0, exportA.stderr);
    const commitA = JSON.parse(fs.readFileSync(failureA, 'utf8')).commit;
    fs.rmSync(hook);
    git(repo, 'checkout', '--', 'tracked.txt');
    assert.equal(git(repo, 'merge', '--no-ff', '-q', '-m', 'merge A', 'side').status, 0);
    const mergeA = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    writeMergeArtifacts(mergeA);

    const noId = { ...envA };
    delete noId.TF_MVP_TASK_ID;
    const rejected = run('bd-export.mjs', repo, noId);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /TF_MVP_TASK_ID is required/);
    assert.equal(fs.existsSync(failureA), true, 'an early rejection preserves run A failure');

    // Run B succeeds for the same task while A has not reported yet.
    const exportB = run('bd-export.mjs', repo, envB);
    assert.equal(exportB.status, 0, exportB.stderr);
    assert.equal(fs.existsSync(failureB), false);
    assert.equal(fs.existsSync(failureA), true, 'run B must not erase run A failure');
    assert.equal(git(repo, 'checkout', '-q', 'side').status, 0);
    fs.writeFileSync(path.join(repo, 'side2.txt'), 'side2\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'side2');
    assert.equal(git(repo, 'checkout', '-q', '-').status, 0);
    assert.equal(git(repo, 'merge', '--no-ff', '-q', '-m', 'merge B', 'side').status, 0);
    const mergeB = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    writeMergeArtifacts(mergeB);
    const reportB = run('report.mjs', repo, envB);
    assert.equal(reportB.status, 0, reportB.stderr);
    const resultB = JSON.parse(fs.readFileSync(path.join(wt, '.taskflow-mvp', 'result.json'), 'utf8'));
    assert.equal(resultB.status, 'merged');
    assert.equal(resultB.tailFailure, undefined);

    // A's own report must still see A's failure after B ran.
    writeMergeArtifacts(mergeA);
    const reportA = run('report.mjs', repo, envA);
    assert.equal(reportA.status, 0, reportA.stderr);
    const resultA = JSON.parse(fs.readFileSync(path.join(wt, '.taskflow-mvp', 'result.json'), 'utf8'));
    assert.equal(resultA.status, 'failed');
    assert.equal(resultA.tailFailure.commit, commitA);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
