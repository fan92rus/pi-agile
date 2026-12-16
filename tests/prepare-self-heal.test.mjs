// prepare-self-heal: the residual-state self-heal contract shared by epic-prepare and
// workspace-prepare before `git worktree add` (openspec change
// prepare-self-heal-residual-locked-worktrees-orphan-git-tmp-pack-garbage-idempotent-re-run).
// Observed live 2026-12-16 (relampa mxq58e60): a locked worktree (reason initializing),
// orphaned git.exe processes and tmp_pack_* garbage made `git worktree add` hit the 120 s
// spawn timeout; restarts needed manual cleanup. These pins prove the heal helper at the
// workspace boundary: what it removes (locked registrations at the target path, stale pack
// temporaries), what it never touches (healthy worktrees, foreign paths, another repository,
// fresh temporaries, the target branch unless the leaf boundary asks for the drop), and the
// prune guard that keeps the epic-worktree-unreadable pin's routing intact.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initRepo } from './fixtures/preflight-worktree-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');
const phaseRunner = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'phase-runner.mjs');
const { healResidualState, TMP_PACK_STALE_AFTER_MS, acquireWorkspace } = await import(pathToFileURL(preflight));

const slash = (value) => String(value).replaceAll('\\', '/');

// Run the workspace-prepare phase through phase-runner.mjs, the same entry the campaign uses
// (tests/workspace-prepare-lock.test.mjs pattern): TF_MVP_* assignments, no def needed.
function runWorkspacePrepare(fixture, taskId, worktree) {
  const args = [
    phaseRunner, 'workspace-prepare',
    `TF_MVP_TASK_ID=${taskId}`,
    `TF_MVP_REPO=${slash(fixture)}`,
    `TF_MVP_WORKTREE_CWD=${slash(worktree)}`,
    `TF_MVP_BRANCH=tf-focus/${taskId}`,
  ];
  const r = spawnSync(process.execPath, args, { cwd: fixture, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Build the exact residual shape of a killed `git worktree add`: a real registration locked
// with reason 'initializing' at the worktree path (pi-agile-9mm / relampa mxq58e60).
function lockWorktree(git, worktree, branch, reason = 'initializing') {
  assert.equal(git(['worktree', 'add', '-q', '-b', branch, worktree, 'HEAD']).status, 0);
  assert.equal(git(['worktree', 'lock', '--reason', reason, worktree]).status, 0);
}

function makeTmpPack(git, repo, name, ageMs) {
  const packDir = path.join(repo, '.git', 'objects', 'pack');
  fs.mkdirSync(packDir, { recursive: true });
  const file = path.join(packDir, name);
  fs.writeFileSync(file, 'interrupted pack fragment\n');
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
  return file;
}

const listOut = (git) => git(['worktree', 'list', '--porcelain']).stdout;

test('heal removes a locked worktree at the target path and keeps the branch ref', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-locked-'));
  try {
    const { repo, git } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    lockWorktree(git, worktree, 'tf-campaign/heal');
    const logs = [];
    const result = healResidualState({ repo, worktree, log: (m) => logs.push(m) });
    assert.ok(result.actions.some((a) => a.startsWith('removed-locked-worktree:')),
      `the locked registration must be removed, got ${JSON.stringify(result.actions)}`);
    assert.equal(fs.existsSync(worktree), false, 'the worktree directory must be gone');
    // Line-anchored: the porcelain lock line starts a line; an unanchored /locked/ would also
    // match temp-directory names that contain the word.
    assert.doesNotMatch(listOut(git), /^locked/m, 'the lock must be gone');
    // The branch is the work: without dropStaleBranch the heal never deletes it.
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/heal']).status, 0,
      'heal without dropStaleBranch must not delete the branch');
    assert.equal(git(['rev-parse', 'refs/heads/tf-campaign/heal']).stdout.trim() !== '', true);
    assert.ok(logs.length, 'the heal must log what it did');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('heal drops the stale branch only when the leaf boundary asks (dropStaleBranch)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-drop-'));
  try {
    const { repo, git } = initRepo(dir);
    // A branch left behind by a killed run, checked out nowhere.
    assert.equal(git(['branch', 'tf-campaign/dropme']).status, 0);
    const dropped = healResidualState({ repo, worktree: path.join(dir, 'free'), branch: 'tf-campaign/dropme', dropStaleBranch: true });
    assert.ok(dropped.actions.includes('dropped-branch:tf-campaign/dropme'),
      `the leaf boundary must drop the stale branch, got ${JSON.stringify(dropped.actions)}`);
    assert.notEqual(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/dropme']).status, 0, 'the branch must be gone');

    // Counterfactual: the branch checked out in ANOTHER worktree is never dropped.
    const other = path.join(dir, 'other');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/live', other, 'HEAD']).status, 0);
    const kept = healResidualState({ repo, worktree: path.join(dir, 'free'), branch: 'tf-campaign/live', dropStaleBranch: true });
    assert.ok(!kept.actions.some((a) => a.startsWith('dropped-branch:')),
      `a branch checked out elsewhere must survive the heal, got ${JSON.stringify(kept.actions)}`);
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/live']).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prune guard: a prunable registration at the target path suppresses the global prune', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-prune-'));
  try {
    const { repo, git } = initRepo(dir);
    const target = path.join(dir, 'wt-target');
    const foreign = path.join(dir, 'wt-foreign');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/p1', target, 'HEAD']).status, 0);
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/p2', foreign, 'HEAD']).status, 0);
    // Both directories vanish: both registrations become prunable. The target-path one is the
    // decision tree's business (epic NIT pin: registered-but-missing refuses as
    // epic-worktree-unreadable); the heal must not re-route it by pruning underneath.
    fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(foreign, { recursive: true, force: true });
    const result = healResidualState({ repo, worktree: target });
    assert.ok(!result.actions.includes('prune'), 'global prune must be skipped while the target path holds a prunable registration');
    const list = listOut(git);
    assert.match(list, /prunable/, 'both dead registrations must survive the skipped prune');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prune runs (and clears foreign dead registrations) when the target path is not prunable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-prune2-'));
  try {
    const { repo, git } = initRepo(dir);
    const foreign = path.join(dir, 'wt-foreign');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/p2', foreign, 'HEAD']).status, 0);
    fs.rmSync(foreign, { recursive: true, force: true });
    const target = path.join(dir, 'wt-target'); // does not exist at all: nothing prunable at target
    const result = healResidualState({ repo, worktree: target });
    assert.ok(result.actions.includes('prune'), 'with no prunable registration at the target path the global prune must run');
    assert.doesNotMatch(listOut(git), /prunable/, 'the foreign dead registration must be pruned');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tmp_pack cleanup: stale files deleted, fresh temporaries and foreign names kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-pack-'));
  try {
    const { repo, git } = initRepo(dir);
    assert.equal(TMP_PACK_STALE_AFTER_MS, 5 * 60_000, 'the staleness threshold is the named 5-minute constant (O1)');
    const stale = makeTmpPack(git, repo, 'tmp_pack_stale123', 60 * 60_000); // 1 h old
    const fresh = makeTmpPack(git, repo, 'tmp_pack_fresh456', 0); // live pack operation owns it
    const other = path.join(repo, '.git', 'objects', 'pack', 'pack-abc.idx');
    fs.writeFileSync(other, 'not a temporary\n');
    const oldOther = new Date(Date.now() - 60 * 60_000);
    fs.utimesSync(other, oldOther, oldOther);
    const result = healResidualState({ repo, worktree: path.join(dir, 'wt') });
    assert.ok(result.actions.includes(`removed-tmp-pack:${path.basename(stale)}`),
      `the stale tmp_pack must be removed, got ${JSON.stringify(result.actions)}`);
    assert.equal(fs.existsSync(stale), false, 'the stale tmp_pack file must be gone');
    assert.equal(fs.existsSync(fresh), true, 'a fresh tmp_pack (live pack operation) must be kept');
    assert.equal(fs.existsSync(other), true, 'non-tmp_pack files must never be touched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scope guard: a foreign locked worktree with a live directory is left untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-foreign-'));
  try {
    const { repo, git } = initRepo(dir);
    const foreign = path.join(dir, 'wt-foreign');
    lockWorktree(git, foreign, 'tf-campaign/foreign', 'operator');
    const target = path.join(dir, 'wt-target');
    const result = healResidualState({ repo, worktree: target });
    assert.ok(!result.actions.some((a) => a.startsWith('removed-locked-worktree:')),
      `a locked worktree at another path must survive, got ${JSON.stringify(result.actions)}`);
    assert.equal(fs.existsSync(foreign), true, 'the foreign directory must survive');
    assert.match(listOut(git), /^locked/m, 'the foreign lock must survive');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scope guard: another repository is byte-identical after the heal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-otherrepo-'));
  try {
    const a = initRepo(path.join(dir, 'a'));
    const b = initRepo(path.join(dir, 'b'));
    // Repo b holds its own residuals; repo a is the heal target.
    lockWorktree(b.git, path.join(dir, 'b', 'wt'), 'tf-campaign/bwt', 'initializing');
    const bPack = makeTmpPack(b.git, b.repo, 'tmp_pack_b', 60 * 60_000);
    const snapshot = {
      list: listOut(b.git),
      lock: fs.readFileSync(path.join(b.repo, '.git', 'worktrees', 'wt', 'locked'), 'utf8'),
      pack: fs.readFileSync(bPack, 'utf8'),
      packMtime: fs.statSync(bPack).mtimeMs,
    };
    const aWorktree = path.join(dir, 'a', 'wt');
    lockWorktree(a.git, aWorktree, 'tf-campaign/awt', 'initializing');
    healResidualState({ repo: a.repo, worktree: aWorktree });
    assert.equal(listOut(b.git), snapshot.list, "repo b's worktree registrations must be untouched");
    assert.equal(fs.readFileSync(path.join(b.repo, '.git', 'worktrees', 'wt', 'locked'), 'utf8'), snapshot.lock, "repo b's lock must be untouched");
    assert.equal(fs.readFileSync(bPack, 'utf8'), snapshot.pack, "repo b's pack garbage must be untouched");
    assert.equal(fs.statSync(bPack).mtimeMs, snapshot.packMtime, "repo b's pack mtime must be untouched");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a healthy unlocked worktree at the target path is never removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-healthy-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/healthy', worktree, 'HEAD']).status, 0);
    const result = healResidualState({ repo, worktree });
    assert.ok(!result.actions.some((a) => a.startsWith('removed-locked-worktree:')),
      `an unlocked worktree must never be removed, got ${JSON.stringify(result.actions)}`);
    assert.equal(fs.existsSync(path.join(worktree, '.git')), true, 'the healthy worktree must survive');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha, 'its HEAD must survive');
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/healthy']).status, 0, 'its branch must survive');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the heal is idempotent: a second heal over cleaned residuals is a no-op', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-idem-'));
  try {
    const { repo, git } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    lockWorktree(git, worktree, 'tf-campaign/idem');
    makeTmpPack(git, repo, 'tmp_pack_idem', 60 * 60_000);
    const first = healResidualState({ repo, worktree });
    assert.ok(first.actions.length, 'the first heal must do work');
    const second = healResidualState({ repo, worktree });
    assert.equal(second.actions.filter((a) => !a.startsWith('prune')).length, 0,
      `the second heal must be a no-op, got ${JSON.stringify(second.actions)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the heal performs no process management (no kill/signal primitives)', () => {
  assert.equal(typeof healResidualState, 'function', 'the heal helper must be exported');
  const source = String(healResidualState);
  assert.doesNotMatch(source, /taskkill|process\.kill|\.kill\(|killSync|SIGKILL|SIGTERM/,
    'the heal must never kill or signal a process (owner scope guard)');
});

test('acquireWorkspace cleans stale tmp_pack garbage during acquisition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-acquire-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const stale = makeTmpPack(git, repo, 'tmp_pack_acquire', 60 * 60_000);
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/acquire', head: sha, log: () => {} });
    assert.equal(outcome.mode, 'created');
    assert.equal(fs.existsSync(stale), false, 'the stale tmp_pack must be gone after acquisition');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanup runs between attempts: the heal is observed between consecutive add attempts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-between-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const branch = 'tf-campaign/between';
    const calls = [];
    const sleeps = [];
    const reAddResults = [];
    let addAttempts = 0;
    const gitSpy = (cwd, args, timeoutMs) => {
      calls.push(args.join(' '));
      if (args[0] === 'worktree' && args[1] === 'add') {
        addAttempts += 1;
        // The timed-out-add shape (relampa mxq58e60): the attempt leaves its own residual -
        // a real locked registration at the target path - then reports ETIMEDOUT. The re-add
        // only succeeds when the heal between attempts freed the name and the path.
        const reAdd = git(['worktree', 'add', '-q', '-b', branch, worktree, sha]);
        if (reAdd.status === 0) git(['worktree', 'lock', '--reason', 'initializing', worktree]);
        reAddResults.push(reAdd.status);
        return {
          status: null,
          signal: 'SIGTERM',
          error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
          stdout: '',
          stderr: '',
        };
      }
      void timeoutMs;
      return git(args, cwd);
    };
    let thrown;
    try {
      acquireWorkspace({ repo, worktree, branch, head: sha, git: gitSpy, sleep: (ms) => sleeps.push(ms), log: () => {} });
    } catch (error) { thrown = error; }
    assert.ok(thrown, 'a permanently failing add must fail the acquisition');
    assert.equal(addAttempts, 3, 'the bounded schedule is the hard cap');
    assert.deepEqual(reAddResults, [0, 0, 0],
      'every attempt must be able to re-create its residual: the heal between attempts frees the branch name and the path (without it, attempts 2-3 fail pointlessly)');
    assert.deepEqual(sleeps, [500, 2000, 5000], 'the backoff schedule stays unchanged');
    const addIdx = calls.map((call, index) => (call.startsWith('worktree add') ? index : -1)).filter((index) => index >= 0);
    assert.equal(addIdx.length, 3);
    for (let k = 0; k < addIdx.length - 1; k += 1) {
      const between = calls.slice(addIdx[k] + 1, addIdx[k + 1]);
      const seen = (prefix) => between.some((call) => call.startsWith(prefix));
      assert.ok(seen('worktree list'), `heal must list worktrees between add ${k + 1} and ${k + 2}: ${between.join(' | ')}`);
      assert.ok(seen('worktree unlock'), `heal must unlock the residual between add ${k + 1} and ${k + 2}: ${between.join(' | ')}`);
      assert.ok(seen('worktree remove'), `heal must remove the residual between add ${k + 1} and ${k + 2}: ${between.join(' | ')}`);
      assert.ok(seen('worktree prune'), `heal must prune between add ${k + 1} and ${k + 2}: ${between.join(' | ')}`);
      assert.ok(seen('rev-parse --git-path'), `heal must scan the pack directory between add ${k + 1} and ${k + 2}: ${between.join(' | ')}`);
    }
    // The failure diagnostics name the command, the timeout value and the stderr (unchanged shape).
    assert.match(thrown.message, /git worktree add/);
    assert.match(thrown.message, /timed out after/);
    assert.match(thrown.message, /stderr:/);
    assert.match(thrown.message, /after 3 attempts/);
    // The heal runs BETWEEN attempts only: the final attempt's own residual is still there,
    // for the next prepare run to heal (restart idempotence carries it).
    assert.match(listOut(git), /^locked/m, 'the last attempt\'s residual survives: heal is between-attempts, not post-final');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace-prepare phase self-heals the same residuals; restart is idempotent without cleanup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfheal-phase-'));
  try {
    const { repo, git } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    // The residuals of a failed prepare: locked 'initializing' worktree at the target path,
    // backdated tmp_pack garbage, branch ref present.
    git(['branch', 'tf-focus/phase']);
    git(['worktree', 'add', '-q', worktree, 'tf-focus/phase']);
    git(['worktree', 'lock', '--reason', 'initializing', worktree]);
    const tmpPack = makeTmpPack(git, repo, 'tmp_pack_phase', 60 * 60_000);
    // Restart idempotence: the SAME prepare command three times - run 1 heals the residuals
    // (created), run 2 adopts (reused), run 3 still succeeds - no operator cleanup anywhere.
    const expectations = [
      /WORKSPACE PREPARE OK mode=created/,
      /WORKSPACE PREPARE OK mode=reused/,
      /WORKSPACE PREPARE OK mode=reused/,
    ];
    for (const [index, expect] of expectations.entries()) {
      const r = runWorkspacePrepare(repo, 'phase', worktree);
      assert.equal(r.code, 0, `run ${index + 1} failed: ${r.stderr}\n${r.stdout}`);
      assert.match(r.stdout, expect, `run ${index + 1}`);
    }
    assert.equal(fs.existsSync(tmpPack), false, 'the stale tmp_pack must be gone after the first completing run');
    assert.doesNotMatch(git(['worktree', 'list', '--porcelain']).stdout, /^locked/m, 'the lock must be gone');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).status, 0, 'the worktree is usable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});