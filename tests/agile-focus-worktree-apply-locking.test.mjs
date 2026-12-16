// agile-focus-worktree group 3: the locked-serialization tests of the split
// tests/agile-focus-worktree-apply.test.mjs (r10-C4) — concurrent focus-merge runs, a contender
// leaf blocked by a running post-merge gate, and epic-land refusing a master-lock hold past its
// wait budget. These are the sleep-driven, lock-holder tests: kept together so a flake is
// attributable to lock serialization, not to gate or merge logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { git, makeFocusFixture, runPhase, writeDecisions, scripts, phaseRunner } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';
import { FOCUS_MERGE_IMPORTS, GROUP4_CLEAN_ENV, collect, exitOf, sleep, startLockHolder } from './fixtures/agile-focus-worktree/apply-helpers.mjs';

test('two concurrent focus-merge runs never overlap under one merge lock', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const holder = startLockHolder(lock, 4000);
  await sleep(300); // the holder owns the lock now
  const child = spawn(process.execPath, [phaseRunner, 'focus-merge',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`, `TF_MVP_MERGE_LOCK=${lock}`],
    { cwd: fx.repo, windowsHide: true });
  const output = collect(child);
  const exited = exitOf(child);
  await sleep(1200);
  assert.equal(child.exitCode, null, 'the second run must block on the lock while the holder owns it');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no mutation while the lock is held elsewhere');
  const code = await exited;
  assert.equal(code, 0, output());
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), 'the blocked run completes after the lock is released');
});

test('another leaf cannot merge while the post-merge gate holds the lock', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // A second leaf worktree on the same repo, prepared at the CURRENT master.
  const second = path.join(fx.dir, 'leaf-2');
  git(fx.repo, ['worktree', 'add', '-q', '-b', 'tf-focus/leaf-2', second, 'HEAD']);
  fs.mkdirSync(path.join(second, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(second, '.taskflow-mvp', 'base-sha.txt'), `${fx.masterSha()}\n`);
  fs.writeFileSync(path.join(second, 'app.mjs'), 'export const value = 3;\n');
  git(second, ['add', '--', 'app.mjs']);
  git(second, ['commit', '-qm', 'second leaf']);
  writeDecisions({ worktree: second }, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  // The gate runs with a slow command so the lock is still held when the contender starts.
  const gate = spawn(process.execPath, [phaseRunner, 'post-merge-gate',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`, `TF_MVP_MERGE_LOCK=${lock}`,
    'TF_MVP_GATE_COMMAND=node -e "setTimeout(() => {}, 2500)"'], { cwd: fx.repo, windowsHide: true });
  const gateOut = collect(gate);
  const gateExited = exitOf(gate);
  await sleep(600);
  assert.equal(gate.exitCode, null, 'the gate must still be running under the lock');
  const contender = spawn(process.execPath, [phaseRunner, 'focus-merge',
    'TF_MVP_TASK_ID=leaf-2', `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${second}`, `TF_MVP_MERGE_LOCK=${lock}`],
    { cwd: fx.repo, windowsHide: true });
  const contenderOut = collect(contender);
  const contenderExited = exitOf(contender);
  await sleep(900);
  assert.equal(contender.exitCode, null, 'the second leaf must block on the same lock during the gate');
  assert.equal(fs.existsSync(path.join(second, '.taskflow-mvp', 'merge-commit.txt')), false, 'no master mutation during the gate');
  assert.equal(gate.exitCode, null, 'the gate still holds the lock');
  assert.equal(await gateExited, 0, gateOut());
  assert.equal(await contenderExited, 0, contenderOut());
  assert.ok(fs.existsSync(path.join(second, '.taskflow-mvp', 'merge-commit.txt')), 'the blocked leaf merges after the gate releases');
});

// D2 (external-repo campaigns): the success side of the hold-relative budget relation — a
// sibling leaf behind a live holder does NOT time out when the baked budget covers the
// holder's expected hold plus margin (campaign.ts: budget = hold cap + margin >= 300_000;
// relation pinned from the builder constants in tests/campaign-builder.test.mjs). The refusal
// side (budget below the hold) is pinned by the epic-land test below. Test scale: hold 2 s +
// margin 1 s = budget 3 s, the same relation the campaign bake carries at full scale.
test('a sibling waiter with a hold-relative budget does not time out behind a live holder', async (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const holdMs = 2000;
  const budgetMs = holdMs + 1000;
  const holder = startLockHolder(lock, holdMs);
  await sleep(300); // the holder owns the lock now
  const child = spawn(process.execPath, [phaseRunner, 'focus-merge',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`,
    `TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_TEST_LOCK_WAIT_MS=${budgetMs}`],
    { cwd: fx.repo, windowsHide: true });
  const output = collect(child);
  const code = await exitOf(child);
  assert.equal(code, 0, output());
  assert.equal(output().includes('timed out waiting for merge lock'), false, 'the budget covers the hold: no timeout');
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), 'the waiter merges after the holder releases');
});

// audit r10 A-F3 (work-review blocker fix): epic-land is a campaign-launched phase that acquires
// the master merge lock, so its wait budget is the campaign-bound per-call value. A budget below
// the hold refuses loudly (non-zero, lock named, master unmoved) instead of waiting on the
// 5-minute shared default and landing behind the holder. Minimal repo (no leaf fixture): the
// timeout path never touches the tree beyond the pre-hold master SHA check.
test('epic-land refuses a master-lock hold longer than its wait budget, loudly and unmoved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-land-budget-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'l@l.com']);
    git(repo, ['config', 'user.name', 'L']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    git(repo, ['checkout', '-qb', 'tf-epic/demo']);
    fs.writeFileSync(path.join(repo, 'e.txt'), 'e\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'epic work']);
    git(repo, ['checkout', '-']);
    const baseSha = git(repo, ['rev-parse', 'HEAD']);
    const lock = path.join(dir, 'merge.lock');
    // A live holder owns the lock well past the landing's wait budget.
    const holder = startLockHolder(lock, 6000);
    await sleep(300);
    try {
      const out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], {
        encoding: 'utf8', windowsHide: true,
        env: { ...process.env, TF_MVP_MERGE_LOCK: lock, TF_MVP_TEST_LOCK_WAIT_MS: '1500', TF_MVP_RUN_ID: 'runB', TF_MVP_TASK_ID: 'camp' },
      });
      assert.notEqual(out.status, 0, 'a budget below the hold must fail the landing');
      const text = `${out.stderr}\n${out.stdout}`;
      assert.match(text, /timed out waiting for merge lock/);
      assert.ok(text.includes(lock), 'the refusal names the lock directory');
      assert.equal(git(repo, ['rev-parse', 'HEAD']), baseSha, 'master did not move');
    } finally {
      holder.kill();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});