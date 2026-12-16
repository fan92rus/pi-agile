// r10-C4 split of tests/preflight-worktree.test.mjs (the file exceeded the 30 s standalone
// budget): the resume-identity checks and the reuse-worktree salvage/rebase path — the two
// heavyweight fixture shapes of the original, kept together.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initRepo, initRepoWithOrigin, restoreTimeoutEnv } from './fixtures/preflight-worktree-helpers.mjs';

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