// agile-focus-worktree group 3 (tasks 3.2/3.3): the merge-agent verdict contract, the decision
// artifact validation and the locked application's guards. Real-git fixtures come from
// tests/fixtures/agile-focus-worktree; the legacy merge behavior itself stays pinned by
// tests/merge-imports.test.mjs, tests/merge-operator-wip.test.mjs and
// tests/merge-hook-tolerance.test.mjs (unchanged).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAgileFocusWorktreeDef } from '../docs/plans/taskflow-pilot/agile-focus-worktree.ts';
import { git, makeFocusFixture, runPhase } from './fixtures/agile-focus-worktree/builder.mjs';
import { baseMoved, clean, epicTarget, invalidShape, textConflict } from './fixtures/agile-focus-worktree/index.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp', 'scripts');
const mergeScript = path.join(scripts, 'merge.mjs');
const EXPECTED_EXPORTS = [
  'DEFAULT_SUITE_TIMEOUT_MS', 'assertDependencyTreeIntactAfter', 'commitInternal',
  'fingerprintDependencyTree', 'parseSuiteTimeoutMs', 'restoreBeadsArtifacts', 'restoreOperatorWip',
  'runWithHookIsolation', 'stageablePaths', 'stashOperatorWip',
];

const sampleInput = {
  issue: 'leaf-1',
  repoCwd: path.join(os.tmpdir(), 'afw-repo'),
  worktreeCwd: path.join(os.tmpdir(), 'afw-repo', '.tf-worktrees', 'leaf-1'),
  blockerDir: path.join(os.tmpdir(), 'afw-repo', '.pi', 'agile-focus-blockers', 'leaf-1'),
  gateCommand: 'npm run test:unit',
  planSeed: 'group 3 only',
  openspecSlug: 'agile-focus-worktree',
  taskText: 'Implement group 3 only',
  flowSource: path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'agile-focus.json'),
  mergeModel: 'zcode/glm-5.4',
  push: false,
};

test('importing merge.mjs as a module executes nothing and exposes exactly the named helper exports', () => {
  // No TF_MVP_* env at all: if the guard failed, the legacy body would die on its required env
  // with MERGE FAIL and exit 1.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(TF_MVP_|TASKFLOW_|PI_TASKFLOW_)/.test(key)) delete env[key];
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import * as merge from ${JSON.stringify(pathToFileURL(mergeScript).href)}; console.log(Object.keys(merge).sort().join(','));`],
    { encoding: 'utf8', env, windowsHide: true });
  assert.equal(result.status, 0, `importing the module must not run the legacy merge: ${result.stderr}`);
  assert.equal(result.stdout.trim(), EXPECTED_EXPORTS.join(','));
});

test('merge-agent phase carries the locked tool set, mergeModel, the verdict schema, the no-wait rule, the search-scope rule and the fixed-target fast path', () => {
  const def = buildAgileFocusWorktreeDef(sampleInput);
  const mergeAgent = def.phases.find((entry) => entry.id === 'merge-agent');
  assert.equal(mergeAgent.type, 'agent');
  // Audit r10 F1 (fix-flow-contract-cleanup): trimmed to the resolvable child registry — the
  // fork's board_read/board_write/board_report/board_spawn (renamed from ctx_*) plus the
  // injected intercom are all that resolve there; ffgrep/fffind ARE registered via the
  // pi-fff extension (owner 2026-12-19); the verdict/expect contract below is untouched.
  assert.deepEqual(mergeAgent.tools, ['bash', 'read', 'write', 'edit', 'intercom', 'board_read', 'ffgrep', 'fffind']);
  assert.equal(mergeAgent.model, sampleInput.mergeModel, 'merge agent uses mergeModel');
  assert.ok(mergeAgent.task.includes('top-level keys verdict (non-empty string), decisions (array), commit, conflicts, gates, pushed'),
    'the task text names the JSON verdict schema');
  assert.ok(/must not wait for an answer or delegate the verdict/.test(mergeAgent.task), 'no-wait consultation rule');
  assert.ok(/record your own decision with evidence even if no answer arrives/.test(mergeAgent.task),
    'the recorded verdict survives an unanswered consultation');
  assert.ok(/Never mutate the repository's default branch yourself/.test(mergeAgent.task), 'the agent task text pins the mainline-mutation ban');
  assert.ok(/Search-scope rule \(owner 2026-12-18/.test(mergeAgent.task), 'the search-scope rule names the two allowed paths');
  assert.ok(/no npm global node_modules/.test(mergeAgent.task), 'the scope rule bans the node_modules hunt that cost ~6.5 min in run mxsrvfoi');
  assert.ok(/do NOT verify it by reading the focus-merge or taskflow implementation/.test(mergeAgent.task),
    'the prompt contract is declared authoritative, not to be re-derived from pipeline code');
  assert.ok(/search commands get at most 60 seconds/.test(mergeAgent.task), 'search calls carry a hard time bound');
  assert.ok(/search file contents and paths with ffgrep\/fffind - never with bash grep\/find/.test(mergeAgent.task), 'search goes through ffgrep/fffind');
  // br pi-agile-g6wy.1: grep stays allowed on the stdout of a just-run command and on the log
  // file that command wrote via redirection, while repo-file search stays banned.
  assert.ok(/or the log file that command just wrote via stdout redirection/.test(mergeAgent.task), 'redirected-log exception stated');
  assert.ok(/searching repository files or paths with bash grep\/find stays banned/.test(mergeAgent.task), 'repo-file search ban restated');
  assert.ok(/The merge target is: \{args\.epicBranch\}/.test(mergeAgent.task),
    'the merge target reaches the agent through the {args.epicBranch} placeholder (interpolated at runtime, portable, no baked literal)');
  // 2026-12-22 (br pi-agile-0fo9): the empty-epicBranch path hardcoded 'master', so a leaf in a
  // repo whose default branch is main failed with rev-parse --verify master exit 128.
  assert.ok(/the target is the repository's own default branch, NOT a hardcoded 'master'/.test(mergeAgent.task),
    'the empty target resolves to the repo default branch, never a hardcoded master');
  assert.ok(/symbolic-ref --short HEAD/.test(mergeAgent.task) && /refs\/remotes\/origin\/HEAD/.test(mergeAgent.task),
    'the default branch resolves via symbolic-ref with an origin/HEAD fallback');
  assert.ok(!/the target is master/.test(mergeAgent.task), 'the old hardcoded-master wording is gone');
  assert.ok(/rev-parse --verify <target>/.test(mergeAgent.task), 'the target resolves with a single bounded rev-parse');
  assert.ok(!/tf-epic\//.test(mergeAgent.task), 'the task bakes no epic branch literal (dual source of truth removed)');
  assert.ok(/no ls-tree, no diff scans, no reflog, no branch listings/.test(mergeAgent.task), 'the fast-path ban list is pinned (mutation M9 gap)');
  assert.ok(/abandoned, not retried/.test(mergeAgent.task) && /--include filter/.test(mergeAgent.task), 'the time-rule sub-sentences are pinned');
  assert.ok(/commit the changes first, then rebase once/.test(mergeAgent.task), 'the dirty-tree clause is pinned (round-3 F2)');
  assert.ok(!/10 resolve-edit-commit/.test(mergeAgent.task), 'the owner-removed round cap stays out (round-3 F3)');
  assert.ok(/git branch --show-current/.test(mergeAgent.task), 'the orientation whitelist keeps branch --show-current (round-3 F4)');
  assert.ok(/is the fast path \(the common case\)/.test(mergeAgent.task), 'the zero-conflict fast path is stated');
  assert.ok(/smallest diff that preserves both intents/.test(mergeAgent.task), 'conflict resolution carries a minimal-diff default rule');
  assert.ok(/Orientation whitelist before the rebase/.test(mergeAgent.task), 'orientation commands are whitelisted');
  assert.equal(mergeAgent.cwd, '{args.worktreeCwd}', 'merge-agent runs inside the worktree (arg template, resolved at launch)');
});

test('master stays untouched until focus-merge, then lands a real two-parent merge commit with the handoff', (t) => {
  const fx = clean(t);
  const masterBefore = fx.masterSha();
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json')),
    'the agent recorded its decisions in the worktree');
  assert.equal(fx.masterSha(), masterBefore, 'writing the decision artifact never touches master');
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /FOCUS MERGE OK/);
  const handoffFile = path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt');
  assert.ok(fs.existsSync(handoffFile), 'the commit handoff is written');
  const handoff = fs.readFileSync(handoffFile, 'utf8').trim();
  assert.match(handoff, /^[0-9a-f]{40}$/);
  const parents = git(fx.repo, ['rev-list', '--parents', '-n', '1', handoff]).split(/\s+/).slice(1);
  assert.equal(parents.length, 2, 'the merge commit has two parents');
  assert.ok(parents.includes(masterBefore), 'the old master is a parent');
  assert.ok(parents.includes(fx.leafTip()), 'the leaf tip is the other parent');
  assert.notEqual(fx.masterSha(), masterBefore, 'master moved only through the locked merge');
});

test('a recorded resolution is applied in the worktree only and the verdict survives the merge', (t) => {
  const fx = textConflict(t);
  const decisionsFile = path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json');
  const before = fs.readFileSync(decisionsFile, 'utf8');
  const masterBefore = fx.masterSha();
  // No consultation answer exists anywhere in the fixture: the run must proceed on the recorded
  // verdict without waiting, and the merge phase must never replace it.
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(decisionsFile, 'utf8'), before, 'the merge phase never replaces the recorded verdict');
  const content = fs.readFileSync(path.join(fx.repo, 'notes.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(content, 'base\nmerged intent\n', 'the resolution reached master through the merge');
  assert.notEqual(fx.masterSha(), masterBefore);
});

test('a missing, unparseable or malformed decision artifact fails focus-merge before any mutation', (t) => {
  // Missing artifact.
  const missing = makeFocusFixture(t);
  missing.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  const missingResult = runPhase('focus-merge', missing, [`TF_MVP_MERGE_LOCK=${path.join(missing.dir, 'lock')}`]);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /focus-merge-decisions\.json is missing/);
  assert.equal(missing.masterSha(), missing.baseSha, 'master untouched');
  assert.ok(fs.existsSync(missing.worktree), 'the worktree is retained');
  assert.equal(fs.existsSync(path.join(missing.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no handoff without a valid decision');

  // Unparseable JSON.
  const broken = makeFocusFixture(t);
  broken.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  fs.writeFileSync(path.join(broken.worktree, '.taskflow-mvp', 'focus-merge-decisions.json'), 'not json at all\n');
  const brokenResult = runPhase('focus-merge', broken, [`TF_MVP_MERGE_LOCK=${path.join(broken.dir, 'lock')}`]);
  assert.notEqual(brokenResult.status, 0);
  assert.match(brokenResult.stderr, /not valid JSON/);
  assert.equal(broken.masterSha(), broken.baseSha, 'master untouched');

  // Valid JSON, malformed shape.
  const invalid = invalidShape(t);
  const invalidResult = runPhase('focus-merge', invalid, [`TF_MVP_MERGE_LOCK=${path.join(invalid.dir, 'lock')}`]);
  assert.notEqual(invalidResult.status, 0);
  assert.match(invalidResult.stderr, /decisions must be an array/);
  assert.equal(invalid.masterSha(), invalid.baseSha, 'master untouched');
  assert.ok(fs.existsSync(invalid.worktree), 'the worktree is retained');
});

test('H1: a moved base rebases cleanly instead of dying, and the leaf still merges', (t) => {
  const fx = baseMoved(t);
  const result = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')),
    'the leaf merges onto the fresh tip after a clean rebase (sibling move no longer kills it)');
});

// epic-branches task 2.1 / acceptance: the leaf merge target in an epic campaign is the epic
// branch (resolved through TF_MVP_MERGE_REPO -> the epic worktree), not master.
test('epic campaign: focus-merge lands the leaf into the epic branch; master stays untouched', (t) => {
  const fx = epicTarget(t);
  const masterBefore = fx.masterSha();
  const epicBefore = fx.epicSha();
  const result = runPhase('focus-merge', fx, [
    `TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`,
    `TF_MVP_MERGE_REPO=${fx.epicWorktree}`,
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /FOCUS MERGE OK/);
  const handoff = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  assert.equal(handoff, fx.epicSha(), 'the epic branch tip is the merge commit');
  assert.notEqual(handoff, epicBefore, 'the epic branch moved through the leaf merge');
  assert.equal(fx.masterSha(), masterBefore, 'master is untouched by an epic-campaign leaf merge');
  const parents = git(fx.repo, ['rev-list', '--parents', '-n', '1', handoff]).split(/\s+/).slice(1);
  assert.equal(parents.length, 2, 'the epic merge is a two-parent merge commit');
  assert.ok(parents.includes(epicBefore), 'the old epic tip is a parent');
  assert.ok(parents.includes(fx.leafTip()), 'the leaf tip is the other parent');
  assert.equal(fs.readFileSync(path.join(fx.epicWorktree, 'app.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export const value = 2;\n',
    'the leaf change reached the epic branch');
});

test('epic campaign: a sibling landing moves the epic target; the leaf rebases onto the fresh tip and still lands', (t) => {
  const fx = epicTarget(t);
  const masterBefore = fx.masterSha();
  fx.commitInEpic('sibling.txt', 'sibling work\n', 'sibling leaf lands on the epic branch');
  const epicMoved = fx.epicSha();
  const result = runPhase('focus-merge', fx, [
    `TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`,
    `TF_MVP_MERGE_REPO=${fx.epicWorktree}`,
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')),
    'the leaf merges onto the moved epic tip (the sibling move no longer kills it)');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'rebase-conflict.json')), false,
    'a clean rebase writes no conflict marker');
  const handoff = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  assert.equal(handoff, fx.epicSha(), 'the epic branch tip is the merge commit');
  const parents = git(fx.repo, ['rev-list', '--parents', '-n', '1', handoff]).split(/\s+/).slice(1);
  assert.equal(parents.length, 2, 'the epic merge is a two-parent merge commit');
  assert.ok(parents.includes(epicMoved), 'the fresh epic tip is a parent (rebase-on-move landed)');
  assert.equal(fx.masterSha(), masterBefore, 'master is untouched by an epic-campaign leaf merge');
  assert.equal(fs.readFileSync(path.join(fx.epicWorktree, 'sibling.txt'), 'utf8').replace(/\r\n/g, '\n'), 'sibling work\n');
  assert.equal(fs.readFileSync(path.join(fx.epicWorktree, 'app.mjs'), 'utf8').replace(/\r\n/g, '\n'), 'export const value = 2;\n',
    'both the sibling and the leaf content sit on the epic branch');
});

test('the new path contains no force push, reset --hard, raw br or legacy policy tokens', () => {
  for (const name of ['focus-merge.mjs', 'post-merge-gate.mjs']) {
    const source = fs.readFileSync(path.join(scripts, name), 'utf8');
    assert.doesNotMatch(source, /\bpush\b/, `${name}: no push of any kind`);
    assert.doesNotMatch(source, /'--hard'/, `${name}: no reset --hard`);
    assert.doesNotMatch(source, /spawn(Sync)?\(\s*['"]br['"]/, `${name}: no raw br spawn`);
    assert.doesNotMatch(source, /TF_MVP_BR_BIN/, `${name}: the br binary stays at the boundary`);
    assert.doesNotMatch(source, /TF_MVP_FILES_HINT/, `${name}: no legacy files-hint policy`);
    assert.doesNotMatch(source, /resolveUnionConflicts/, `${name}: no union-conflict policy`);
  }
  // Master mutation belongs to locked script phases only: focus-merge is a script phase behind
  // the merge lock, and the agent task text pins the ban.
  const def = buildAgileFocusWorktreeDef(sampleInput);
  const focusMerge = def.phases.find((entry) => entry.id === 'focus-merge');
  assert.equal(focusMerge.type, 'script');
  assert.ok(focusMerge.run.some((part) => part.startsWith('TF_MVP_MERGE_LOCK=')), 'focus-merge runs under the merge lock');
});