// agile-focus-worktree group 3: the br-owner and merge-verdict tests of the split
// tests/agile-focus-worktree-apply.test.mjs (r10-C4) — handoff validation (epic mode, substance
// guard, fast-forward refusal, env-commit priority) and the pre-mutation verdict refusals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { git, makeFocusFixture, runPhase, writeDecisions, scripts, phaseRunner } from './fixtures/agile-focus-worktree/builder.mjs';
import { clean, redGate, semanticConflict, textConflict } from './fixtures/agile-focus-worktree/index.mjs';
import { FOCUS_MERGE_IMPORTS, GROUP4_CLEAN_ENV, collect, exitOf, sleep, startLockHolder } from './fixtures/agile-focus-worktree/apply-helpers.mjs';

test('br-owner refuses close without a handoff and prefers the env commit over the file', (t) => {
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const brEnv = [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`];
  // (a) No handoff at all: refuse before any br call.
  const noHandoff = runPhase('br-owner', fx, brEnv);
  assert.notEqual(noHandoff.status, 0);
  assert.match(noHandoff.stderr, /refusing to close/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json')), false);
  // Merge for real, then the handoff exists.
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const sha = fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), 'utf8').trim();
  // (b) Env commit preferred over the file with the same hash: closes cleanly.
  const sameHash = runPhase('br-owner', fx, [...brEnv, `TF_MVP_COMMIT=${sha}`]);
  assert.equal(sameHash.status, 0, sameHash.stderr || sameHash.stdout);
  assert.match(sameHash.stdout, /BR CLOSE OK/);
  const owner = JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json'), 'utf8'));
  assert.deepEqual(owner, { closed: true, id: fx.taskId, commit: sha });
  // (c) The env commit wins over a DIFFERENT (invalid) file handoff: proves the priority itself.
  fs.writeFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), `${'0'.repeat(40)}\n`);
  const envWins = runPhase('br-owner', fx, [...brEnv, `TF_MVP_COMMIT=${sha}`]);
  assert.equal(envWins.status, 0, envWins.stderr || envWins.stdout);
});

test('br-owner validates the merge commit against the epic worktree in epic mode, not base HEAD', (t) => {
  const fx = clean(t);
  // An epic repo with a real two-parent merge commit at HEAD; base HEAD stays elsewhere.
  const epic = path.join(fx.dir, 'epic-repo');
  fs.mkdirSync(epic, { recursive: true });
  git(epic, ['init', '-q']);
  git(epic, ['config', 'user.email', 'e@e.com']);
  git(epic, ['config', 'user.name', 'E']);
  fs.writeFileSync(path.join(epic, 'a.txt'), 'a\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'a']);
  const mainBranch = git(epic, ['rev-parse', '--abbrev-ref', 'HEAD']);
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
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const brEnv = [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`];
  // The merge commit lives only in the epic repo; validating against it (not base) closes cleanly.
  const ok = runPhase('br-owner', fx, brEnv);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, /BR CLOSE OK/);
  // Without the epic pointer the same handoff is validated against base HEAD and must refuse.
  const direct = runPhase('br-owner', fx, brEnv.filter((p) => !p.startsWith('TF_MVP_MERGE_REPO=')));
  assert.notEqual(direct.status, 0, 'without TF_MVP_MERGE_REPO br-owner checks base and must refuse');
  assert.match(direct.stderr, /not a valid merged commit/);
});

test('br-owner refuses to close a merge that carries no implementation work, keeping the handoff', (t) => {
  const fx = clean(t);
  // An epic merge whose side branch adds only spec/tracking artifacts: no code, no tests.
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
  fs.mkdirSync(path.join(epic, 'openspec', 'changes', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(epic, 'openspec', 'changes', 'demo', 'spec.md'), 'spec\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'specs only']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`]);
  assert.notEqual(result.status, 0, 'a spec-only merge must not close the issue');
  assert.match(result.stderr, /no implementation work/);
  assert.equal(fs.existsSync(path.join(metaDir, 'merge-commit.txt')), true, 'the handoff is retained for the operator');
  assert.equal(fs.existsSync(path.join(metaDir, 'br-owner.json')), false, 'no close happened');
});

test('a rebase or fast-forward handoff is refused before close and the handoff is retained', (t) => {
  const fx = makeFocusFixture(t);
  // A single-parent commit standing in for a rebase/fast-forward merge.
  fx.commitInRepo('fast.txt', 'ff\n', 'fast-forward shaped commit');
  const singleParent = fx.masterSha();
  fs.mkdirSync(path.join(fx.worktree, '.taskflow-mvp'), { recursive: true });
  fs.writeFileSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt'), `${singleParent}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not a valid merged commit; refusing to close issue/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), true, 'the handoff is retained for the operator');
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'br-owner.json')), false, 'no close happened');
});

test('R3: TF_MVP_ALLOW_NO_WORK=1 skips the substance guard and closes a spec-only merge', (t) => {
  const fx = clean(t);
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
  fs.mkdirSync(path.join(epic, 'openspec', 'changes', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(epic, 'openspec', 'changes', 'demo', 'spec.md'), 'spec\n');
  git(epic, ['add', '.']);
  git(epic, ['commit', '-qm', 'specs only']);
  git(epic, ['checkout', mainBranch]);
  git(epic, ['merge', '--no-ff', 'side', '-m', 'merge']);
  const epicSha = git(epic, ['rev-parse', 'HEAD']).trim();
  const metaDir = path.join(fx.worktree, '.taskflow-mvp');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const shim = path.join(fx.dir, 'br-shim.mjs');
  fs.writeFileSync(shim, 'process.exit(0);\n');
  const result = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`, 'TF_MVP_ALLOW_NO_WORK=1']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout + result.stderr, /substance guard skipped/);
  // r7 NIT: the counterfactual lives in the SAME test — without the flag the identical merge
  // must still be refused, so an inverted guard condition cannot stay green.
  fs.writeFileSync(path.join(metaDir, 'merge-commit.txt'), `${epicSha}\n`);
  const withoutFlag = runPhase('br-owner', fx, [`TF_MVP_BR_BIN="${process.execPath}" "${shim}"`, `TF_MVP_MERGE_REPO=${epic}`]);
  assert.notEqual(withoutFlag.status, 0, 'without the flag the substance guard still refuses');
  assert.match(withoutFlag.stderr, /no implementation work/);
});

test('B2: focus-merge refuses a blocked merge-agent verdict before any mutation', (t) => {
  const fx = clean(t);
  writeDecisions(fx, { verdict: 'blocked', decisions: [{ file: 'app.mjs', evidence: 'conflict unresolved' }], conflicts: ['app.mjs'], gates: 'red', pushed: false });
  const out = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${path.join(fx.dir, 'lock')}`]);
  assert.notEqual(out.status, 0);
  assert.match(`${out.stderr}\n${out.stdout}`, /verdict=blocked.*merge refused|merge refused/);
  assert.equal(fs.existsSync(path.join(fx.worktree, '.taskflow-mvp', 'merge-commit.txt')), false, 'no handoff on a refused merge');
});