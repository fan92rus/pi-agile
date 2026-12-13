import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildCampaignDef } from '../extensions/pi-agile/campaign.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-builder-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const row = (id, description = '', status = 'open') => ({ id, title: id, description, status });
  const rows = new Map([
    row('E-1'), row('E-BAD'), row('E-NOACC'),
    row('T-A', 'Files: a.mjs Acceptance: passes'), row('T-RU', 'Файлы: b.mjs Acceptance: passes'),
    row('T-CLOSED', 'Files: c.mjs Acceptance: passes', 'closed'), row('T-NOACC', 'Files: c.mjs'),
  ].map((issue) => [issue.id, issue]));
  const children = { 'E-1': ['T-A', 'T-RU'], 'E-NOACC': ['T-NOACC'] };
  let epic;
  const run = async ([command, ...args]) => {
    if (command === 'show') {
      epic = args[0];
      return JSON.stringify(args.slice(0, -1).map((id) => rows.get(id)).filter(Boolean));
    }
    assert.equal(command, 'list');
    assert.deepEqual(args, ['--all', '--json']);
    return epic === 'E-BAD' ? '{bad' : JSON.stringify((children[epic] ?? []).map((id) => ({ id, parent: epic })));
  };
  return { repo, build: (selection) => buildCampaignDef({ repo, testCommand: 'npm test', ...selection }, { run }) };
}

test('deduplicates explicit tasks and wires the report to the unique worktree leaf', async (t) => {
  const { build, repo } = fixture(t);
  const { def, leafIds } = await build({ tasks: ['T-A', 'T-A'] });
  assert.deepEqual(leafIds, ['T-A']);
  const [setupCheck, leaf, integration, guard, report] = def.phases;
  assert.equal(setupCheck.id, 'repo-setup-check');
  assert.equal(leaf.type, 'flow');
  assert.equal(leaf.defTrusted, true);
  assert.equal(leaf.use, undefined);
  assert.equal(leaf.def.args.issue.default, 'T-A');
  // Integration runs after the leaves merged and before the report, which surfaces its outcome.
  assert.equal(integration.id, 'campaign-integration');
  assert.deepEqual(integration.dependsOn, [setupCheck.id, leaf.id]);
  assert.equal(integration.join, 'any', 'a campaign with one failed leaf still tests the merged tree');
  assert.ok(integration.run.some((part) => String(part).endsWith('campaign/integration.mjs')));
  // The summary must exist even when every leaf failed: a failed campaign with no report leaves the
  // operator with nothing but a notification.
  assert.equal(guard.id, 'campaign-guard');
  assert.deepEqual(guard.dependsOn, undefined);
  assert.equal(report.id, 'campaign-report');
  assert.equal(report.join, 'any');
  assert.deepEqual(report.dependsOn, [setupCheck.id, leaf.id, integration.id, guard.id]);
  assert.deepEqual(report.run.slice(3, 5), ['T-A', def.name]);
  assert.deepEqual(fs.readdirSync(repo), []);
});

test('epic selects both marker spellings without writing a campaign or leaf copy', async (t) => {
  const { build, repo } = fixture(t);
  const { def, leafIds } = await build({ epic: 'E-1' });
  assert.deepEqual(leafIds, ['T-A', 'T-RU']);
  // Both Files:/Файлы: spellings parse into the same normalized hint, baked into the leaf taskText.
  assert.ok(def.phases.find((phase) => phase.id === 'leaf-T-RU').def.args.taskText.default.endsWith('Files: b.mjs'));
  assert.deepEqual(fs.readdirSync(repo), []);
});

test('fails closed on broken epic children JSON or no eligible leaves', async (t) => {
  const { build, repo } = fixture(t);
  await assert.rejects(build({ epic: 'E-BAD' }), SyntaxError);
  // The reason is named: a skip-only selection must say WHICH field killed the leaves.
  await assert.rejects(build({ epic: 'E-NOACC' }), /no eligible open br leaves; skipped .*missing a non-empty Acceptance:/);
  await assert.rejects(build({ tasks: ['T-CLOSED'] }), /no eligible open br leaves/);
  assert.deepEqual(fs.readdirSync(repo), []);
});

test('leaf diff includes declared untracked files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-diff-untracked-'));
  const git = (args, cwd = dir) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  try {
    assert.equal(git(['init', '-q']).status, 0);
    assert.equal(git(['config', 'user.email', 'test@example.test']).status, 0);
    assert.equal(git(['config', 'user.name', 'Test']).status, 0);
    fs.writeFileSync(path.join(dir, 'tracked.mjs'), 'export const base = 1;\n');
    assert.equal(git(['add', 'tracked.mjs']).status, 0);
    assert.equal(git(['commit', '-q', '-m', 'base']).status, 0);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    fs.writeFileSync(path.join(dir, 'new.mjs'), 'export const added = true;\n');
    fs.mkdirSync(path.join(dir, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);
    const criteria = path.join(dir, 'criteria.txt');
    fs.writeFileSync(criteria, 'acceptance');
    const diffScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'diff.mjs');
    const result = spawnSync(process.execPath, [diffScript], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, TF_MVP_WORKTREE_CWD: dir, TF_MVP_FILES_HINT: 'new.mjs', TF_MVP_CRITERIA_FILE: criteria },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const patch = fs.readFileSync(path.join(dir, '.taskflow-mvp', 'diff.patch'), 'utf8');
    assert.match(patch, /new\.mjs/);
    assert.match(patch, /added = true/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('leaf merge commits declared untracked files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-merge-untracked-'));
  const git = (args, cwd = dir) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  try {
    assert.equal(git(['init', '-q']).status, 0);
    assert.equal(git(['config', 'user.email', 'test@example.test']).status, 0);
    assert.equal(git(['config', 'user.name', 'Test']).status, 0);
    fs.writeFileSync(path.join(dir, 'tracked.mjs'), 'export const base = 1;\n');
    assert.equal(git(['add', 'tracked.mjs']).status, 0);
    assert.equal(git(['commit', '-q', '-m', 'base']).status, 0);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.equal(git(['checkout', '-q', '-b', 'leaf']).status, 0);
    fs.writeFileSync(path.join(dir, 'new.mjs'), 'export const added = true;\n');
    fs.writeFileSync(path.join(dir, 'outside.mjs'), 'export const excluded = true;\n');
    fs.mkdirSync(path.join(dir, '.taskflow-mvp'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);
    const mergeScript = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts', 'merge.mjs');
    const emptyHint = spawnSync(process.execPath, [mergeScript], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, TF_MVP_REPO: dir, TF_MVP_WORKTREE_CWD: dir, TF_MVP_BRANCH: 'leaf', TF_MVP_FILES_HINT: '' },
    });
    assert.notEqual(emptyHint.status, 0);
    assert.match(emptyHint.stderr, /TF_MVP_FILES_HINT is empty/);
    const result = spawnSync(process.execPath, [mergeScript], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        TF_MVP_REPO: dir,
        TF_MVP_WORKTREE_CWD: dir,
        TF_MVP_BRANCH: 'leaf',
        TF_MVP_TASK_ID: 'T-MERGE',
        TF_MVP_FILES_HINT: 'tracked.mjs,new.mjs',
        TF_MVP_TEST_COMMAND: 'node -e "process.exit(0)"',
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(path.join(dir, 'new.mjs')), true);
    const mergedFiles = git(['show', '--name-only', '--format=', 'HEAD']).stdout;
    assert.match(mergedFiles, /new\.mjs/);
    assert.doesNotMatch(mergedFiles, /outside\.mjs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
