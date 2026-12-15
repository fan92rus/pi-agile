import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const campaignDir = path.resolve('docs/plans/taskflow-pilot/campaign');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const cleanQueue = () => ({ version: 2, pending: [], active: [], completed: [], skipped: [] });

function temp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t, epicId = 'E-EMPTY') {
  const dir = temp(t, 'epic-planning-');
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  const calls = path.join(dir, 'calls.log');
  const shimDir = path.join(dir, 'shim dir');
  fs.mkdirSync(shimDir);
  const shim = path.join(shimDir, 'br.mjs');
  const issue = (id, description, parent, status = 'open') => ({
    id, title: id, description, status, dependencies: parent ? [{ id: parent, type: 'parent-child' }] : [],
  });
  const eligible = 'Files: a.mjs Acceptance: works';
  const rows = [
    issue('E-EMPTY', 'goal'), issue('E-BLANK', 'goal'), issue('E-PLAN', 'goal with details'),
    issue('C-1', eligible, 'E-PLAN'), issue('C-2', eligible, 'E-PLAN', 'closed'),
    issue('NEW-1', eligible, 'E-EMPTY'), issue('NEW-2', eligible, 'E-EMPTY'),
    issue('NOFILES-1', 'Acceptance: works', 'E-EMPTY'),
    issue('BAD-1', 'no markers', 'E-EMPTY'), issue('ORPHAN-1', eligible, 'OTHER'),
  ];
  fs.writeFileSync(shim, `
    import fs from 'node:fs';
    const rows = ${JSON.stringify(rows)};
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
    const [cmd, id, labelId] = args;
    const write = (value) => process.stdout.write(JSON.stringify(value));
    if (cmd === 'show') {
      const ids = args.slice(1).filter((value) => value !== '--json');
      const found = rows.filter((row) => ids.includes(row.id));
      if (found.length !== ids.length) process.exit(1);
      write(ids.length === 1 ? found[0] : found);
    } else if (cmd === 'dep') { const parent = args[2]; write(rows.filter((row) => (row.dependencies || []).some((dep) => dep.id === parent && dep.type === 'parent-child')).map((row) => ({ issue_id: row.id, depends_on_id: parent, type: 'parent-child' }))); }
    else if (cmd === 'ready') write(rows.filter((row) => row.status === 'open'));
    else if (cmd === 'label' && labelId !== process.env.FAIL_LABEL) write({ id: labelId });
    else process.exit(1);
  `);
  const slotArtifactDir = path.join(dir, 'slots');
  fs.mkdirSync(slotArtifactDir);
  const configPath = path.join(dir, 'config.json');
  const config = {
    name: 'epic-planning-test', epicId, repo: dir, brBin: `node "${shim.replaceAll('\\', '/')}"`,
    queuePath: path.join(dir, 'queue.json'), queueParent: epicId, slotArtifactDir, slots: ['slot-0', 'slot-1'],
    epicContextPath: path.join(dir, 'epic-context.json'), epicPlanApplyPath: path.join(dir, 'epic-plan-apply.json'),
    worktreeRoot: path.join(dir, 'worktrees'), branchPrefix: 'tf-test', testCommand: 'npm test',
  };
  writeJson(configPath, config);
  writeJson(config.queuePath, cleanQueue());
  const options = { cwd: dir, encoding: 'utf8', windowsHide: true };
  const cmd = (script, args) => [path.join(campaignDir, script), configPath, ...args];
  return {
    config, configPath,
    run: (script, args = [], overrides = {}) => spawnSync(process.execPath, cmd(script, args), { ...options, ...overrides }),
    concurrent: (script, ...args) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, cmd(script, args), options);
      let stderr = '';
      child.stdout.resume();
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stderr }));
    }),
    calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
  };
}

test('queue lock acquires exclusively, releases only its own token, and fails closed on stale owners', async (t) => {
  const { acquireQueueLock } = await import(pathToFileURL(path.join(campaignDir, 'queue-lock.mjs')));
  const queuePath = path.join(temp(t, 'queue-lock-'), 'queue.json');
  const lockDir = `${queuePath}.lock`;
  const release = acquireQueueLock(queuePath, { timeoutMs: 20 });
  assert.throws(() => acquireQueueLock(queuePath, { timeoutMs: 20 }), /Timed out acquiring queue lock/);
  release();
  release();
  assert.equal(fs.existsSync(lockDir), false);
  fs.mkdirSync(lockDir);
  const stale = path.join(lockDir, 'stale.json');
  writeJson(stale, { pid: 99999999, token: 'stale-token' });
  const reclaimed = acquireQueueLock(queuePath, { timeoutMs: 100 });
  assert.equal(fs.existsSync(stale), false);
  reclaimed();
});

test('epic-context can snapshot an empty epic for standalone planning', (t) => {
  const fx = fixture(t, 'E-BLANK');
  const run = fx.run('epic-context.mjs');
  assert.equal(run.status, 0, run.stderr);
  const context = readJson(fx.config.epicContextPath);
  assert.equal(context.epic.id, 'E-BLANK');
  assert.deepEqual(context.openChildren, []);
  assert.deepEqual(context.eligibleIds, []);
});

test('epic-context writes a read-only planning artifact', (t) => {
  const fx = fixture(t, 'E-PLAN');
  const run = fx.run('epic-context.mjs');
  assert.equal(run.status, 0, run.stderr);
  const context = readJson(fx.config.epicContextPath);
  assert.equal(context.epic.id, 'E-PLAN');
  assert.deepEqual(context.openChildren.map((row) => row.id), ['C-1']);
  assert.deepEqual(context.closedChildren.map((row) => row.id), ['C-2']);
  assert.deepEqual(context.eligibleIds, ['C-1']);
  assert.ok(Array.isArray(context.repoFiles));
  assert.deepEqual(fx.calls().map((args) => args[0]), ['show', 'dep', 'show', 'ready']);
});

test('epic-context accepts an open child with Acceptance but no Files', (t) => {
  const dir = temp(t, 'epic-context-nofiles-');
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  const shim = path.join(dir, 'br.mjs');
  const rows = [
    { id: 'E-NOFILES', title: 'E-NOFILES', description: 'goal', status: 'open', dependencies: [] },
    { id: 'C-NOFILES', title: 'C-NOFILES', description: 'Acceptance: works', status: 'open', dependencies: [{ id: 'E-NOFILES', type: 'parent-child' }] },
    { id: 'B-NOFILES', title: 'B-NOFILES', description: 'Acceptance: works', status: 'open', dependencies: [] },
  ];
  fs.writeFileSync(shim, `
    const rows = ${JSON.stringify(rows)};
    const args = process.argv.slice(2);
    const [cmd] = args;
    const write = (value) => process.stdout.write(JSON.stringify(value));
    if (cmd === 'show') {
      const ids = args.slice(1).filter((value) => value !== '--json');
      const found = rows.filter((row) => ids.includes(row.id));
      if (found.length !== ids.length) process.exit(1);
      write(ids.length === 1 ? found[0] : found);
    } else if (cmd === 'dep') {
      const parent = args[2];
      write(rows.filter((row) => (row.dependencies || []).some((dep) => dep.id === parent && dep.type === 'parent-child')).map((row) => ({ issue_id: row.id, depends_on_id: parent, type: 'parent-child' })));
    } else if (cmd === 'ready') write(rows.filter((row) => row.status === 'open'));
    else process.exit(1);
  `);
  const configPath = path.join(dir, 'config.json');
  const epicContextPath = path.join(dir, 'epic-context.json');
  writeJson(configPath, {
    epicId: 'E-NOFILES', repo: dir, brBin: `node "${shim.replaceAll('\\', '/')}"`, epicContextPath,
  });
  const run = spawnSync(process.execPath, [path.join(campaignDir, 'epic-context.mjs'), configPath], {
    cwd: dir, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  const context = readJson(epicContextPath);
  assert.deepEqual(context.eligibleIds, ['C-NOFILES']);
  assert.ok(context.backlog.some((row) => row.id === 'B-NOFILES'));
});

test('epic-context carries child and backlog descriptions verbatim past char 1200', (t) => {
  const dir = temp(t, 'epic-context-full-desc-');
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  const shimDir = path.join(dir, 'shim dir');
  fs.mkdirSync(shimDir);
  const shim = path.join(shimDir, 'br.mjs');
  const criterion = 'Acceptance: CRITERION-BEYOND-CHAR-1200-VERBATIM';
  const longDescription = `Files: a.mjs\n${'detail '.repeat(400)}\n${criterion}`;
  assert.ok(longDescription.length > 1200, 'fixture description must exceed the old 1200-char slice');
  assert.ok(longDescription.indexOf(criterion) > 1200, 'criterion must sit past char 1200 so slice(0, 1200) reds this test');
  const rows = [
    { id: 'E-LONG', title: 'E-LONG', description: 'goal', status: 'open', dependencies: [] },
    { id: 'C-LONG', title: 'C-LONG', description: longDescription, status: 'open', dependencies: [{ id: 'E-LONG', type: 'parent-child' }] },
    { id: 'B-LONG', title: 'B-LONG', description: longDescription, status: 'open', dependencies: [] },
  ];
  fs.writeFileSync(shim, `
    const rows = ${JSON.stringify(rows)};
    const [cmd, id] = process.argv.slice(2);
    const write = (value) => process.stdout.write(JSON.stringify(value));
    if (cmd === 'show') {
      const ids = process.argv.slice(3).filter((value) => value !== '--json');
      const found = rows.filter((row) => ids.includes(row.id));
      if (found.length !== ids.length) process.exit(1);
      write(ids.length === 1 ? found[0] : found);
    } else if (cmd === 'dep') { const parent = process.argv[4]; write(rows.filter((row) => row.dependencies.some((dep) => dep.id === parent && dep.type === 'parent-child')).map((row) => ({ issue_id: row.id, depends_on_id: parent, type: 'parent-child' }))); }
    else if (cmd === 'ready') write(rows.filter((row) => row.status === 'open'));
    else process.exit(1);
  `);
  const configPath = path.join(dir, 'config.json');
  const epicContextPath = path.join(dir, 'epic-context.json');
  writeJson(configPath, {
    epicId: 'E-LONG', repo: dir, brBin: `node "${shim.replaceAll('\\', '/')}"`, epicContextPath,
  });
  const run = spawnSync(process.execPath, [path.join(campaignDir, 'epic-context.mjs'), configPath], {
    cwd: dir, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  const context = readJson(epicContextPath);
  const child = context.openChildren.find((row) => row.id === 'C-LONG');
  assert.ok(child, 'open child must be summarized');
  assert.equal(child.description, longDescription);
  assert.ok(child.description.includes(criterion));
  const backlog = context.backlog.find((row) => row.id === 'B-LONG');
  assert.ok(backlog, 'eligible ready row must reach the backlog');
  assert.equal(backlog.description, longDescription);
  assert.ok(backlog.description.includes(criterion));
  assert.deepEqual(context.eligibleIds, ['C-LONG']);
});

test('epic-context carries the epic description verbatim past char 4000', (t) => {
  const dir = temp(t, 'epic-context-epic-desc-');
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
  const shim = path.join(dir, 'br.mjs');
  const criterion = 'Acceptance: EPIC-CRITERION-BEYOND-CHAR-4000-VERBATIM';
  const description = `goal\\n${'padding '.repeat(600)}\\n${criterion}`;
  assert.ok(description.length > 4000);
  assert.ok(description.indexOf(criterion) > 4000);
  const epic = { id: 'E-LONG', title: 'E-LONG', description, status: 'open' };
  fs.writeFileSync(shim, `
    const epic = ${JSON.stringify(epic)};
    const [cmd] = process.argv.slice(2);
    if (cmd === 'show') process.stdout.write(JSON.stringify(epic));
    else if (cmd === 'dep' || cmd === 'ready') process.stdout.write('[]');
    else process.exit(1);
  `);
  const configPath = path.join(dir, 'config.json');
  const epicContextPath = path.join(dir, 'epic-context.json');
  writeJson(configPath, { epicId: 'E-LONG', repo: dir, brBin: `node "${shim.replaceAll('\\', '/')}"`, epicContextPath });
  const run = spawnSync(process.execPath, [path.join(campaignDir, 'epic-context.mjs'), configPath], {
    cwd: dir, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  const context = readJson(epicContextPath);
  assert.equal(context.epic.description, description);
  assert.ok(context.epic.description.includes(criterion));
});

test('epic-plan-apply rejects over-limit plans and label failures before queue insertion', (t) => {
  const fx = fixture(t);
  const defaultLimit = fx.run('epic-plan-apply.mjs', [Array.from({ length: 9 }, (_, i) => `NEW-${i}`).join(',')]);
  assert.notEqual(defaultLimit.status, 0);
  assert.match(defaultLimit.stderr, /limit is 8/);
  writeJson(fx.configPath, { ...fx.config, maxEpicTasks: 1 });
  const overLimit = fx.run('epic-plan-apply.mjs', ['NEW-1,NEW-2']);
  assert.notEqual(overLimit.status, 0);
  assert.match(overLimit.stderr, /limit is 1/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
  const labelFailure = fx.run('epic-plan-apply.mjs', ['NEW-1'], { env: { ...process.env, FAIL_LABEL: 'NEW-1' } });
  assert.notEqual(labelFailure.status, 0);
  assert.match(labelFailure.stderr, /br label add NEW-1 failed/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
});

test('concurrent epic-plan-apply runs preserve all queue ids', async (t) => {
  const fx = fixture(t);
  const [first, second] = await Promise.all([
    fx.concurrent('epic-plan-apply.mjs', 'NEW-1'),
    fx.concurrent('epic-plan-apply.mjs', 'NEW-2'),
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  const queue = readJson(fx.config.queuePath);
  assert.deepEqual([...queue.pending].sort(), ['NEW-1', 'NEW-2']);
  assert.deepEqual(queue.active, []);
});

function gitFixture(t) {
  const dir = temp(t, 'epic-plan-commit-');
  const options = { cwd: dir, encoding: 'utf8', windowsHide: true };
  const git = (...args) => spawnSync('git', args, options);
  const issues = path.join(dir, '.beads', 'issues.jsonl');
  fs.mkdirSync(path.dirname(issues));
  fs.writeFileSync(issues, 'original\r\n');
  assert.equal(git('init').status, 0);
  git('config', 'core.hooksPath', '.git/hooks');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'br.mjs\nconfig.json\nqueue.json.lock/\n');
  assert.equal(git('add', '.gitignore', '.beads/issues.jsonl').status, 0);
  assert.equal(git('commit', '-m', 'base').status, 0);
  const shim = path.join(dir, 'br.mjs');
  fs.writeFileSync(shim, 'import fs from "node:fs"; fs.writeFileSync(".beads/issues.jsonl", "exported\\n");');
  const config = path.join(dir, 'config.json');
  writeJson(config, { repo: dir, queuePath: path.join(dir, 'queue.json'), brBin: `node ${shim}`, epicId: 'E' });
  return {
    issues, git, indexPath: path.join(dir, '.git', 'index'),
    failHook: (hook) => fs.writeFileSync(path.join(dir, '.git', 'hooks', hook), '#!/bin/sh\nexit 1\n', { mode: 0o755 }),
    run: () => spawnSync(process.execPath, [path.join(campaignDir, 'epic-plan-commit.mjs'), config], options),
  };
}

test('epic-plan-commit names failing pre-commit hook and retries without verification', (t) => {
  const fx = gitFixture(t);
  fx.failHook('pre-commit');
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /repo-local hook 'pre-commit' failed \(git exit 1\)[\s\S]*retrying with --no-verify/);
  assert.match(fx.git('log', '-1', '--format=%s').stdout, /chore\(br\): commit epic planner output/);
  assert.equal(fs.readFileSync(fx.issues, 'utf8'), 'exported\n');
  assert.equal(fx.git('status', '--porcelain').stdout, '');
});

test('epic-plan-commit retries a one-shot pre-commit failure without probing it again', (t) => {
  const fx = gitFixture(t);
  const marker = path.join(path.dirname(fx.issues), 'hook-ran');
  fs.writeFileSync(path.join(path.dirname(path.dirname(fx.issues)), '.git', 'hooks', 'pre-commit'), `#!/bin/sh\nif [ ! -f '${marker}' ]; then touch '${marker}'; echo one-shot failure; exit 1; fi\nexit 0\n`, { mode: 0o755 });
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /repo-local hook 'pre-commit' failed \(git exit 1\)[\s\S]*retrying with --no-verify/);
  assert.equal(fs.existsSync(marker), true);
  assert.match(fx.git('log', '-1', '--format=%s').stdout, /chore\(br\): commit epic planner output/);
});

test('epic-plan-commit names failing commit-msg hook and retries without verification', (t) => {
  const fx = gitFixture(t);
  fx.failHook('commit-msg');
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /repo-local hook 'commit-msg' failed \(git exit 1\)[\s\S]*retrying with --no-verify/);
  assert.match(fx.git('log', '-1', '--format=%s').stdout, /chore\(br\): commit epic planner output/);
});

test('epic-plan-commit identifies commit-msg when both commit hooks exist', (t) => {
  const fx = gitFixture(t);
  fs.writeFileSync(path.join(path.dirname(path.dirname(fx.issues)), '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fx.failHook('commit-msg');
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /repo-local hook 'commit-msg'/);
  assert.doesNotMatch(result.stderr, /repo-local hook 'pre-commit'/);
});

test('epic-plan-commit does not retry when a healthy hook is followed by a ref-lock failure', (t) => {
  const fx = gitFixture(t);
  fs.writeFileSync(path.join(path.dirname(path.dirname(fx.issues)), '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const repo = path.dirname(path.dirname(fx.issues));
  const branch = fx.git('symbolic-ref', '--short', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', `${branch}.lock`), 'locked');
  const result = fx.run();
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /retrying with --no-verify/);
});

test('epic-plan-commit does not bypass an external core.hooksPath failure', (t) => {
  const fx = gitFixture(t);
  const repo = path.dirname(path.dirname(fx.issues));
  const externalHooks = path.join(repo, 'external-hooks');
  fs.mkdirSync(externalHooks);
  fs.writeFileSync(path.join(externalHooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fx.git('config', 'core.hooksPath', externalHooks);
  const result = fx.run();
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /retrying with --no-verify/);
  assert.match(result.stderr, /git commit failed/);
});

test('epic-plan-commit tolerates non-beads operator work in progress', (t) => {
  const fx = gitFixture(t);
  fs.writeFileSync(path.join(path.dirname(fx.issues), '..', 'operator.txt'), 'keep me');
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(path.dirname(fx.issues), '..', 'operator.txt'), 'utf8'), 'keep me');
});

test('epic-plan-commit reports and preserves a commit followed by failing post-commit hook', (t) => {
  const fx = gitFixture(t);
  fx.failHook('post-commit');
  const result = fx.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(fx.git('log', '-1', '--format=%s').stdout, /chore\(br\): commit epic planner output/);
  assert.equal(fs.readFileSync(fx.issues, 'utf8'), 'exported\n');
  assert.equal(fx.git('status', '--porcelain').stdout, '');
});

test('epic-plan-apply does not enqueue ids when the planner needs a lead decision', (t) => {
  const fx = fixture(t);
  const run = fx.run('epic-plan-apply.mjs', [JSON.stringify({ action: 'needsLeadDecision', createdIds: ['NEW-1'] })]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readJson(fx.config.queuePath).pending, []);
  assert.deepEqual(readJson(fx.config.epicPlanApplyPath).applied, []);
});

test('epic-plan-apply accepts an open epic child with Acceptance but no Files', (t) => {
  const fx = fixture(t);
  const run = fx.run('epic-plan-apply.mjs', ['NOFILES-1']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readJson(fx.config.queuePath).pending, ['NOFILES-1']);
});

test('epic-plan-apply appends only eligible unique ids to the queue', (t) => {
  const fx = fixture(t);
  const apply = (input) => {
    const result = fx.run('epic-plan-apply.mjs', [input]);
    assert.equal(result.status, 0, result.stderr);
  };
  const pending = () => readJson(fx.config.queuePath).pending;
  apply('NEW-1,NEW-2,NEW-1');
  assert.deepEqual(pending(), ['NEW-1', 'NEW-2']);
  const calls = fx.calls();
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'label').map((args) => args.slice(1)), [
    ['add', 'NEW-1', 'tf-queued'], ['add', 'NEW-2', 'tf-queued'],
  ]);
  for (const id of ['NEW-1', 'NEW-2']) assert.ok(calls.some(([cmd, arg]) => cmd === 'show' && arg === id));
  assert.deepEqual(readJson(fx.config.epicPlanApplyPath).applied, ['NEW-1', 'NEW-2']);
  writeJson(fx.config.queuePath, cleanQueue());
  apply(JSON.stringify({ action: 'ready', createdIds: ['NEW-1', 'NEW-2'] }));
  assert.deepEqual(pending(), ['NEW-1', 'NEW-2']);
  apply('NEW-1');
  assert.deepEqual(pending(), ['NEW-1', 'NEW-2']);
  apply('BAD-1');
  apply('ORPHAN-1');
  assert.deepEqual(pending(), ['NEW-1', 'NEW-2']);
  assert.deepEqual(readJson(fx.config.queuePath).skipped, ['BAD-1', 'ORPHAN-1'].map((id) => ({
    id, reason: 'not an eligible open epic child',
  })));
});

test('epic-plan-apply accepts fenced json/jsonc planner output identically to bare JSON', (t) => {
  const fx = fixture(t);
  const plan = JSON.stringify({ action: 'ready', createdIds: ['NEW-1', 'NEW-2'] });
  const forms = [
    plan,
    '```json\n' + plan + '\n```',
    '```jsonc\n' + plan + '\n```',
    '```json\r\n' + plan + '\r\n```',
  ];
  const pending = () => readJson(fx.config.queuePath).pending;
  for (const form of forms) {
    writeJson(fx.config.queuePath, cleanQueue());
    const run = fx.run('epic-plan-apply.mjs', [form]);
    assert.equal(run.status, 0, `${run.stderr} (form: ${JSON.stringify(form.slice(0, 20))})`);
    assert.deepEqual(pending(), ['NEW-1', 'NEW-2']);
    assert.deepEqual(readJson(fx.config.epicPlanApplyPath).applied, ['NEW-1', 'NEW-2']);
  }
  writeJson(fx.config.queuePath, cleanQueue());
  const fencedArray = fx.run('epic-plan-apply.mjs', ['```json\n["NEW-2"]\n```']);
  assert.equal(fencedArray.status, 0, fencedArray.stderr);
  assert.deepEqual(pending(), ['NEW-2']);
});

test('epic-plan-apply rejects prose that is neither JSON nor an id list before any br work', (t) => {
  const fx = fixture(t);
  const run = fx.run('epic-plan-apply.mjs', ['I created two tasks for the epic. Please queue: NEW-1, NEW-2.']);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /neither JSON nor an id list/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
  assert.deepEqual(fx.calls(), []);
});

test('epic-plan-apply fails clearly on a wrong-language fence or invalid fenced JSON', (t) => {
  const fx = fixture(t);
  const badLang = fx.run('epic-plan-apply.mjs', ['```bash\nNEW-1\n```']);
  assert.notEqual(badLang.status, 0);
  assert.match(badLang.stderr, /fence must be json or jsonc/);
  const badJson = fx.run('epic-plan-apply.mjs', ['```json\n{oops}\n```']);
  assert.notEqual(badJson.status, 0);
  assert.match(badJson.stderr, /planner JSON is invalid/);
  const fencedProse = fx.run('epic-plan-apply.mjs', ['```json\njust words here\n```']);
  assert.notEqual(fencedProse.status, 0);
  assert.match(fencedProse.stderr, /JSON array or object/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
  assert.deepEqual(fx.calls(), []);
});

test('epic-plan-apply still validates ids and limits for JSON and fenced plans', (t) => {
  const fx = fixture(t);
  const unsafe = fx.run('epic-plan-apply.mjs', ['```json\n' + JSON.stringify({ action: 'ready', createdIds: ['NEW-1;rm'] }) + '\n```']);
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /unsafe task id NEW-1;rm/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
  writeJson(fx.configPath, { ...fx.config, maxEpicTasks: 1 });
  const overLimit = fx.run('epic-plan-apply.mjs', ['```json\n' + JSON.stringify({ action: 'ready', createdIds: ['NEW-1', 'NEW-2'] }) + '\n```']);
  assert.notEqual(overLimit.status, 0);
  assert.match(overLimit.stderr, /limit is 1/);
  assert.deepEqual(readJson(fx.config.queuePath), cleanQueue());
});

// r9-A11: the four fixtures that used to set mergeLock carry only consumed keys — no builder
// reads the key (repo-wide grep outside tests/: zero consumers), so dropping it is the decision.
test('the four former mergeLock fixtures carry no unconsumed mergeLock key', () => {
  const repoRoot = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
  for (const file of [
    'tests/leaf-fields-parser.test.mjs',
    'tests/workspace-boundary.test.mjs',
    'tests/agile-focus-worktree-worktree.test.mjs',
    'tests/epic-planning.test.mjs',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    assert.doesNotMatch(src, /\bmergeLock\s*:/, `${file} sets no unconsumed merge-lock key`);
  }
});
