// pi-agile-y0x.2: one bd boundary for validation, quiescence and bd-owned commits.
//
// The three pinned behaviours are the three 2026-12-04 incidents:
//   - pi-agile-1yg: bd update --description '' printed 'Updated' and erased a description;
//   - pi-agile-2wq: bd create/update auto-staged .beads/issues.jsonl and preflight's clean check
//     killed the leaf;
//   - pi-agile-czm: the dolt-server rewrote .beads/issues.jsonl AFTER the commit, so the next
//     run died again.
// The late-rewrite cases are event-driven (a post-commit hook that appends once, gated by a
// marker file) so they are deterministic on any machine — no sleep races.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BdBoundaryError, normalizeAfterBdWrite, runBd } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/bd-boundary.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/plans/taskflow-pilot/mvp/scripts');
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const run = (script, cwd, env) => spawnSync(process.execPath, [path.join(scripts, script)], { cwd, env, encoding: 'utf8' });

/** A real git repo with base.txt and a committed .beads/issues.jsonl. */
function makeRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'initial\n');
  assert.equal(git(repo, 'init', '-q').status, 0);
  assert.equal(git(repo, 'config', 'user.email', 't@example.test').status, 0);
  assert.equal(git(repo, 'config', 'user.name', 'Test').status, 0);
  assert.equal(git(repo, 'add', '.').status, 0);
  assert.equal(git(repo, 'commit', '-qm', 'base').status, 0);
  return repo;
}

/** A bd fixture that records every invocation's argv as one JSON line per run. */
function writeBdFixture(dir, extraBody = '') {
  const bin = path.join(dir, 'bd.mjs');
  const log = path.join(dir, 'bd-args.log');
  fs.writeFileSync(bin, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n${extraBody}`);
  return { bin, log };
}

const bdEnv = (dir, bin) => ({ ...process.env, TF_MVP_BR_BIN: `"${process.execPath}" "${bin}"` });

test('empty --description and missing/empty --body-file are refused unless explicitly allowed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-validate-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const { bin, log } = writeBdFixture(dir);
    const env = bdEnv(dir, bin);
    const lines = [];
    const call = (args, options = {}) => runBd(args, { repo, env, normalize: false, log: (line) => lines.push(line), ...options });
    const refusal = (args, pattern) => {
      assert.throws(() => call(args), (error) => {
        assert.ok(error instanceof BdBoundaryError, 'refusal is a BdBoundaryError');
        assert.equal(error.code, 'REFUSED_EMPTY');
        assert.match(error.message, pattern);
        return true;
      }, `expected refusal for ${JSON.stringify(args)}`);
    };
    // The pi-agile-1yg shape: an empty --description (an upstream step produced nothing).
    refusal(['update', 'X-1', '--description', ''], /--description is empty/);
    refusal(['update', 'X-1', '--description='], /--description is empty/);
    refusal(['update', 'X-1', '--description'], /--description is empty/);
    // A --body-file whose content never materialised must not erase the description either.
    refusal(['update', 'X-1', '--body-file', path.join(dir, 'missing.md')], /--body-file .* does not exist/);
    fs.writeFileSync(path.join(dir, 'empty.md'), '');
    refusal(['update', 'X-1', '--body-file', path.join(dir, 'empty.md')], /--body-file .* is empty/);
    fs.writeFileSync(path.join(dir, 'blank.md'), '  \n');
    refusal(['update', 'X-1', '--body-file', path.join(dir, 'blank.md')], /--body-file .* is empty/);
    // Mutation proof: every refusal above must happen BEFORE bd runs — the fixture log stays
    // absent; drop the validation and bd is invoked and these assertions go green over a lie.
    assert.equal(fs.existsSync(log), false, 'a refused mutation must never reach bd');

    // The explicit opt-in gets past, and the boundary CONSUMES its own flag (bd would reject it).
    const ok = call(['update', 'X-1', '--description', '', '--allow-empty-description']);
    assert.equal(ok.status, 0);
    const invocations = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(invocations.length, 1);
    assert.deepEqual(invocations[0], ['update', 'X-1', '--description', '']);
    assert.equal(lines.at(-1), 'BD OK: update X-1', 'the success line names the action and the target');

    // The programmatic option is the same opt-in.
    call(['update', 'X-2', '--description', ''], { allowEmptyDescription: true });
    // A real body file passes through untouched; a create reports the action without a target
    // (its first positional is the title, not an issue id).
    fs.writeFileSync(path.join(dir, 'body.md'), 'real body\n');
    call(['update', 'X-3', '--body-file', path.join(dir, 'body.md')]);
    call(['create', 'Some title']);
    const all = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(all[1], ['update', 'X-2', '--description', '']);
    assert.deepEqual(all[2], ['update', 'X-3', '--body-file', path.join(dir, 'body.md')]);
    assert.deepEqual(all[3], ['create', 'Some title']);
    assert.equal(lines.at(-1), 'BD OK: create', 'an action without an issue target reports just the action');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('timed-out close verifies exported state, while open state and timed-out create fail without retry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-timeout-'));
  try {
    const repo = makeRepo(dir);
    const issues = path.join(repo, '.beads', 'issues.jsonl');
    fs.writeFileSync(issues, `${JSON.stringify({ id: 'X-0', status: 'open' })}\n`);
    const { bin, log } = writeBdFixture(dir, `
const args = process.argv.slice(2);
if (args[0] === 'close') fs.appendFileSync(${JSON.stringify(issues)}, JSON.stringify({ id: args[1], status: args[1] === 'X-1' ? 'closed' : 'open' }) + '\\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
`);
    const env = bdEnv(dir, bin);
    const lines = [];
    const closed = runBd(['close', 'X-1'], { repo, env: { ...env, CLOSE_STATUS: 'closed' }, timeoutMs: 1000, normalize: false, log: (line) => lines.push(line) });
    assert.equal(closed.timeoutVerified, true);
    assert.deepEqual(lines, ['BD OK (verified after timeout): close X-1']);
    assert.throws(() => runBd(['close', 'X-2'], { repo, env, timeoutMs: 1000, normalize: false }), (error) => {
      assert.equal(error.code, 'BD_TIMEOUT');
      assert.match(error.message, /close timed out after 1000ms/);
      assert.match(error.message, /observed state: open/);
      return true;
    });
    fs.rmSync(log, { force: true });
    assert.throws(() => runBd(['create', 'title'], { repo, env, timeoutMs: 1000, normalize: false }), (error) => {
      assert.equal(error.code, 'BD_TIMEOUT', 'timed-out create keeps its ordinary timeout failure');
      assert.match(error.message, /create timed out after 1000ms/);
      return true;
    });
    const calls = fs.readFileSync(log, 'utf8').trim().split('\\n').map((line) => JSON.parse(line));
    assert.deepEqual(calls, [['create', 'title']], 'timed-out create is invoked exactly once and never probed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('normalizeAfterBdWrite re-commits the dolt-server late rewrite of .beads/**', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-late-'));
  try {
    const repo = makeRepo(dir);
    // The dolt-server stand-in: the FIRST commit re-dirties .beads/issues.jsonl (once, gated by a
    // marker outside the repo). Deterministic: the hook fires synchronously inside git commit.
    const marker = path.join(dir, 'hook-fired');
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-commit'),
      `#!/bin/sh\nif [ ! -f "${marker.replaceAll('\\', '/')}" ]; then echo fired > "${marker.replaceAll('\\', '/')}"; printf 'late\\n' >> ".beads/issues.jsonl"; fi\n`);
    fs.chmodSync(path.join(repo, '.git', 'hooks', 'post-commit'), 0o755);
    // The bd write itself: unstaged modification of the committed file.
    fs.appendFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'written\n');

    const result = normalizeAfterBdWrite(repo, { intervalMs: 20, stableRounds: 2, maxWaitMs: 5_000, message: 'test bd commit' });
    assert.equal(result.commits.length, 2, 'the late rewrite forces exactly one more bd-owned commit');
    assert.notEqual(result.commits[0], result.commits[1]);
    const status = git(repo, 'status', '--porcelain');
    assert.equal(status.stdout.trim(), '', 'the repository ends clean');
    const head = git(repo, 'show', 'HEAD:.beads/issues.jsonl').stdout;
    assert.match(head, /written/);
    assert.match(head, /late/, 'the retry round committed the late rewrite');
    const first = git(repo, 'show', `${result.commits[0]}:.beads/issues.jsonl`).stdout;
    assert.match(first, /written/);
    assert.doesNotMatch(first, /late/, 'the first commit could not have seen the late write yet');
    const subjects = git(repo, 'log', '--format=%s').stdout.trim().split('\n');
    assert.deepEqual(subjects.slice(0, 2), ['test bd commit', 'test bd commit']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unrelated dirt fails naming those paths and commits nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-dirt-'));
  try {
    const repo = makeRepo(dir);
    const headBefore = git(repo, 'rev-parse', 'HEAD').stdout.trim();
    fs.appendFileSync(path.join(repo, 'base.txt'), 'unrelated\n');
    fs.appendFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'bd\n');
    assert.throws(() => normalizeAfterBdWrite(repo, { intervalMs: 20, stableRounds: 2, maxWaitMs: 5_000 }), (error) => {
      assert.ok(error instanceof BdBoundaryError);
      assert.equal(error.code, 'UNRELATED_DIRT');
      assert.match(error.message, /unrelated repository dirt around bd write: base\.txt/);
      assert.deepEqual(error.paths, ['base.txt'], 'the failure names exactly the unrelated paths');
      return true;
    });
    assert.equal(git(repo, 'rev-parse', 'HEAD').stdout.trim(), headBefore, 'nothing may be committed while unrelated dirt exists');
    assert.match(git(repo, 'status', '--porcelain').stdout, /\.beads\/issues\.jsonl/, 'the .beads change is left alone, not swept into a commit');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bd export retries the late rewrite until it settles, then reports OK', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-export-'));
  try {
    const repo = makeRepo(dir);
    const { bin } = writeBdFixture(dir, `fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'exported\\n');\n`);
    const marker = path.join(dir, 'hook-fired');
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-commit'),
      `#!/bin/sh\nif [ ! -f "${marker.replaceAll('\\', '/')}" ]; then echo fired > "${marker.replaceAll('\\', '/')}"; printf 'late\\n' >> ".beads/issues.jsonl"; fi\n`);
    fs.chmodSync(path.join(repo, '.git', 'hooks', 'post-commit'), 0o755);
    const env = { ...process.env, TF_MVP_REPO: repo, TF_MVP_BD_BIN: `"${process.execPath}" "${bin}"`, TF_MVP_TASK_ID: 'late-test', TF_MVP_RUN_ID: 'run-late' };
    const exported = run('bd-export.mjs', repo, env);
    assert.equal(exported.status, 0, exported.stderr);
    assert.match(exported.stdout, /BD EXPORT OK/);
    assert.equal(git(repo, 'rev-list', '--count', 'HEAD').stdout.trim(), '3', 'base + export commit + late-rewrite retry');
    const head = git(repo, 'show', 'HEAD:.beads/issues.jsonl').stdout;
    assert.match(head, /exported/);
    assert.match(head, /late/);
    assert.equal(git(repo, 'status', '--porcelain').stdout.trim(), '', 'the repository ends clean for the next campaign run');
    assert.equal(fs.existsSync(path.join(repo, '.pi', 'taskflows', 'tail-failures', 'late-test.run-late.json')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bd export fails once the late rewrites outlive the retry rounds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-unstable-'));
  try {
    const repo = makeRepo(dir);
    const { bin } = writeBdFixture(dir, `fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'exported\\n');\n`);
    // A dolt-server that never settles: EVERY commit re-dirties .beads/issues.jsonl.
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-commit'), '#!/bin/sh\nprintf \'late\\n\' >> ".beads/issues.jsonl"\n');
    fs.chmodSync(path.join(repo, '.git', 'hooks', 'post-commit'), 0o755);
    const env = { ...process.env, TF_MVP_REPO: repo, TF_MVP_BD_BIN: `"${process.execPath}" "${bin}"`, TF_MVP_TASK_ID: 'unstable-test', TF_MVP_RUN_ID: 'run-unstable' };
    const exported = run('bd-export.mjs', repo, env);
    assert.notEqual(exported.status, 0, 'a rewrite storm must fail the phase, not green over dirt');
    assert.match(exported.stderr, /did not settle/);
    assert.equal(git(repo, 'rev-list', '--count', 'HEAD').stdout.trim(), '4', 'exactly the base plus the three permitted retry commits');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('preflight normalizes bd-owned dirt before the full clean check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-preflight-'));
  try {
    const repo = makeRepo(dir);
    // The pi-agile-2wq shape: bd create/update left .beads/issues.jsonl STAGED.
    fs.appendFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'staged by bd\n');
    assert.equal(git(repo, 'add', '.beads/issues.jsonl').status, 0);
    const shim = path.join(dir, 'bd-shim.mjs');
    fs.writeFileSync(shim, 'console.log("{}");\n');
    const acceptance = path.join(dir, 'acceptance.md');
    const criteria = path.join(dir, 'criteria.md');
    fs.writeFileSync(acceptance, 'acceptance\n');
    fs.writeFileSync(criteria, 'criteria\n');
    const env = {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: path.join(dir, 'wt'),
      TF_MVP_BRANCH: 'tf-campaign/test-leaf',
      TF_MVP_TASK_ID: 'test-1',
      TF_MVP_ACCEPTANCE_FILE: acceptance,
      TF_MVP_CRITERIA_FILE: criteria,
      TF_MVP_BD_BIN: `node ${shim}`,
    };
    const result = run('preflight.mjs', repo, env);
    assert.equal(result.status, 0, `preflight failed: ${result.stderr || result.stdout}`);
    assert.match(result.stdout, /PREFLIGHT OK/);
    // The boundary committed the bd-owned dirt, so the FULL clean check (no pathspec exclusion)
    // passes: mutation proof — a `:(exclude).beads` allowlist or a skipped normalization leaves
    // the staged change here and this assertion goes red.
    assert.equal(git(repo, 'status', '--porcelain').stdout.trim(), '', 'the base repo must be fully clean after normalization');
    const subjects = git(repo, 'log', '--format=%s').stdout.trim().split('\n');
    assert.match(subjects[0], /^chore\(bd\)/, 'the bd-owned dirt is committed by the boundary, not excluded');
    assert.match(git(repo, 'show', '--name-only', '--format=', 'HEAD').stdout, /\.beads\/issues\.jsonl/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('preflight still fails on unrelated dirt, naming the paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-preflight-dirt-'));
  try {
    const repo = makeRepo(dir);
    fs.appendFileSync(path.join(repo, 'base.txt'), 'unrelated\n');
    const shim = path.join(dir, 'bd-shim.mjs');
    fs.writeFileSync(shim, 'console.log("{}");\n');
    const acceptance = path.join(dir, 'acceptance.md');
    const criteria = path.join(dir, 'criteria.md');
    fs.writeFileSync(acceptance, 'acceptance\n');
    fs.writeFileSync(criteria, 'criteria\n');
    const env = {
      ...process.env,
      TF_MVP_REPO: repo,
      TF_MVP_WORKTREE_CWD: path.join(dir, 'wt'),
      TF_MVP_BRANCH: 'tf-campaign/test-leaf',
      TF_MVP_TASK_ID: 'test-1',
      TF_MVP_ACCEPTANCE_FILE: acceptance,
      TF_MVP_CRITERIA_FILE: criteria,
      TF_MVP_BD_BIN: `node ${shim}`,
    };
    const result = run('preflight.mjs', repo, env);
    assert.notEqual(result.status, 0, 'unrelated dirt must still stop the campaign');
    assert.match(result.stderr, /base\.txt/, 'the failure names the unrelated paths');
    assert.equal(fs.existsSync(path.join(dir, 'wt')), false, 'no worktree is created for a repo that failed normalization');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no raw bd spawn remains in preflight, bd-export, bd-owner, plan-backlog or task-packet, and the clean check keeps full status', () => {
  for (const script of ['preflight.mjs', 'bd-export.mjs', 'bd-owner.mjs', 'plan-backlog.mjs', 'task-packet.mjs']) {
    const source = fs.readFileSync(path.join(scripts, script), 'utf8');
    assert.doesNotMatch(source, /spawnSync\(\s*bdCmd/, `${script} must not spawn bd directly`);
    assert.doesNotMatch(source, /TF_MVP_BD_BIN/, `${script} must leave the bd binary to the boundary`);
    assert.match(source, /lib\/bd-boundary\.mjs/, `${script} goes through the boundary`);
  }
  const preflight = fs.readFileSync(path.join(scripts, 'preflight.mjs'), 'utf8');
  // Acceptance (3): the clean check stays a full `git status --porcelain` — no pathspec allowlist.
  assert.match(preflight, /\['status', '--porcelain'\]/);
  assert.doesNotMatch(preflight, /:\(exclude/, 'a blanket .beads exclusion would hide real changes');
});

/** A bd-owner close fixture (pi-agile-y0x.4): a real repo with a committed .beads/issues.jsonl,
 * a valid no-ff merge commit, and a bd shim that appends to the issues file -- the write the
 * boundary must normalize after the close. */
function bdOwnerFixture(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), 'initial\n');
  assert.equal(git(repo, 'init', '-q').status, 0);
  assert.equal(git(repo, 'config', 'user.email', 't@example.test').status, 0);
  assert.equal(git(repo, 'config', 'user.name', 'Test').status, 0);
  assert.equal(git(repo, 'add', '.').status, 0);
  assert.equal(git(repo, 'commit', '-qm', 'base').status, 0);
  assert.equal(git(repo, 'checkout', '-q', '-b', 'leaf').status, 0);
  fs.writeFileSync(path.join(repo, 'leaf.txt'), 'leaf\n');
  assert.equal(git(repo, 'add', '.').status, 0);
  assert.equal(git(repo, 'commit', '-qm', 'leaf').status, 0);
  assert.equal(git(repo, 'checkout', '-q', '-').status, 0);
  assert.equal(git(repo, 'merge', '--no-ff', '-q', '-m', 'merge leaf', 'leaf').status, 0);
  const commit = git(repo, 'rev-parse', 'HEAD').stdout.trim();
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(worktree, { recursive: true });
  const shim = path.join(dir, 'bd-shim.mjs');
  fs.writeFileSync(shim, [
    'import fs from "node:fs";',
    `fs.appendFileSync(${JSON.stringify(path.join(repo, '.beads', 'issues.jsonl'))}, 'closed\\n');`,
    'process.exit(0);',
  ].join('\n'));
  const env = {
    ...process.env,
    TF_MVP_REPO: repo,
    TF_MVP_WORKTREE_CWD: worktree,
    TF_MVP_TASK_ID: 'leaf-close',
    TF_MVP_COMMIT: commit,
    TF_MVP_BD_BIN: `"${process.execPath}" "${shim}"`,
  };
  return {
    repo, worktree, commit, env,
    run: (extraEnv = {}) => spawnSync(process.execPath, [path.join(scripts, 'bd-owner.mjs')], { cwd: repo, env: { ...env, ...extraEnv }, encoding: 'utf8' }),
  };
}

test('bd-owner close normalizes .beads dirt and recovers the dolt-server late rewrite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-owner-late-'));
  try {
    const f = bdOwnerFixture(dir);
    // The dolt-server stand-in: the FIRST bd-owned commit re-dirties .beads/issues.jsonl once
    // (gated by a marker outside the repo), so the boundary must recover it with a retry commit.
    const marker = path.join(dir, 'hook-fired');
    fs.writeFileSync(path.join(f.repo, '.git', 'hooks', 'post-commit'),
      `#!/bin/sh\nif [ ! -f "${marker.replaceAll('\\', '/')}" ]; then echo fired > "${marker.replaceAll('\\', '/')}"; printf 'late\\n' >> ".beads/issues.jsonl"; fi\n`);
    fs.chmodSync(path.join(f.repo, '.git', 'hooks', 'post-commit'), 0o755);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /BD OK: close leaf-close/, 'the boundary success line names action and target');
    assert.match(result.stdout, /BD CLOSE OK/);
    const owner = JSON.parse(fs.readFileSync(path.join(f.worktree, '.taskflow-mvp', 'bd-owner.json'), 'utf8'));
    assert.deepEqual(owner, { closed: true, id: 'leaf-close', commit: f.commit });
    assert.equal(git(f.repo, 'status', '--porcelain').stdout.trim(), '', 'the repository ends clean for the next run');
    const head = git(f.repo, 'show', 'HEAD:.beads/issues.jsonl').stdout;
    assert.match(head, /closed/, 'the bd write is committed');
    assert.match(head, /late/, 'the late rewrite is recovered by a retry commit');
    const subjects = git(f.repo, 'log', '--format=%s').stdout.trim().split('\n');
    assert.deepEqual(subjects.slice(0, 2), ['chore(bd): commit bd state', 'chore(bd): commit bd state'], 'both bd-owned commits carry the boundary message');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bd-owner close fails naming unrelated dirt and commits nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-owner-dirt-'));
  try {
    const f = bdOwnerFixture(dir);
    const headBefore = git(f.repo, 'rev-parse', 'HEAD').stdout.trim();
    fs.appendFileSync(path.join(f.repo, 'base.txt'), 'unrelated\n');
    const result = f.run();
    assert.notEqual(result.status, 0, 'unrelated dirt around the close must fail the phase');
    assert.match(result.stderr, /unrelated repository dirt around bd write: base\.txt/);
    assert.equal(git(f.repo, 'rev-parse', 'HEAD').stdout.trim(), headBefore, 'nothing is committed while unrelated dirt exists');
    assert.match(git(f.repo, 'status', '--porcelain').stdout, /\.beads\/issues\.jsonl/, 'the .beads write is left alone, not swept into a commit');
    assert.equal(fs.existsSync(path.join(f.worktree, '.taskflow-mvp', 'bd-owner.json')), false, 'no success artifact on failure');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('task-packet routes its read through the boundary and keeps its stdout contract', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-boundary-packet-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const worktree = path.join(dir, 'wt');
    fs.mkdirSync(worktree);
    const callsFile = path.join(dir, 'calls.log');
    const shim = path.join(dir, 'bd-shim.mjs');
    const task = { id: 'packet-1', title: 'Packet leaf', description: 'Files: a.mjs\nAcceptance: ok' };
    fs.writeFileSync(shim, [
      'import fs from "node:fs";',
      `fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
      `process.stdout.write(${JSON.stringify(JSON.stringify(task))});`,
    ].join('\n'));
    const acceptance = path.join(dir, 'acceptance.md');
    fs.writeFileSync(acceptance, 'acceptance text\n');
    const result = spawnSync(process.execPath, [path.join(scripts, 'task-packet.mjs')], {
      cwd: repo, encoding: 'utf8',
      env: {
        ...process.env,
        TF_MVP_REPO: repo,
        TF_MVP_WORKTREE_CWD: worktree,
        TF_MVP_TASK_ID: 'packet-1',
        TF_MVP_ACCEPTANCE_FILE: acceptance,
        TF_MVP_BD_BIN: `"${process.execPath}" "${shim}"`,
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout, 'TASK PACKET OK\n', 'the healthy-run stdout contract is exactly one line');
    assert.match(result.stderr, /BD OK: show packet-1/, 'the boundary success line goes to stderr, not stdout');
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(calls, [['show', 'packet-1', '--json']], 'the read arguments are preserved');
    const written = JSON.parse(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'task.json'), 'utf8'));
    assert.deepEqual(written, task);
    assert.equal(fs.readFileSync(path.join(worktree, '.taskflow-mvp', 'acceptance.txt'), 'utf8'), 'acceptance text\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});