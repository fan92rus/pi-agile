// pi-agile-y0x.1 — one workspace boundary for worktree acquisition, retry and cleanup.
// Pins the five acceptance clauses with real git fixtures:
//   (1) `git worktree add` retries transient failures (fake git fails twice, succeeds third) and
//       every failure carries full git stderr + exit code, not just a progress line;
//   (2) acquisition is idempotent: a stale locked worktree is unlocked and removed, an existing
//       branch checked out nowhere is deleted, a branch checked out elsewhere is refused with the
//       owning path;
//   (3) release runs on fatal paths, unlinks the node_modules junction before removal, deletes
//       the branch and tolerates already-absent state;
//   (4/5) the campaign wires the fatal leaf path to the same cleanup entry (onFail hook), and a
//       fatal preflight leaves no worktree/branch behind.
// Restoring the old single-shot `git worktree add` / success-path-only cleanup reddens these.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  acquireWorkspace,
  releaseWorkspace,
  WORKTREE_ADD_ATTEMPTS,
  WORKTREE_ADD_BACKOFF_MS,
} from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';
import { buildCampaignDef, sharedStateScope } from '../extensions/pi-agile/campaign.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const preflightScript = path.join(scriptsDir, 'preflight.mjs');
const runnerScript = path.join(scriptsDir, 'phase-runner.mjs');

const realGit = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
const norm = (value) => String(value).replaceAll('\\', '/').toLowerCase();

function makeRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => realGit(cwd, args);
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  return { repo, git };
}

function advanceBase(git, repo, name) {
  fs.writeFileSync(path.join(repo, name), `${name} v2\n`);
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', `advance ${name}`]).status, 0);
}

function runPreflight(dir, repo, env) {
  const shim = path.join(dir, 'br-shim.mjs');
  if (!fs.existsSync(shim)) fs.writeFileSync(shim, 'console.log("{}");\n');
  const acceptance = path.join(dir, 'acceptance.md');
  const criteria = path.join(dir, 'criteria.md');
  fs.writeFileSync(acceptance, 'acceptance\n');
  fs.writeFileSync(criteria, 'criteria\n');
  return spawnSync(process.execPath, [preflightScript], {
    cwd: repo, encoding: 'utf8',
    env: {
      ...process.env,
      TF_MVP_ACCEPTANCE_FILE: acceptance, TF_MVP_CRITERIA_FILE: criteria,
      TF_MVP_BR_BIN: `node ${shim}`,
      ...env,
    },
  });
}

test('worktree acquisition retries a transient failure and re-acquires on the third attempt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-retry-'));
  try {
    const { repo, git } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    let attempts = 0;
    const sleeps = [];
    const fakeGit = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        attempts += 1;
        if (attempts <= WORKTREE_ADD_ATTEMPTS - 1) {
          // The pi-agile-vae shape: a progress line plus a fatal whose reason used to be dropped.
          return {
            status: 128,
            stdout: `Updating files: ${attempts * 10}% (${attempts * 133}/1334)\r\n`,
            stderr: `Updating files: ${attempts * 10}% (${attempts * 133}/1334)\nfatal: unable to create file base.txt: Permission denied (simulated Windows lock #${attempts})\n`,
          };
        }
      }
      return realGit(cwd, args);
    };
    const outcome = acquireWorkspace({
      repo, worktree, branch: 'tf-campaign/retry', git: fakeGit,
      sleep: (ms) => sleeps.push(ms), log: () => {},
    });
    assert.equal(outcome.mode, 'created');
    assert.equal(attempts, WORKTREE_ADD_ATTEMPTS, 'the fake git fails twice; the real add must be the last attempt');
    assert.deepEqual(sleeps, WORKTREE_ADD_BACKOFF_MS.slice(0, 2), 'backoff 0.5 s then 2 s between the three attempts');
    assert.equal(fs.existsSync(path.join(worktree, '.git')), true);
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/retry']).status, 0);
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), git(['rev-parse', 'HEAD']).stdout.trim());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a worktree add that never succeeds fails with every attempt stderr and exit code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-dead-'));
  try {
    const { repo } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    let attempts = 0;
    const sleeps = [];
    const failingGit = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        attempts += 1;
        return {
          status: 128,
          stdout: '',
          stderr: `Updating files: ${attempts * 30}% (${attempts * 400}/1334)\nfatal: Could not create worktree (simulated lock #${attempts})\n`,
        };
      }
      return realGit(cwd, args);
    };
    assert.throws(() => acquireWorkspace({
      repo, worktree, branch: 'tf-campaign/dead', git: failingGit,
      sleep: (ms) => sleeps.push(ms), log: () => {},
    }), (error) => {
      assert.equal(attempts, WORKTREE_ADD_ATTEMPTS, 'the boundary must not give up after one attempt');
      assert.deepEqual(sleeps, WORKTREE_ADD_BACKOFF_MS, 'every failure waits one backoff step, including the last');
      for (const pattern of [
        new RegExp(`Could not create worktree after ${WORKTREE_ADD_ATTEMPTS} attempts`),
        /exit code: 128/,
        /simulated lock #1/, /simulated lock #2/, /simulated lock #3/,
        /Updating files: 30% \(400\/1334\)/,
      ]) assert.match(error.message, pattern, `the fatal error must carry ${pattern}`);
      return true;
    });
    assert.equal(fs.existsSync(worktree), false, 'a failed acquisition leaves no worktree directory');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preflight re-acquires over a stale locked worktree instead of salvaging it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-stale-'));
  try {
    const { repo, git } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/stale', worktree, 'HEAD']).status, 0);
    // A killed run leaves exactly this: partial checkout + lock reason 'initializing' (pi-agile-9mm).
    fs.writeFileSync(path.join(worktree, 'partial.txt'), 'half-checked-out\n');
    assert.equal(git(['worktree', 'lock', worktree]).status, 0);

    const result = runPreflight(dir, repo, {
      TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: 'tf-campaign/stale',
      TF_MVP_TASK_ID: 'test-stale',
    });
    assert.equal(result.status, 0, `preflight must self-heal a stale locked worktree: ${result.stderr || result.stdout}`);
    // The old code salvaged the locked tree (writing a *-salvage-*.patch and keeping the lock);
    // the boundary must unlock + remove + re-add instead.
    assert.equal(fs.existsSync(path.join(dir, 'wt-salvage-test-stale-unknown-run.patch')), false,
      'a locked worktree is removed, never salvaged into a patch');
    assert.equal(fs.existsSync(path.join(worktree, 'partial.txt')), false, 'the partial checkout must not survive');
    const list = git(['worktree', 'list', '--porcelain']);
    assert.doesNotMatch(list.stdout, /^locked/m, 'the worktree must not stay locked');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), git(['rev-parse', 'HEAD']).stdout.trim());
    assert.equal(fs.existsSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch checked out in another worktree is refused with the owning path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-owner-'));
  try {
    const { repo, git } = makeRepo(dir);
    const other = path.join(dir, 'other');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/live', other, 'HEAD']).status, 0);
    // The target path is free; the branch is not.
    assert.throws(() => acquireWorkspace({
      repo, worktree: path.join(dir, 'free'), branch: 'tf-campaign/live', log: () => {},
    }), (error) => {
      assert.match(error.message, /checked out in another worktree/);
      assert.ok(norm(error.message).includes(norm(other)), 'the refusal must name the owning worktree path');
      return true;
    });
    assert.equal(fs.existsSync(path.join(dir, 'free')), false, 'a refused acquisition must not create anything');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing branch checked out nowhere is deleted and re-acquired at the fresh base', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-orphan-'));
  try {
    const { repo, git } = makeRepo(dir);
    // A killed run left the branch behind, checked out nowhere (pi-agile-9mm's second half).
    assert.equal(git(['branch', 'tf-campaign/orphan']).status, 0);
    advanceBase(git, repo, 'next.txt'); // the branch still points at the OLD base
    const worktree = path.join(dir, 'wt');
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/orphan', log: () => {} });
    assert.equal(outcome.mode, 'created');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), git(['rev-parse', 'HEAD']).stdout.trim(),
      'the branch must be re-created at the current base, not the stale one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preflight releases the workspace when a step after acquisition dies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-preflight-fatal-'));
  try {
    const { repo, git } = makeRepo(dir);
    // `.taskflow-mvp` as a committed FILE makes preflight's metadata mkdir throw AFTER the
    // worktree exists: the fatal path must release the workspace this run created.
    fs.writeFileSync(path.join(repo, '.taskflow-mvp'), 'not a directory\n');
    assert.equal(git(['add', '-f', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'poison']).status, 0);
    const worktree = path.join(dir, 'wt');
    const result = runPreflight(dir, repo, {
      TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_BRANCH: 'tf-campaign/poison',
      TF_MVP_TASK_ID: 'test-poison',
    });
    assert.notEqual(result.status, 0, 'the poisoned metadata step must fail preflight');
    assert.match(result.stderr, /taskflow-mvp/, 'the fatal error must name the failing path');
    assert.equal(fs.existsSync(worktree), false, 'the worktree must not survive a fatal preflight');
    assert.notEqual(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/poison']).status, 0,
      'the branch must not survive a fatal preflight');
    assert.equal(norm(git(['worktree', 'list', '--porcelain']).stdout).includes(norm(worktree)), false,
      'the worktree registration must be gone');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fatal step spares a reused worktree and its unsaved work', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-reuse-fatal-'));
  try {
    const { repo, git } = makeRepo(dir);
    const reused = path.join(dir, 'wt-reused');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/reused', reused, 'HEAD']).status, 0);
    fs.writeFileSync(path.join(reused, 'work.txt'), 'unsaved work\n');
    // Force the salvage-patch write to fail (the patch path is a directory): the reuse path dies
    // AFTER the worktree was only REUSED, so the finally must not release it.
    fs.mkdirSync(path.join(dir, 'wt-reused-salvage-test-reuse-unknown-run.patch'));
    const result = runPreflight(dir, repo, {
      TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: reused, TF_MVP_BRANCH: 'tf-campaign/reused',
      TF_MVP_TASK_ID: 'test-reuse',
    });
    assert.notEqual(result.status, 0, 'the unwritable salvage patch must fail preflight');
    assert.match(result.stderr, /test-reuse/);
    assert.equal(fs.existsSync(path.join(reused, 'work.txt')), true,
      'a reused worktree keeps its unsaved work when a later step dies');
    assert.equal(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/reused']).status, 0,
      'a reused branch survives a fatal preflight');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the cleanup entry releases worktree and branch and tolerates a second run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-cleanup-'));
  try {
    const { repo, git } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/leaf', worktree, 'HEAD']).status, 0);
    fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(worktree, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir');
    // Exactly what the campaign's fatal-path onFail hook runs: phase-runner -> cleanup.mjs.
    const runCleanup = () => spawnSync(process.execPath, [runnerScript, 'cleanup',
      `TF_MVP_REPO=${repo}`, `TF_MVP_WORKTREE_CWD=${worktree}`, 'TF_MVP_BRANCH=tf-campaign/leaf',
      'TF_MVP_TASK_ID=leaf-1', 'TF_MVP_RUN_ID=run-1'], { cwd: repo, encoding: 'utf8' });
    const first = runCleanup();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(fs.existsSync(worktree), false, 'the worktree must be gone');
    assert.notEqual(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/leaf']).status, 0,
      'the branch must be deleted');
    assert.equal(fs.existsSync(path.join(repo, 'node_modules', 'dep')), true,
      'the base repo keeps its dependencies through the release');
    const second = runCleanup();
    assert.equal(second.status, 0, `release must tolerate already-absent state: ${second.stderr || second.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Windows long-path failures make `git worktree remove --force` fail on real campaigns;
// releaseWorkspace must fall back to directory removal + prune instead of stranding the leaf.
test('releaseWorkspace falls back to directory removal when git worktree remove fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-release-fallback-'));
  try {
    const { repo, git } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/fallback', worktree, 'HEAD']).status, 0);
    let sawFallbackLog = false;
    const spy = (cwd, args) => {
      if (Array.isArray(args) && args[0] === 'worktree' && args[1] === 'remove') return { status: 1, stdout: '', stderr: 'error: Filename too long' };
      return git(args, cwd);
    };
    releaseWorkspace({ repo, worktree, branch: 'tf-campaign/fallback', git: spy, log: (m) => { if (/falling back/.test(m)) sawFallbackLog = true; } });
    assert.ok(sawFallbackLog, 'the fallback path logs its reason');
    assert.equal(fs.existsSync(worktree), false, 'directory removal clears the worktree dir');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('releaseWorkspace removes a locked worktree and deletes the branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-release-locked-'));
  try {
    const { repo, git } = makeRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-q', '-b', 'tf-campaign/locked', worktree, 'HEAD']).status, 0);
    assert.equal(git(['worktree', 'lock', worktree]).status, 0);
    releaseWorkspace({ repo, worktree, branch: 'tf-campaign/locked', log: () => {} });
    assert.equal(fs.existsSync(worktree), false, 'a locked worktree is unlocked and removed');
    assert.notEqual(git(['rev-parse', '--verify', 'refs/heads/tf-campaign/locked']).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shared-state scope detection names fork vendor lock paths and leaves ordinary scopes alone', () => {
  const repo = path.resolve(os.tmpdir(), 'xa06-scope-repo');
  const fork = path.resolve(path.dirname(repo), 'taskflow', 'packages', 'taskflow-core', 'src', 'hooks.ts');
  assert.equal(sharedStateScope({ filesHint: 'docs/plans/taskflow-pilot/mvp/flow.json,tests/' }, repo), null);
  assert.equal(sharedStateScope({ filesHint: 'scripts/vendor-taskflow.mjs' }, repo), null,
    'a script whose name mentions vendor is not the vendor tree');
  assert.equal(sharedStateScope({ filesHint: 'tests/fixtures/vendor/input.txt,tests/fixtures/package-lock.json' }, repo), null,
    'worktree-local fixtures are ordinary scopes, not root assets');
  assert.equal(sharedStateScope({ filesHint: './tests/fixtures/vendor/input.txt,./scripts/vendor-taskflow.mjs' }, repo), null,
    'a ./ alias on an ordinary scope stays ordinary');
  assert.equal(sharedStateScope({ filesHint: './vendor/taskflow-core-1.0.0.tgz' }, repo), './vendor/taskflow-core-1.0.0.tgz');
  assert.equal(sharedStateScope({ filesHint: './package-lock.json' }, repo), './package-lock.json');
  assert.equal(sharedStateScope({ filesHint: 'tests/../vendor/leaf.tgz' }, repo), 'tests/../vendor/leaf.tgz');
  assert.equal(sharedStateScope({ filesHint: 'vendor/../tests/fixtures/vendor/input.txt' }, repo), null,
    'normalisation must not turn a local fixture into a root vendor asset');
  assert.equal(sharedStateScope({ filesHint: 'package-lock.json..' }, repo), 'package-lock.json..',
    'Windows trailing-dot aliases name the same shared lock file');
  assert.equal(sharedStateScope({ filesHint: 'node_modules/../only-base.txt' }, repo), 'node_modules/../only-base.txt',
    'a junction traversal is shared even though path.resolve collapses it');
  assert.equal(sharedStateScope({ filesHint: '..' }, repo), '..');
  assert.equal(sharedStateScope({ filesHint: 'tests/../..' }, repo), 'tests/../..');
  assert.equal(sharedStateScope({ filesHint: 'vendor/taskflow-core-1.0.0.tgz' }, repo), 'vendor/taskflow-core-1.0.0.tgz');
  assert.equal(sharedStateScope({ filesHint: 'node_modules/pi-taskflow/dist/detached-view.js' }, repo),
    'node_modules/pi-taskflow/dist/detached-view.js');
  assert.equal(sharedStateScope({ filesHint: 'package-lock.json' }, repo), 'package-lock.json');
  assert.equal(sharedStateScope({ filesHint: fork }, repo), fork);
  assert.equal(sharedStateScope({ filesHint: path.resolve(repo, 'tests/campaign-builder.test.mjs') }, repo),
    path.resolve(repo, 'tests/campaign-builder.test.mjs'), 'a rooted base-checkout path is shared too');
});

test('a reused worktree junction alias into the base tree is shared state', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xa06-junction-'));
  const base = path.join(dir, 'base');
  const worktree = path.join(dir, 'worktree');
  const alias = path.join(worktree, 'deps-alias');
  try {
    fs.mkdirSync(path.join(base, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(base, 'node_modules', 'shared.txt'), 'base only');
    fs.mkdirSync(worktree, { recursive: true });
    fs.symlinkSync(path.join(base, 'node_modules'), alias, 'junction');
    assert.equal(sharedStateScope({ filesHint: 'deps-alias/shared.txt' }, base, worktree), 'deps-alias/shared.txt');
    assert.equal(sharedStateScope({ filesHint: 'deps-alias/new.txt' }, base, worktree), 'deps-alias/new.txt',
      'the nearest existing ancestor still resolves through the junction');
  } finally {
    if (fs.existsSync(alias)) fs.unlinkSync(alias);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the campaign wires the fatal leaf path to the same cleanup entry as the success path', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-hook-'));
  try {
    const rows = [{ id: 'T-hook', title: 'T-hook', status: 'open', description: 'Files: a.ts\nAcceptance: wire the hook' }];
    const run = async (args) => {
      if (args[0] === 'show') return JSON.stringify(rows.filter((row) => args.slice(1, -1).includes(row.id)));
      assert.deepEqual(args, ['list', '--all', '--json']);
      return JSON.stringify([]);
    };
    const { def } = await buildCampaignDef({
      repo, testCommand: 'npm test', tasks: ['T-hook'],
      worktreeRoot: path.join(repo, 'wts'), mergeLock: path.join(repo, 'lock'),
    }, { run });
    const leaf = def.phases.find((phase) => phase.type === 'flow');
    const hooks = leaf.def.hooks;
    assert.ok(Array.isArray(hooks?.onFail) && hooks.onFail.length === 1,
      'the leaf def must carry exactly one terminal onFail hook');
    const hook = hooks.onFail[0];
    assert.equal(hook.type, 'command');
    assert.equal(hook.run[0], 'node');
    const cleanupPhase = leaf.def.phases.find((phase) => phase.id === 'cleanup');
    // The fatal path reuses the SAME phase-runner cleanup entry as the success-path cleanup phase.
    assert.equal(path.normalize(hook.run[1]), path.normalize(cleanupPhase.run[1]),
      'the hook must run the same phase-runner entry as the success path');
    assert.equal(hook.run[2], 'cleanup', 'the fatal path must reuse the cleanup phase script');
    assert.equal(hook.run[2], cleanupPhase.run[2]);
    const env = Object.fromEntries(hook.run.slice(3).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
    // The worktree def interpolates repo/worktree/task from its args at runtime; the campaign binds
    // the run id explicitly so tail artifacts stay run-scoped, and keeps the worktree on failure.
    assert.equal(env.TF_MVP_REPO, '{args.repoCwd}');
    assert.equal(env.TF_MVP_WORKTREE_CWD, '{args.worktreeCwd}');
    assert.equal(env.TF_MVP_TASK_ID, '{args.issue}');
    assert.equal(env.TF_MVP_BRANCH, 'tf-focus/{args.issue}');
    assert.match(env.TF_MVP_RUN_ID, /^[a-f0-9]{32}$/, 'the hook carries this campaign run id');
    assert.equal(env.TF_MVP_KEEP_WORKTREE, '1', 'a failed leaf keeps its worktree and blocker artifacts');
    // pi-agile-y0x.5: the fork kills a command hook at its 30 s default (DEFAULT_COMMAND_TIMEOUT_MS)
    // unless the action carries timeoutMs. A Windows AV/file-lock stall can keep releaseWorkspace
    // past 30 s - the exact pi-agile-9mm scenario - so the cleanup hook gets the 60 s validated cap.
    assert.equal(hook.timeoutMs, 60000, 'the cleanup hook must raise the fork 30 s command-hook default to 60 s');
    assert.ok(hook.timeoutMs <= 60000, 'no hook value may exceed the fork validated cap (100-60000 ms)');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
