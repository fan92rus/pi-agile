// 2026-12-03: the leaf result must carry the operator-stash artifact when a merge could not
// restore the operator's WIP (conflicted stash pop) — cleanup copies result.json into
// .pi/taskflows/results/<taskId>.json and the campaign summary aggregates it. A retained stash
// must never be silent.
//
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'report.mjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr || r.stdout}`);
    return r;
  };
  fs.writeFileSync(path.join(repo, 'f.txt'), 'x\n');
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const dir = path.join(root, '.taskflow-mvp');
  fs.mkdirSync(dir, { recursive: true });
  return { root, repo, dir, git };
}

function runReport(env, cwd, worktreeCwd) {
  return spawnSync(process.execPath, [script], {
    cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, TF_MVP_REPO: cwd, ...(worktreeCwd ? { TF_MVP_WORKTREE_CWD: worktreeCwd } : {}), ...env },
  });
}

test('leaf report marks the merge unverified when the commit is not an ancestor', (t) => {
  const fx = fixture(t);
  const result = runReport({ TF_MVP_COMMIT: 'deadbeef' }, fx.repo);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'failed');
  assert.equal(report.merged, false);
  assert.equal(report.operatorStash, undefined, 'no operator-stash artifact -> no field');
});

test('leaf report carries the operator-stash artifact when present', (t) => {
  const fx = fixture(t);
  const stash = { status: 'stash-retained', reason: 'conflict', wip: ['main.txt'], recover: 'git stash pop' };
  fs.writeFileSync(path.join(fx.dir, 'operator-stash.json'), `${JSON.stringify(stash, null, 2)}\n`);
  const result = runReport({}, fx.repo, fx.root);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.operatorStash, stash);
});
