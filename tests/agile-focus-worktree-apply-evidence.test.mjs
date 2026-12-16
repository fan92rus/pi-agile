// agile-focus-worktree group 3/4: the evidence-artifact tests of the split
// tests/agile-focus-worktree-apply.test.mjs (r10-C4) — cleanup exports the evidence artifacts
// before release (conflicted success, keep mode, absent-artifact skip), the report phase's epic
// verification and epic-land's red-evidence refusal.
// Group 4 (task 4.2): cleanup exports the evidence artifacts before release. A conflicted
// success keeps every named artifact byte-exact after the worktree is released; keep mode keeps
// the pointer AND the evidence under the real derived run id; absent artifacts are skipped, never
// fatal. The ambient detached run id is stripped so every artifact is keyed by an explicit/derived
// id (GROUP4_CLEAN_ENV from apply-helpers).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { git, makeFocusFixture, runPhase, writeDecisions, scripts, phaseRunner } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';
import { FOCUS_MERGE_IMPORTS, GROUP4_CLEAN_ENV, collect, exitOf, sleep, startLockHolder } from './fixtures/agile-focus-worktree/apply-helpers.mjs';

test('a conflicted success keeps the result and every named evidence artifact after cleanup', (t) => {
  const fx = textConflict(t);
  const runId = 'run-42';
  const meta = path.join(fx.worktree, '.taskflow-mvp');
  // The unresolved-conflict and legacy-merge artifacts only exist on their own paths; seed them
  // so the success export has all three named artifacts to carry out.
  fs.writeFileSync(path.join(meta, 'merge-conflict.json'), `${JSON.stringify({ conflicts: ['notes.txt'] }, null, 2)}\n`);
  fs.writeFileSync(path.join(meta, 'merge-resolution.json'), `${JSON.stringify({ resolution: 'keep both additions in order' }, null, 2)}\n`);
  fs.writeFileSync(path.join(meta, `result.${runId}.json`), `${JSON.stringify({ status: 'merged', merged: true, brClosed: true, commit: fx.leafTip() }, null, 2)}\n`);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // Capture the sources AFTER the merge (the merge never rewrites the decision artifact) and
  // BEFORE the release, so the byte-equality check has its reference.
  const sources = new Map([
    ['focus-merge-decisions.json', fs.readFileSync(path.join(meta, 'focus-merge-decisions.json'))],
    ['merge-conflict.json', fs.readFileSync(path.join(meta, 'merge-conflict.json'))],
    ['merge-resolution.json', fs.readFileSync(path.join(meta, 'merge-resolution.json'))],
  ]);
  const resultSource = fs.readFileSync(path.join(meta, `result.${runId}.json`));
  const cleaned = runPhase('cleanup', fx, [`TF_MVP_BRANCH=${fx.branch}`, `TF_MVP_RUN_ID=${runId}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  assert.equal(fs.existsSync(fx.worktree), false, 'success cleanup releases the worktree');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  for (const [name, bytes] of sources) {
    const destination = path.join(resultsDir, `${fx.taskId}.${runId}.${name}`);
    assert.ok(fs.existsSync(destination), `${name} survives the release`);
    assert.deepEqual(fs.readFileSync(destination), bytes, `${name} is byte-identical to its worktree source`);
  }
  for (const name of [`${fx.taskId}.json`, `${fx.taskId}.${runId}.json`]) {
    assert.deepEqual(fs.readFileSync(path.join(resultsDir, name)), resultSource, `${name} is byte-identical to result.<runId>.json`);
  }
});

test('keep-mode cleanup keeps the pointer and the evidence with the derived run id', (t) => {
  const fx = textConflict(t);
  const meta = path.join(fx.worktree, '.taskflow-mvp');
  fs.writeFileSync(path.join(meta, 'merge-conflict.json'), '{}\n');
  fs.writeFileSync(path.join(meta, 'merge-resolution.json'), '{}\n');
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  // No explicit TF_MVP_RUN_ID: the phase-runner derivation binds the detached control run id.
  const cleaned = runPhase('cleanup', fx, ['TF_MVP_KEEP_WORKTREE=1', `TF_MVP_BRANCH=${fx.branch}`], fx.repo,
    { ...GROUP4_CLEAN_ENV, TASKFLOW_DETACHED_CONTROL_RUN_ID: 'probe-run-keep' });
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  assert.equal(fs.existsSync(fx.worktree), true, 'keep mode retains the worktree');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  const pointer = JSON.parse(fs.readFileSync(path.join(resultsDir, `${fx.taskId}.retained-worktree.json`), 'utf8'));
  assert.equal(pointer.runId, 'probe-run-keep', 'the pointer names the real derived run id');
  for (const name of ['focus-merge-decisions.json', 'merge-conflict.json', 'merge-resolution.json']) {
    assert.ok(fs.existsSync(path.join(resultsDir, `${fx.taskId}.probe-run-keep.${name}`)), `${name} is exported before retention`);
  }
});

test('absent evidence artifacts are skipped with a log line and never fatal', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const cleaned = runPhase('cleanup', fx, [`TF_MVP_BRANCH=${fx.branch}`, 'TF_MVP_RUN_ID=run-clean'], fx.repo, GROUP4_CLEAN_ENV);
  assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.stdout);
  const text = `${cleaned.stdout}\n${cleaned.stderr}`;
  assert.match(text, /evidence artifact absent; skipping copy/, 'absent artifacts log a named skip');
  const resultsDir = path.join(fx.repo, '.pi', 'taskflows', 'results');
  assert.ok(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.focus-merge-decisions.json`)), 'the present artifact is still exported');
  assert.equal(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.merge-conflict.json`)), false, 'merge-conflict.json is written only on the unresolved-conflict path');
  assert.equal(fs.existsSync(path.join(resultsDir, `${fx.taskId}.run-clean.merge-resolution.json`)), false, 'merge-resolution.json is written only by the legacy merge');
});

test('report verifies the merge commit against the epic worktree in epic mode, not base HEAD', (t) => {
  const fx = clean(t);
  // An epic repo with a real two-parent merge; base HEAD stays elsewhere. br-owner.json is the
  // evidence report reads for the close half of mergeVerified.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  git(epic, ['checkout', '-qb', 'side']);
  fs.writeFileSync(path.join(epic, 'b.txt'), 'b\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'b']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  fs.writeFileSync(path.join(metaDir, 'br-owner.json'), JSON.stringify({ closed: true, commit: epicSha }));
  const ok = runPhase('report', fx, [`TF_MVP_MERGE_REPO=${epic}`]);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  const result = JSON.parse(fs.readFileSync(path.join(metaDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'merged', `epic-mode report must see the merge on the target: ${JSON.stringify(result.needsAttention)}`);
  // Without the epic pointer the same handoff fails validation against base HEAD.
  const direct = runPhase('report', fx, []);
  assert.equal(direct.status, 0, direct.stderr || direct.stdout);
  const failed = JSON.parse(fs.readFileSync(path.join(metaDir, 'result.json'), 'utf8'));
  assert.notEqual(failed.status, 'merged', 'without TF_MVP_MERGE_REPO the base-HEAD check must not pass');
});

test('epic-land refuses a red leaf gate evidence of the same run and lands on green', (t) => {
  const fx = clean(t);
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || path.join(fx.dir, 'tmp'), 'epic-land-'));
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
    const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const lock = path.join(dir, 'merge.lock');
    const env = { ...process.env, TF_MVP_MERGE_LOCK: lock, TF_MVP_RUN_ID: 'runX', TF_MVP_TASK_ID: 'camp' };
    const evidence = (status) => fs.writeFileSync(path.join(resultsDir, `leaf.1.runX.post-merge-gate.json`), JSON.stringify({ status }));
    // Red evidence of THIS run refuses the landing by name and leaves master untouched.
    evidence('failed');
    let out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], { encoding: 'utf8', env, windowsHide: true });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr + out.stdout, /refusing to land red leaf evidence.*leaf\.1\.runX/);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), baseSha, 'master did not move');
    // Green evidence lands the epic branch.
    evidence('ok');
    out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    assert.match(out.stdout, /EPIC LAND OK/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// se8c remainder N1: absence of leaf gate evidence is an export failure, not a green run. The
// no-evidence path must warn loudly by name (results dir scanned, expected run-scoped artifact
// pattern, run id) AND still land — stalling the epic landing on an export failure is worse.
test('epic-land warns loudly by name when no leaf gate evidence exists and still lands', (t) => {
  const fx = clean(t);
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || path.join(fx.dir, 'tmp'), 'epic-land-noevidence-'));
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
    // The results dir exists (other runs may have written to it) but carries NO artifact of this run.
    const resultsDir = path.join(repo, '.pi', 'taskflows', 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const lock = path.join(dir, 'merge.lock');
    const env = { ...process.env, TF_MVP_MERGE_LOCK: lock, TF_MVP_RUN_ID: 'runNE', TF_MVP_TASK_ID: 'camp' };
    const out = spawnSync(process.execPath, [path.join(scripts, 'epic-land.mjs'), repo, 'tf-epic/demo'], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(out.status, 0, `the landing must still succeed on absent evidence: ${out.stderr || out.stdout}`);
    const text = out.stdout + out.stderr;
    assert.match(text, /EPIC LAND WARNING/, 'the no-evidence path emits a loud warning');
    assert.ok(text.includes(resultsDir), `the warning names the results dir scanned (${resultsDir})`);
    assert.match(text, /\*\.runNE\.post-merge-gate\.json/, 'the warning names the expected run-scoped artifact pattern');
    assert.match(text, /runNE/, 'the warning names the run id');
    assert.match(out.stdout, /EPIC LAND OK/, 'the landing completes despite the absent evidence');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});