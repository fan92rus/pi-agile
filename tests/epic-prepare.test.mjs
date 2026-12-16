import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(process.cwd(), 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'epic-prepare.mjs');

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}

// A repo that declares its own dependency setup, mirroring the fixture in tests/preflight-deps.test.mjs:
// setup.sh installs a small package into node_modules and leaves a marker file, so a test can prove
// setup ran (marker present) or did not run (marker absent). Committed on master, so every worktree
// cut from the repo carries the script.
const SETUP_OK = `#!/usr/bin/env bash
set -euo pipefail
mkdir -p node_modules/dep
printf '%s\\n' 'module.exports = 42;' > node_modules/dep/index.js
printf '%s\\n' '{"name":"dep","main":"index.js"}' > node_modules/dep/package.json
printf 'ran\\n' > .taskflow-setup-ran
`;

function makeRepo(t, { setupScript } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-prepare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  if (setupScript !== undefined) {
    fs.mkdirSync(path.join(repo, '.taskflow'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.taskflow', 'setup.sh'), setupScript);
    git(repo, ['add', '--', '.taskflow']);
  }
  git(repo, ['add', '--', 'a.txt']);
  git(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return repo;
}

function run(scriptArgs, cwd) {
  const r = spawnSync(process.execPath, [script, ...scriptArgs], { cwd, encoding: 'utf8', windowsHide: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

test('fresh epic prepares OK; a second run resumes instead of refusing', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/e1';
  const worktree = path.join(path.dirname(repo), 'epic-e1').replaceAll('\\', '/');
  const first = run([repo, branch, worktree], repo);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /EPIC PREPARE OK/);
  const second = run([repo, branch, worktree], repo);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /EPIC PREPARE RESUME/, 'relampa class-2: restart adopts its own epic artifacts');
});

test('branch without worktree re-attaches at the existing tip; never resets', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/e2';
  const worktree = path.join(path.dirname(repo), 'epic-e2').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  fs.rmSync(path.join(path.dirname(repo), 'epic-e2'), { recursive: true, force: true });
  git(repo, ['worktree', 'prune']);
  const third = run([repo, branch, worktree], repo);
  assert.equal(third.status, 0, third.out);
  assert.match(third.out, /EPIC PREPARE REATTACH/);
});

test('B1: RESUME refuses a worktree with a different branch checked out', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-b1').split(path.sep).join('/');
  git(repo, ['worktree', 'add', '-b', 'other-branch', wtDir]);
  git(repo, ['branch', 'tf-epic/b1']);
  const r = run([repo, 'tf-epic/b1', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-branch-mismatch/);
});

test('R2: REATTACH refuses to delete a surviving unregistered directory', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-r2').split(path.sep).join('/');
  assert.equal(run([repo, 'tf-epic/r2', wtDir], repo).status, 0);
  // Drop the registration by hand: `git worktree prune` is a no-op while the directory exists.
  fs.rmSync(path.join(repo, '.git', 'worktrees'), { recursive: true, force: true });
  fs.writeFileSync(path.join(path.dirname(repo), 'epic-r2', 'precious.txt'), 'keep me\n');
  const r = run([repo, 'tf-epic/r2', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-dir-exists/);
  assert.ok(fs.existsSync(path.join(path.dirname(repo), 'epic-r2', 'precious.txt')), 'the surviving directory is untouched');
});

test('NIT: a registered-but-missing worktree directory fails with a named error, not ENOENT', (t) => {
  const repo = makeRepo(t);
  const wtDir = path.join(path.dirname(repo), 'epic-nit').split(path.sep).join('/');
  assert.equal(run([repo, 'tf-epic/nit', wtDir], repo).status, 0);
  // Keep the registration, drop only the directory: registered-but-missing hits RESUME.
  fs.rmSync(path.dirname(repo).split(path.sep).join('/') + '/epic-nit', { recursive: true, force: true });
  const r = run([repo, 'tf-epic/nit', wtDir], repo);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /epic-worktree-unreadable/);
});

test('RESUME repairs a missing node_modules by running the committed .taskflow/setup.sh', (t) => {
  const repo = makeRepo(t, { setupScript: SETUP_OK });
  const branch = 'tf-epic/deps-repair';
  const worktree = path.join(path.dirname(repo), 'epic-deps-repair').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0); // fresh prepare
  // The fresh path installs nothing (unchanged contract): the epic worktree starts bare.
  assert.equal(fs.existsSync(path.join(worktree, 'node_modules')), false);
  const resumed = run([repo, branch, worktree], repo);
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /EPIC PREPARE RESUME/);
  assert.ok(fs.existsSync(path.join(worktree, 'node_modules')),
    'node_modules must exist after the repair (directory or junction)');
  assert.ok(fs.existsSync(path.join(worktree, '.taskflow-setup-ran')),
    'the committed setup.sh must have run in the worktree');
  // Gate postcondition: the package the setup installed resolves from the epic worktree.
  const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(require("dep")))'],
    { cwd: worktree, encoding: 'utf8' });
  assert.equal(probe.stdout, '42', `dependency not resolvable from the worktree: ${probe.stderr}`);
});

const SETUP_FAIL = `#!/usr/bin/env bash
set -euo pipefail
echo "boom: simulated setup failure" >&2
exit 7
`;

test('RESUME propagates a failing .taskflow/setup.sh as EPIC PREPARE FAIL', (t) => {
  const repo = makeRepo(t, { setupScript: SETUP_FAIL });
  const branch = 'tf-epic/deps-fail';
  const worktree = path.join(path.dirname(repo), 'epic-deps-fail').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  const resumed = run([repo, branch, worktree], repo);
  assert.notEqual(resumed.status, 0, 'a failing setup must not resume silently');
  assert.match(resumed.out, /EPIC PREPARE FAIL/);
  assert.match(resumed.out, /exit 7/, 'the failure detail must carry the setup exit code');
  assert.match(resumed.out, /boom: simulated setup failure/, 'the failure detail must carry the setup output');
});

test('RESUME with an intact node_modules directory skips setup', (t) => {
  const repo = makeRepo(t, { setupScript: SETUP_OK });
  const branch = 'tf-epic/deps-intact';
  const worktree = path.join(path.dirname(repo), 'epic-deps-intact').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  fs.mkdirSync(path.join(worktree, 'node_modules'), { recursive: true }); // dependencies already present
  const resumed = run([repo, branch, worktree], repo);
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /EPIC PREPARE RESUME/);
  assert.equal(fs.existsSync(path.join(worktree, '.taskflow-setup-ran')), false,
    'setup must not run when node_modules is present');
});

test('RESUME treats a node_modules junction as present and skips setup',
  { skip: process.platform !== 'win32' ? 'junctions are Windows-only' : false }, (t) => {
  const repo = makeRepo(t, { setupScript: SETUP_OK });
  const branch = 'tf-epic/deps-junction';
  const worktree = path.join(path.dirname(repo), 'epic-deps-junction').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  const target = path.join(path.dirname(repo), 'nm-target');
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(worktree, 'node_modules'), 'junction');
  const resumed = run([repo, branch, worktree], repo);
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /EPIC PREPARE RESUME/);
  assert.equal(fs.existsSync(path.join(worktree, '.taskflow-setup-ran')), false,
    'a junction counts as present: setup must not run');
});

test('RESUME tolerates a missing node_modules when the repo has no .taskflow/setup.sh', (t) => {
  const repo = makeRepo(t); // no setup.sh committed
  const branch = 'tf-epic/deps-no-setup';
  const worktree = path.join(path.dirname(repo), 'epic-deps-no-setup').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0);
  const resumed = run([repo, branch, worktree], repo);
  assert.equal(resumed.status, 0, resumed.out);
  assert.match(resumed.out, /EPIC PREPARE RESUME/);
  assert.equal(fs.existsSync(path.join(worktree, 'node_modules')), false,
    'no setup.sh: no dependency setup is attempted, the gap belongs to the gate phase');
});

// === prepare-self-heal (openspec prepare-self-heal-residual-locked-worktrees-orphan-git-tmp-pack-garbage-idempotent-re-run) ===
// The epic-prepare heal runs BEFORE the decision tree: it removes a locked registration at the
// epic path and stale tmp_pack garbage, and NEVER deletes the epic branch ref - REATTACH
// re-adds on the surviving tip (the R2 "re-attaches at the existing tip; never resets" guarantee).

// The residual shape of a killed epic prepare: the epic branch ref exists, its worktree is
// registered and locked with reason 'initializing', and an interrupted pack left tmp_pack_*
// garbage (backdated past the staleness threshold) in the object store.
function makeEpicResidual(repo, worktree, branch) {
  git(repo, ['branch', branch]); // the helper asserts exit 0 and returns trimmed stdout
  git(repo, ['worktree', 'add', '-q', worktree, branch]);
  git(repo, ['worktree', 'lock', '--reason', 'initializing', worktree]);
  const packDir = path.join(repo, '.git', 'objects', 'pack');
  fs.mkdirSync(packDir, { recursive: true });
  const tmpPack = path.join(packDir, 'tmp_pack_fixture');
  fs.writeFileSync(tmpPack, 'interrupted pack fragment\n');
  const when = new Date(Date.now() - 60 * 60_000);
  fs.utimesSync(tmpPack, when, when);
  return tmpPack;
}

test('self-heal: a locked epic worktree + tmp_pack garbage heals into REATTACH; restart is idempotent', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/heal';
  const worktree = path.join(path.dirname(repo), 'epic-heal').replaceAll('\\', '/');
  const tmpPack = makeEpicResidual(repo, worktree, branch);
  const tip = git(repo, ['rev-parse', `refs/heads/${branch}`]);
  const r = run([repo, branch, worktree], repo);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /EPIC PREPARE REATTACH/);
  assert.equal(fs.existsSync(tmpPack), false, 'the stale tmp_pack garbage must be gone');
  const listAfter = git(repo, ['worktree', 'list', '--porcelain']); // helper returns trimmed stdout
  assert.doesNotMatch(listAfter, /^locked/m, `the lock must be gone; list=${JSON.stringify(listAfter)} run-out=${JSON.stringify(r.out)}`);
  assert.equal(git(repo, ['rev-parse', `refs/heads/${branch}`]), tip, 'the epic branch ref must survive the heal');
  assert.equal(git(worktree, ['rev-parse', 'HEAD']), tip, 'REATTACH re-adds at the surviving tip');
  // Restart idempotence: the same command again adopts the re-attached worktree without cleanup.
  const second = run([repo, branch, worktree], repo);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /EPIC PREPARE RESUME/);
});

test('REATTACH keeps the surviving branch tip: locked registration and no registration alike', (t) => {
  const repo = makeRepo(t);
  const branch = 'tf-epic/tip';
  const worktree = path.join(path.dirname(repo), 'epic-tip').replaceAll('\\', '/');
  assert.equal(run([repo, branch, worktree], repo).status, 0); // fresh prepare
  // Carry a commit on the epic branch: the tip is the work and must survive any heal.
  fs.writeFileSync(path.join(worktree, 'work.txt'), 'epic work\n');
  git(worktree, ['add', '--', 'work.txt']);
  git(worktree, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'epic work']);
  const tip = git(repo, ['rev-parse', `refs/heads/${branch}`]);
  assert.notEqual(tip, git(repo, ['rev-parse', 'HEAD']), 'the fixture must carry a real commit');
  // Shape 1: locked registration at the target path -> the heal removes it, REATTACH re-adds.
  git(repo, ['worktree', 'lock', '--reason', 'initializing', worktree]);
  const first = run([repo, branch, worktree], repo);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /EPIC PREPARE REATTACH/);
  assert.equal(git(repo, ['rev-parse', `refs/heads/${branch}`]), tip, 'shape 1: the branch ref still resolves to the pre-run tip');
  assert.equal(git(worktree, ['rev-parse', 'HEAD']), tip, 'shape 1: the re-attached worktree carries the tip');
  // Shape 2: no registration at all (directory removed) -> same guarantee, no branch deletion.
  fs.rmSync(worktree, { recursive: true, force: true });
  git(repo, ['worktree', 'prune']);
  const second = run([repo, branch, worktree], repo);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /EPIC PREPARE REATTACH/);
  assert.equal(git(repo, ['rev-parse', `refs/heads/${branch}`]), tip, 'shape 2: no branch deletion was issued against the epic branch');
  assert.equal(git(worktree, ['rev-parse', 'HEAD']), tip, 'shape 2: the re-attached worktree carries the tip');
});
