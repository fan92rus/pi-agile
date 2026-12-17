import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const slash = (value) => value.replaceAll('\\', '/');
const phaseRunner = slash(fileURLToPath(new URL('../docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs', import.meta.url)));
const workspacePrepare = slash(fileURLToPath(new URL('../docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs', import.meta.url)));

function initFixture(dir) {
  const fixture = path.join(dir, 'repo');
  fs.mkdirSync(fixture, { recursive: true });
  const git = (args, cwd = fixture) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'lock@example.com']);
  git(['config', 'user.name', 'Lock Test']);
  fs.writeFileSync(path.join(fixture, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  // git worktree add runs post-checkout in the NEW worktree. The hook stamps every
  // add, so the log proves mutual exclusion rather than trusting a total duration.
  const log = slash(path.join(dir, 'adds.log'));
  const hook = path.join(fixture, '.git', 'hooks', 'post-checkout');
  fs.writeFileSync(hook, [
    '#!/bin/sh',
    `echo "S $(date +%s%3N)" >> "${log}"`,
    'sleep 1',
    `echo "E $(date +%s%3N)" >> "${log}"`,
    '',
  ].join('\n'), 'utf8');
  fs.chmodSync(hook, 0o755);
  return { fixture, git, log };
}

function runPrepare(fixture, taskId, worktree = path.join(fixture, `wt-${taskId}`), extraEnv = []) {
  const args = [
    phaseRunner, 'workspace-prepare',
    `TF_MVP_TASK_ID=${taskId}`,
    `TF_MVP_REPO=${slash(fixture)}`,
    `TF_MVP_WORKTREE_CWD=${slash(worktree)}`,
    `TF_MVP_BRANCH=tf-focus/${taskId}`,
    ...extraEnv,
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: fixture, encoding: 'utf8', windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function cleanup(dir, fixture, git) {
  for (const entry of String(git(['worktree', 'list', '--porcelain']).stdout || '').split(/\r?\n/)) {
    const target = entry.startsWith('worktree ') ? entry.slice('worktree '.length) : '';
    if (target && slash(target) !== slash(fixture)) git(['worktree', 'remove', '--force', target]);
  }
  git(['worktree', 'prune']);
  fs.rmSync(dir, { recursive: true, force: true });
}

test('four concurrent workspace-prepare phases never overlap git worktree add', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-prepare-lock-'));
  let fixture;
  let git;
  let log;
  try {
    ({ fixture, git, log } = initFixture(dir));
    const results = await Promise.all([1, 2, 3, 4].map((n) => runPrepare(fixture, `t${n}`)));
    for (const [index, result] of results.entries()) {
      assert.equal(result.code, 0, `prepare ${index + 1} failed: ${result.stderr}\n${result.stdout}`);
    }
    const events = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((line) => {
      const [kind, stamp] = line.trim().split(/\s+/);
      return { kind, stamp: Number(stamp) };
    });
    assert.equal(events.length, 8, 'one start and one end stamp per worktree add');
    for (let index = 0; index < 4; index += 1) {
      const start = events[index * 2];
      const end = events[index * 2 + 1];
      assert.equal(start.kind, 'S', `event ${index * 2} must be a start`);
      assert.equal(end.kind, 'E', `event ${index * 2 + 1} must be the matching end`);
      assert.ok(end.stamp >= start.stamp, 'the hook must end after it starts');
      if (index > 0) {
        assert.ok(start.stamp >= events[index * 2 - 1].stamp, `add ${index + 1} overlapped add ${index}`);
      }
    }
    assert.equal(fs.existsSync(path.join(fixture, '.git', 'tf-workspace-prepare.lock')), false,
      'the prepare lock must be released after success');
    const list = String(git(['worktree', 'list', '--porcelain']).stdout || '');
    assert.equal((list.match(/^worktree /gm) || []).length, 5, 'all four worktrees must be registered');
  } finally {
    if (fixture) cleanup(dir, fixture, git);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fatal prepare releases the lock for the next run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-prepare-fatal-'));
  let fixture;
  let git;
  try {
    ({ fixture, git } = initFixture(dir));
    const blocker = path.join(dir, 'not-a-worktree');
    fs.mkdirSync(blocker, { recursive: true });
    // Option A (pi-agile owner decision 2026-12-13): an unregistered directory at the worktree
    // path is orphan bookkeeping from a killed run — repair it (remove + prune) and acquire fresh.
    const repaired = await runPrepare(fixture, 'repaired', blocker);
    assert.equal(repaired.code, 0, `orphan directory must be repaired, not refused: ${repaired.stderr}`);
    assert.equal(fs.existsSync(path.join(fixture, '.git', 'tf-workspace-prepare.lock')), false,
      'the prepare lock must be released after the repair run');
    const ok = await runPrepare(fixture, 'good');
    assert.equal(ok.code, 0, `next prepare must succeed: ${ok.stderr}`);
  } finally {
    if (fixture) cleanup(dir, fixture, git);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prepare lock wait budget derives from worktreeAddTimeoutMs and reaches withLock', () => {
  const source = fs.readFileSync(workspacePrepare, 'utf8');
  // (a) the budget source is the existing preflight export, not a new env parser
  const importMatch = source.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/preflight\.mjs'/);
  assert.ok(importMatch, 'workspace-prepare.mjs must import the workspace boundary from ./preflight.mjs');
  const imported = importMatch[1].split(',').map((name) => name.trim());
  assert.ok(imported.includes('worktreeAddTimeoutMs'),
    `worktreeAddTimeoutMs must be imported from ./preflight.mjs (a new env parser is forbidden); imports: ${imported.join(', ')}`);
  // (b) the literal budget: three add attempts plus the 7500 ms backoff margin
  const budgetLine = 'const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500;';
  assert.ok(source.includes(budgetLine),
    'the wait budget must be exactly ' + budgetLine + ' (3 = WORKTREE_ADD_ATTEMPTS, 7500 = WORKTREE_ADD_BACKOFF_MS sum)');
  // (c) computed before lock acquisition, so an invalid override fails before withLock
  const budgetIndex = source.indexOf(budgetLine);
  const lockIndex = source.indexOf('await withLock(');
  assert.ok(lockIndex >= 0, 'workspace-prepare.mjs must acquire the prepare lock with await withLock(');
  assert.ok(budgetIndex < lockIndex,
    'the wait budget must be computed before the withLock call so an invalid TF_MVP_WORKTREE_TIMEOUT_MS fails before lock acquisition');
  // (d) withLock receives the budget as its waitMs option
  const optionsIndex = source.indexOf('{ waitMs: prepareWaitMs }');
  assert.ok(optionsIndex > lockIndex,
    'the withLock call must receive { waitMs: prepareWaitMs } as its third argument');
  // (e) owner decision 2026-12-15: the lock serializes acquisition only. Dependency setup,
  // tree check and metadata writes run outside it, so one slow install cannot queue every
  // other prepare (the awxt.2 lock-timeout cascade behind awxt.3's npm install).
  const lockBlock = source.slice(lockIndex, optionsIndex);
  assert.ok(!lockBlock.includes('finishWorkspace('),
    'finishWorkspace must run outside the withLock block, not inside it');
  assert.ok(source.indexOf('finishWorkspace(', optionsIndex) > 0,
    'finishWorkspace must be called after the lock is released');
});

// se8c remainder F5: the audited zero-margin cascade around the prepare-lock budget is superseded
// by two already-merged fixes; the note at the budget site must cite both so the "do not re-raise"
// decision stays traceable. The budget formula itself is unchanged (the derivation pin above owns it).
test('the prepare-lock budget site documents the 0kl5 + ljvj supersession', () => {
  const source = fs.readFileSync(workspacePrepare, 'utf8');
  assert.match(source, /0kl5/, 'the budget site cites the junction-skip fix (0kl5) as superseding evidence');
  assert.match(source, /ljvj/, 'the budget site cites the merge-lock budget raise (ljvj) as superseding evidence');
});

test('a slow dependency setup does not queue concurrent prepares behind the lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-prepare-setup-'));
  let fixture;
  let git;
  try {
    ({ fixture, git } = initFixture(dir));
    const setupDir = path.join(fixture, '.taskflow');
    fs.mkdirSync(setupDir, { recursive: true });
    const setupLog = slash(path.join(dir, 'setup.log'));
    const releaseLog = slash(path.join(dir, 'release.log'));
    // Tagged setup events: TF_MVP_TASK_ID is per-prepare and part of the required prepare env
    // contract, and setup.sh inherits the prepare process env, so each worktree's setup run is
    // attributable to its own prepare (the S/E stamps carry the tag).
    fs.writeFileSync(path.join(setupDir, 'setup.sh'), [
      '#!/usr/bin/env bash',
      `echo "S \${TF_MVP_TASK_ID} $(date +%s%3N)" >> "${setupLog}"`,
      'sleep 3',
      `echo "E \${TF_MVP_TASK_ID} $(date +%s%3N)" >> "${setupLog}"`,
      'echo "[setup] done"',
      '',
    ].join('\n'), 'utf8');
    fs.chmodSync(path.join(setupDir, 'setup.sh'), 0o755);
    assert.equal(git(['add', '.taskflow/setup.sh']).status, 0, 'the setup script must be tracked so worktrees receive it');
    assert.equal(git(['commit', '-qm', 'setup']).status, 0, 'the setup commit must land before prepare');
    // TF_PREPARE_RELEASE_LOG is the env-gated observability switch: workspace-prepare.mjs stamps
    // the lock-release boundary into it (R <taskId> <epoch ms>) and stays byte-identical when unset.
    const extraEnv = [`TF_PREPARE_RELEASE_LOG=${releaseLog}`];
    const [first, second] = await Promise.all([
      runPrepare(fixture, 'slow1', undefined, extraEnv),
      runPrepare(fixture, 'slow2', undefined, extraEnv),
    ]);
    assert.equal(first.code, 0, `prepare 1 failed: ${first.stderr}\n${first.stdout}`);
    assert.equal(second.code, 0, `prepare 2 failed: ${second.stderr}\n${second.stdout}`);
    // Causal-ordering proof, replacing the wall-clock overlap proxy (starts[1] < ends[0]): that
    // proxy only held while the second serialized worktree-add finished inside the first setup's
    // 3 s sleep, which suite load stretched past the window (gate evidence 2026-12-17: 3577 ms).
    // The lock serializes acquisition only, so each prepare's setup must start no earlier than
    // its OWN recorded lock release — same epoch-ms clock, zero margin, no timing window.
    const parseEvents = (file) => fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((line) => {
      const [kind, tag, stamp] = line.trim().split(/\s+/);
      return { kind, tag, stamp: Number(stamp) };
    });
    const setupEvents = parseEvents(setupLog);
    assert.equal(setupEvents.length, 4, 'both setups must stamp a tagged start and end');
    const releaseStamps = parseEvents(releaseLog);
    assert.equal(releaseStamps.length, 2, 'each prepare must record exactly one lock-release stamp');
    for (const stamp of releaseStamps) {
      assert.equal(stamp.kind, 'R', `the release log must hold R stamps, got kind: ${stamp.kind}`);
    }
    const groupByTag = (events) => {
      const groups = {};
      for (const event of events) (groups[event.tag] ??= []).push(event);
      return groups;
    };
    const setupByTag = groupByTag(setupEvents);
    const releaseByTag = groupByTag(releaseStamps);
    assert.deepEqual(Object.keys(setupByTag).sort(), ['slow1', 'slow2'], 'setup events must carry exactly the two prepare tags');
    assert.deepEqual(Object.keys(releaseByTag).sort(), ['slow1', 'slow2'], 'release stamps must carry exactly the two prepare tags');
    for (const tag of ['slow1', 'slow2']) {
      const events = setupByTag[tag];
      assert.equal(events.length, 2, `${tag}: setup must stamp exactly one start and one end`);
      const [start, end] = events;
      assert.equal(start.kind, 'S', `${tag}: the first setup event must be the start stamp`);
      assert.equal(end.kind, 'E', `${tag}: the second setup event must be the end stamp`);
      assert.ok(end.stamp >= start.stamp, `${tag}: setup must end after it starts`);
      const release = releaseByTag[tag][0];
      assert.ok(start.stamp >= release.stamp,
        `${tag}: setup start ${start.stamp} precedes its own lock release ${release.stamp} — dependency setup ran inside the prepare-lock hold (serialization regression)`);
    }
  } finally {
    if (fixture) cleanup(dir, fixture, git);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
});
