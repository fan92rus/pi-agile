import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preflight = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'preflight.mjs');
const { acquireWorkspace, prepareWorkspace, worktreeAddTimeoutMs, WORKTREE_ADD_TIMEOUT_DEFAULT_MS, GIT_CALL_TIMEOUT_MS } = await import(pathToFileURL(preflight));

test('matching resume checkpoint is refused for a foreign common dir', () => {
  assertResumeIdentityRefused('foreign');
});

test('matching resume checkpoint is refused for the wrong branch', () => {
  assertResumeIdentityRefused('branch');
});

test('matching checkpoint is reused for the same repository and branch', () => {
  assertResumeIdentityRefused('valid');
});

function assertResumeIdentityRefused(kind) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-resume-'));
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    const foreign = path.join(dir, 'foreign');
    fs.mkdirSync(repo);
    const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    const init = (root) => {
      fs.mkdirSync(root, { recursive: true });
      assert.equal(git(root, ['init', '-q']).status, 0);
      git(root, ['config', 'user.email', 'test@example.com']);
      git(root, ['config', 'user.name', 'Test']);
      fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
      assert.equal(git(root, ['add', '.']).status, 0);
      const tree = git(root, ['write-tree']).stdout.trim();
      const commit = git(root, ['commit-tree', tree, '-m', 'initial']);
      assert.equal(commit.status, 0, commit.stderr);
      assert.equal(git(root, ['update-ref', 'HEAD', commit.stdout.trim()]).status, 0);
    };
    init(repo);
    if (kind === 'foreign') {
      init(foreign);
      assert.equal(git(foreign, ['worktree', 'add', '-b', 'tf-campaign/test', worktree]).status, 0);
    } else {
      assert.equal(git(repo, ['worktree', 'add', '-b', kind === 'branch' ? 'other' : 'tf-campaign/test', worktree]).status, 0);
    }
    const sha = git(worktree, ['rev-parse', 'HEAD']).stdout.trim();
    const metadata = path.join(worktree, '.taskflow-mvp');
    fs.mkdirSync(metadata);
    fs.writeFileSync(path.join(metadata, 'resume-checkpoint.json'), JSON.stringify({ runId: 'resume-1', baseSha: sha, phase: 'gates' }));
    const invoke = () => acquireWorkspace({
      repo, worktree, branch: 'tf-campaign/test', head: sha, resumeRunId: 'resume-1', log() {},
      git: (cwd, args) => {
        if (kind === 'foreign' && args[0] === 'worktree' && args[1] === 'list') {
          return { status: 0, stdout: `worktree ${worktree}\nHEAD ${sha}\nbranch refs/heads/tf-campaign/test\n\n`, stderr: '' };
        }
        return spawnSync('git', args, { cwd, encoding: 'utf8' });
      },
    });
    if (kind === 'valid') assert.equal(invoke().resumedRunId, 'resume-1');
    else assert.throws(invoke, /belongs to a different repository or branch/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('preflight rebases a reused worktree onto the fresh base and preserves uncommitted work', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-worktree-'));
  try {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(repo);
    const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(git(['init', '-q']).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    const scripts = path.join(repo, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
    fs.mkdirSync(path.join(scripts, 'lib'), { recursive: true });
    for (const relative of ['gates.mjs', 'merge-lock.mjs', 'lib/change-set.mjs', 'lib/test-command.mjs', 'lib/suite-env.mjs']) {
      const source = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', relative);
      fs.copyFileSync(source, path.join(scripts, relative));
    }
    const commitTree = (message) => {
      const tree = git(['write-tree']).stdout.trim();
      const parent = git(['rev-parse', 'HEAD']);
      const args = ['commit-tree', tree, '-m', message];
      if (parent.status === 0) args.splice(2, 0, '-p', parent.stdout.trim());
      const commit = git(args);
      assert.equal(commit.status, 0, commit.stderr);
      assert.equal(git(['update-ref', 'HEAD', commit.stdout.trim()]).status, 0);
    };
    assert.equal(git(['add', '.']).status, 0);
    commitTree('initial');

    const shim = path.join(dir, 'br-shim.mjs');
    fs.writeFileSync(shim, 'console.log("{}");\n');
    const acceptance = path.join(dir, 'acceptance.md');
    const criteria = path.join(dir, 'criteria.md');
    fs.writeFileSync(acceptance, 'acceptance\n');
    fs.writeFileSync(criteria, 'criteria\n');
    const env = {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: worktree,
      TF_MVP_BRANCH: 'tf-campaign/test-leaf',
      TF_MVP_TASK_ID: 'test-1',
      TF_MVP_ACCEPTANCE_FILE: acceptance,
      TF_MVP_CRITERIA_FILE: criteria,
      TF_MVP_BR_BIN: `node ${shim}`,
    };
    const runPreflight = () => spawnSync(process.execPath, [preflight], { cwd: repo, encoding: 'utf8', env });
    assert.equal(runPreflight().status, 0);

    fs.writeFileSync(path.join(worktree, 'base.txt'), 'tracked local edit\n');
    fs.writeFileSync(path.join(worktree, 'leaf.txt'), 'uncommitted leaf work\n');
    // Stale cycle bookkeeping from the PREVIOUS run must not survive preflight: merge-gate
    // reads leftover snapshots/cycle-* as "a final cycle ran but its result is missing" and
    // fails the leaf before it starts (live: run mx7olwna died on a stale cycle-1 from 19:40).
    // The snapshots subrirectory is the regression case: it used to survive because the
    // cleanup regex expected a slash inside a bare readdirSync name.
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'diff-cycle-1.patch'), 'stale');
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'blockers-cycle-1.json'), '[]');
    fs.mkdirSync(path.join(worktree, '.taskflow-mvp', 'snapshots', 'cycle-1'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.taskflow-mvp', 'snapshots', 'cycle-1', 'snapshot-state.json'), '{}');
    fs.writeFileSync(path.join(repo, 'new-base-file.txt'), 'new base\n');
    assert.equal(git(['add', '.']).status, 0);
    commitTree('advance base');
    const result = runPreflight();
    assert.equal(result.status, 0, `preflight failed: ${result.stderr || result.stdout}`);
    const baseSha = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), baseSha);
    const gate = spawnSync(process.execPath, [path.join(worktree, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'gates.mjs'), 'quick'], {
      cwd: worktree,
      encoding: 'utf8',
      env: { ...env, TF_MVP_WORKTREE_CWD: worktree, TF_MVP_FILES_HINT: 'leaf.txt,base.txt' },
    });
    assert.equal(gate.status, 0, `leaf gate reported out-of-scope changes: ${gate.stderr || gate.stdout}`);
    assert.match(gate.stdout, /GATES OK/, 'leaf gate must complete successfully after relaunch');
    assert.equal(fs.existsSync(path.join(worktree, 'leaf.txt')), false, 'salvaged untracked edits must not remain in the relaunched worktree');
    const patchPath = path.join(dir, 'wt-salvage-test-1-unknown-run.patch');
    const patch = fs.readFileSync(patchPath, 'utf8');
    assert.match(patch, /tracked local edit/);
    assert.match(patch, /uncommitted leaf work/);
    assert.equal(fs.readFileSync(path.join(worktree, 'base.txt'), 'utf8').trim(), 'base');
    assert.match(fs.readFileSync(path.join(worktree, 'new-base-file.txt'), 'utf8'), /^new base\r?\n$/);
    assert.equal(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim(), baseSha);
    assert.equal(fs.existsSync(path.join(worktree, '.taskflow-mvp', 'diff-cycle-1.patch')), false, 'stale diff-cycle patch must be removed by preflight');
    assert.equal(fs.existsSync(path.join(worktree, '.taskflow-mvp', 'blockers-cycle-1.json')), false, 'stale blockers-cycle file must be removed by preflight');
    assert.equal(fs.existsSync(path.join(worktree, '.taskflow-mvp', 'snapshots', 'cycle-1')), false, 'stale snapshots/cycle-N dir must be removed by preflight');
    assert.equal(fs.existsSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt')), true, 'current-run files must stay');

    fs.writeFileSync(path.join(worktree, 'base.txt'), 'another local edit\n');
    env.TF_MVP_RUN_ID = 'failure-run';
    const failedPatch = path.join(dir, 'wt-salvage-test-1-failure-run.patch');
    fs.mkdirSync(failedPatch);
    const failed = runPreflight();
    assert.notEqual(failed.status, 0, 'preflight must stop when the salvage patch cannot be written');
    const failure = `${failed.stderr}\n${failed.stdout}`;
    assert.match(failure, /test-1/);
    assert.match(failure, /failure-run/);
    assert.match(failure, new RegExp(worktree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- TF_MVP_WORKTREE_TIMEOUT_MS (pi-agile-bzb.1) ---------------------------------------------
// The `git worktree add` call runs under an env-overridable timeout (default 30 s). These tests pin
// the plumbing end to end: env parsing, the third git argument, the timeout error shape, the
// explicit HEAD check on the reuse path, and the unchanged retry/backoff schedule.

function initRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  assert.equal(git(['init', '-q']).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  return { repo, git, sha: git(['rev-parse', 'HEAD']).stdout.trim() };
}

const restoreTimeoutEnv = (previous) => {
  if (previous === undefined) delete process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  else process.env.TF_MVP_WORKTREE_TIMEOUT_MS = previous;
};

test('T1 worktreeAddTimeoutMs: default 120000 ms, env override, invalid values throw naming the variable', () => {
  assert.equal(WORKTREE_ADD_TIMEOUT_DEFAULT_MS, 120000);
  assert.equal(worktreeAddTimeoutMs({}), 120000);
  assert.equal(worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: '' }), 120000, 'an empty value keeps the default');
  assert.equal(GIT_CALL_TIMEOUT_MS, 30000, 'ordinary git calls keep the 30 s deadline');
  assert.equal(worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: '180000' }), 180000);
  for (const bad of ['abc', '0', '-5', '1.5']) {
    assert.throws(() => worktreeAddTimeoutMs({ TF_MVP_WORKTREE_TIMEOUT_MS: bad }),
      (error) => error.message.includes('TF_MVP_WORKTREE_TIMEOUT_MS'),
      `invalid value "${bad}" must throw naming the variable`);
  }
});

test('T2 the worktree-add call receives the timeout as its third git argument', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-timeout-arg-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const record = (expectedTimeout) => {
      const addCalls = [];
      const gitSpy = (cwd, args, timeoutMs) => {
        if (args[0] === 'worktree' && args[1] === 'add') {
          addCalls.push(timeoutMs);
          return { status: 0, stdout: '', stderr: '' };
        }
        return git(args, cwd);
      };
      const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t2', head: sha, git: gitSpy, sleep() {}, log() {} });
      assert.equal(outcome.mode, 'created');
      assert.deepEqual(addCalls, [expectedTimeout], `the add call must carry timeout ${expectedTimeout}`);
    };
    delete process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
    record(120000);
    process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '180000';
    record(180000);
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T3 the preflight source documents TF_MVP_WORKTREE_TIMEOUT_MS and its 120 s default', () => {
  const source = fs.readFileSync(preflight, 'utf8');
  assert.match(source, /WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120_000/);
  const commentLine = source.split(/\r?\n/).find((line) => line.includes('TF_MVP_WORKTREE_TIMEOUT_MS') && line.trimStart().startsWith('//'));
  assert.ok(commentLine, 'a comment must document TF_MVP_WORKTREE_TIMEOUT_MS');
  assert.match(commentLine, /120 s/, 'the documenting comment must state the 120 s default');
});

test('T4 a healthy pre-created worktree is reused without any worktree-add call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-reuse-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/t4', worktree]).status, 0);
    const calls = [];
    const gitSpy = (cwd, args) => {
      calls.push(args);
      return git(args, cwd);
    };
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t4', head: sha, git: gitSpy, sleep() {}, log() {} });
    assert.equal(outcome.mode, 'reused');
    assert.equal(calls.filter((args) => args[0] === 'worktree' && args[1] === 'add').length, 0,
      'the reuse path must not run git worktree add');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T5 a reused worktree without a resolvable HEAD fails naming the path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-nohead-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/t5', worktree]).status, 0);
    const gitSpy = (cwd, args) => {
      if (cwd === worktree && args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { status: 128, stdout: '', stderr: 'fatal: bad revision' };
      }
      return git(args, cwd);
    };
    assert.throws(() => acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t5', head: sha, git: gitSpy, sleep() {}, log() {} }),
      (error) => {
        assert.match(error.message, /no resolvable HEAD/);
        assert.ok(error.message.includes(worktree), 'the error must name the worktree path');
        return true;
      });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T6 TF_MVP_WORKTREE_TIMEOUT_MS=120000 creates a real worktree with every file present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-slow-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git } = initRepo(dir);
    const files = new Map();
    fs.mkdirSync(path.join(repo, 'bulk'), { recursive: true });
    for (let i = 0; i < 200; i += 1) {
      const relative = `bulk/file-${String(i).padStart(3, '0')}.txt`;
      const content = `content ${i}\n`;
      fs.writeFileSync(path.join(repo, relative), content);
      files.set(relative, content);
    }
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'bulk']).status, 0);
    const head = git(['rev-parse', 'HEAD']).stdout.trim();
    const worktree = path.join(dir, 'wt');
    process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '120000';
    // No injected git: the real spawnGit must receive the env timeout as its third argument.
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t6', head, log() {} });
    assert.equal(outcome.mode, 'created');
    for (const [relative, content] of files) {
      // core.autocrlf=true on Windows rewrites LF to CRLF at checkout; compare line-ending-normalized.
      const actual = fs.readFileSync(path.join(worktree, relative), 'utf8').replaceAll('\r\n', '\n');
      assert.equal(actual, content, `worktree file missing or wrong: ${relative}`);
    }
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), head, 'the worktree HEAD must match the base');
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T7 a timing-out worktree add reports command, timeout value and stderr after all attempts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-timeout-'));
  const previous = process.env.TF_MVP_WORKTREE_TIMEOUT_MS;
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    let addAttempts = 0;
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        addAttempts += 1;
        // The measured shape on Node v22 Windows: { status: null, signal: 'SIGTERM', error: ETIMEDOUT }.
        return {
          status: null,
          signal: 'SIGTERM',
          error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
          stdout: '',
          stderr: '',
        };
      }
      return git(args, cwd);
    };
    let thrown;
    try {
      process.env.TF_MVP_WORKTREE_TIMEOUT_MS = '1';
      acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t7', head: sha, git: gitSpy, sleep() {}, log() {} });
    } catch (error) { thrown = error; }
    assert.ok(thrown, 'the acquisition must fail');
    assert.equal(addAttempts, 3, 'all three attempts must run');
    assert.match(thrown.message, /git worktree add/);
    assert.match(thrown.message, /timed out after 1 ms/);
    assert.match(thrown.message, /stderr:/);
    assert.match(thrown.message, /after 3 attempts/);
  } finally {
    restoreTimeoutEnv(previous);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T8 the retry schedule is unchanged: three attempts with 500/2000/5000 ms backoff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-backoff-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    let addAttempts = 0;
    const sleeps = [];
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        addAttempts += 1;
        return { status: 1, stdout: '', stderr: `fake add failure #${addAttempts}` };
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') return { status: 1, stdout: '', stderr: '' };
      return git(args, cwd);
    };
    let thrown;
    try {
      acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t8', head: sha, git: gitSpy, sleep: (ms) => sleeps.push(ms), log() {} });
    } catch (error) { thrown = error; }
    assert.ok(thrown, 'the acquisition must fail');
    assert.equal(addAttempts, 3);
    assert.deepEqual(sleeps, [500, 2000, 5000], 'the backoff schedule must be unchanged');
    for (const n of [1, 2, 3]) assert.match(thrown.message, new RegExp(`fake add failure #${n}`), `attempt ${n} stderr must be listed`);
    assert.match(thrown.message, /exit code: 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// parallel-10way: prepareWorkspace must stamp AND check out the RECORDED base SHA, not a re-resolved
// HEAD. A concurrent merge can move main between prepareWorkspace's `rev-parse HEAD` and the worktree
// creation; using the recorded SHA keeps base-sha.txt equal to the worktree's checkout. This test
// exercises the full prepareWorkspace path (not just acquireWorkspace) and advances main right before
// the worktree-add call, then requires both the stamp and the worktree HEAD to equal the pre-move SHA.
// Mutating either SHA handoff (prepareWorkspace not passing `head`, or addWorktreeWithRetry re-resolving
// HEAD) turns this test red.
test('parallel-10way: prepareWorkspace stamps and checks out the recorded base SHA even when main moves before the add', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-race-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt');
    const blockerDir = path.join(repo, '.pi', 'agile-focus-blockers', 'race');
    // Inject a git that advances main (a concurrent merge lands a new commit) right before the
    // worktree-add call, simulating main moving between prepareWorkspace's base-SHA read and creation.
    const gitSpy = (cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') {
        assert.equal(git(['commit', '--allow-empty', '-qm', 'concurrent merge moved main']).status, 0);
      }
      return git(args, cwd);
    };
    const prepared = prepareWorkspace({ repo, worktree, branch: 'tf-campaign/race', taskId: 'race', runId: 'run-race', blockerDir, git: gitSpy, log() {} });
    assert.equal(prepared.mode, 'created');
    // Both the stamp and the worktree checkout must equal the RECORDED base SHA (commit A), not the
    // moved HEAD (commit B).
    assert.equal(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'base-sha.txt'), 'utf8').trim(), sha,
      'base-sha.txt must equal the pre-move SHA');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha,
      'the worktree HEAD must equal the recorded base SHA even when main moved before the add');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Option A (owner decision 2026-12-13): a plain directory at the worktree path is orphan
// bookkeeping from a killed run (no registered git state points at it) — acquireWorkspace must
// remove it, prune and acquire fresh instead of failing closed with 'remove it and retry'.
test('T9: an unregistered directory at the worktree path is removed and re-acquired fresh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-t9-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'orphan-worktree');
    // A half-finished cleanup left a plain directory that git does not know about.
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, 'leftover.txt'), 'stale\n');
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t9', head: sha, log: (m) => logs.push(m) });
    assert.equal(outcome.mode, 'created');
    assert.ok(logs.some((line) => /not a registered git worktree|orphan/i.test(line)), `repair must be logged loudly: ${logs.join(' | ')}`);
    assert.equal(fs.existsSync(path.join(worktree, 'leftover.txt')), false, 'the orphan directory must be removed');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha, 'fresh acquisition checks out the recorded head');
    // A second acquire with the same arguments now finds a registered worktree and reuses it.
    const again = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/t9', head: sha, log() {} });
    assert.equal(again.mode, 'reused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Relampa mxo4zaym class: a killed `git worktree add` left the directory, its admin metadata and
// the branch behind; git no longer treats it as a working tree. The next fresh acquisition must
// self-heal (remove residual state, drop the stale branch) instead of dying on 'branch already exists'.
test('residual locked-worktree state with an existing branch self-heals into a fresh acquire', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-residual-'));
  try {
    const { repo, git, sha } = initRepo(dir);
    const worktree = path.join(dir, 'wt-residual');
    const branch = 'tf-campaign/residual';
    // Build the residual state directly: directory + admin metadata with a stale lock, plus the
    // branch — mirroring a killed `git worktree add` (relampa mxo4zaym).
    assert.equal(git(['branch', branch, sha]).status, 0);
    const adminDir = path.join(repo, '.git', 'worktrees', 'wt-residual');
    fs.mkdirSync(path.join(worktree), { recursive: true });
    fs.mkdirSync(adminDir, { recursive: true });
    fs.writeFileSync(path.join(adminDir, 'gitdir'), `${path.join(worktree, '.git')}\n`);
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${adminDir}\n`);
    fs.writeFileSync(path.join(adminDir, 'locked'), 'initializing\n');
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch, head: sha, log: (m) => logs.push(m) });
    assert.ok(['created', 'reused'].includes(outcome.mode), `must self-heal to a usable workspace, got ${outcome.mode}`);
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), sha, 'workspace lands on the recorded head');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Campaign-start gate: the repo must declare .taskflow/setup.sh; a missing file fails the campaign
// with a pointer to the skill, an existing one passes.
test('repo-setup-check: fails with a skill pointer when .taskflow/setup.sh is missing, passes when present', () => {
  const script = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'repo-setup-check.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-check-'));
  try {
    const missing = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(missing.status, 1, 'a repo without .taskflow/setup.sh must fail the campaign-start gate');
    assert.match(missing.stderr, /missing \.taskflow\/setup\.sh/);
    assert.match(missing.stderr, /skills\/agile-solve/, 'the failure must point at the skill section');

    fs.mkdirSync(path.join(dir, '.taskflow'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.taskflow', 'setup.sh'), '#!/usr/bin/env bash\ntrue\n');
    const present = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    assert.equal(present.status, 0, 'a repo declaring .taskflow/setup.sh passes the gate');
    assert.match(present.stdout, /repo-setup-check ok/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- self-healing-leaf-workspaces Fix 1 (owner decision 2026-12-14) ------------------------------
// A reused leaf worktree pinned to a stale base (zero commits beyond origin/main) reds the
// in-worktree gate: observed 2026-12-14 the worktree base sat two commits behind main and the
// leaf died on a reviewer block caused only by the outdated base. The reuse path must reset such
// a clean zero-ahead reuse onto the fresh origin/main tip; a branch carrying real work stays
// untouched. Fixtures above (salvage test, T4-T9) declare no remote, so they keep exercising the
// unchanged salvage-and-repoint path.

function initRepoWithOrigin(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  const origin = path.join(dir, 'origin.git');
  assert.equal(git(['init', '-q']).status, 0);
  assert.equal(git(['init', '-q', '--bare', origin]).status, 0);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  assert.equal(git(['add', '.']).status, 0);
  assert.equal(git(['commit', '-qm', 'base']).status, 0);
  git(['branch', '-M', 'main']);
  assert.equal(git(['remote', 'add', 'origin', origin]).status, 0);
  assert.equal(git(['push', '-q', '-u', 'origin', 'main']).status, 0);
  return { repo, git, shaA: git(['rev-parse', 'HEAD']).stdout.trim() };
}

test('self-heal: a clean reuse with zero commits ahead of origin/main resets onto the fresh main tip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-selfheal-'));
  try {
    const { repo, git, shaA } = initRepoWithOrigin(dir);
    // Main moves forward after the worktree was cut: origin/main advances to shaB while the leaf
    // branch stays at shaA with zero commits of its own — the exact stale-base incident shape.
    fs.writeFileSync(path.join(repo, 'base.txt'), 'advanced\n');
    assert.equal(git(['add', '.']).status, 0);
    assert.equal(git(['commit', '-qm', 'advance main']).status, 0);
    const shaB = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.notEqual(shaA, shaB);
    assert.equal(git(['push', '-q', 'origin', 'main']).status, 0);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/selfheal', worktree, shaA]).status, 0);
    const logs = [];
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/selfheal', head: shaA, log: (m) => logs.push(m) });
    assert.equal(outcome.mode, 'reused');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), shaB,
      'the clean zero-ahead reuse must land on the fresh origin/main tip, not the stale recorded base');
    assert.ok(logs.some((line) => /origin\/main/i.test(line)), `the reset must be logged: ${logs.join(' | ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('self-heal counterfactual: a reused branch carrying one real commit stays untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-selfheal-commit-'));
  try {
    const { repo, git } = initRepoWithOrigin(dir);
    const worktree = path.join(dir, 'wt');
    assert.equal(git(['worktree', 'add', '-b', 'tf-campaign/selfheal-work', worktree]).status, 0);
    fs.writeFileSync(path.join(worktree, 'work.txt'), 'real work\n');
    assert.equal(git(['add', '.'], worktree).status, 0);
    assert.equal(git(['commit', '-qm', 'real work'], worktree).status, 0);
    const shaC = git(['rev-parse', 'HEAD'], worktree).stdout.trim();
    const outcome = acquireWorkspace({ repo, worktree, branch: 'tf-campaign/selfheal-work', head: shaC, log() {} });
    assert.equal(outcome.mode, 'reused');
    assert.equal(git(['rev-parse', 'HEAD'], worktree).stdout.trim(), shaC,
      'a branch with real work is never reset: its prior-run commit must survive the reuse');
    assert.equal(fs.readFileSync(path.join(worktree, 'work.txt'), 'utf8').trim(), 'real work',
      'the committed work file stays in the reused worktree');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
