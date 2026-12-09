// Named real-git fixtures for agile-focus-worktree group 3 (tasks 3.3-3.5). Every fixture is a
// fresh base repo + leaf worktree; the merge agent's artifact lives at
// .taskflow-mvp/focus-merge-decisions.json and the base SHA at .taskflow-mvp/base-sha.txt.
import fs from 'node:fs';
import path from 'node:path';
import { git, makeFocusFixture, writeDecisions } from './builder.mjs';

/** Clean: the focus stage committed its leaf work; the agent recorded a clean verdict. */
export function clean(t, options) {
  const fx = makeFocusFixture(t, options);
  fx.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  writeDecisions(fx, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  return fx;
}

/** Text conflict: the agent resolved it inside the worktree and recorded it with evidence. */
export function textConflict(t, options) {
  const fx = makeFocusFixture(t, options);
  fx.commitInWorktree({ 'notes.txt': 'base\nleaf\n' }, 'leaf notes');
  // The agent's resolution is an uncommitted worktree edit; no conflict markers remain.
  fs.writeFileSync(path.join(fx.worktree, 'notes.txt'), 'base\nmerged intent\n');
  writeDecisions(fx, {
    verdict: 'resolved',
    conflicts: ['notes.txt'],
    decisions: [{ file: 'notes.txt', resolution: 'keep both additions in order', evidence: 'worktree gate green; both sides of the conflict preserved' }],
    gates: 'green',
    pushed: false,
  });
  return fx;
}

/** Semantic conflict: the resolution keeps two files consistent (renamed export + updated caller). */
export function semanticConflict(t, options) {
  const fx = makeFocusFixture(t, {
    ...options,
    extraFiles: { 'callers.mjs': "import { value } from './app.mjs';\nexport const doubled = value * 2;\n" },
  });
  // The leaf renamed the export; the agent's uncommitted resolution updates the caller to match.
  fx.commitInWorktree({ 'app.mjs': 'export const exported = 2;\n' }, 'leaf renames the export');
  fs.writeFileSync(path.join(fx.worktree, 'callers.mjs'), "import { exported } from './app.mjs';\nexport const doubled = exported * 2;\n");
  writeDecisions(fx, {
    verdict: 'resolved',
    conflicts: ['app.mjs', 'callers.mjs'],
    decisions: [
      { file: 'app.mjs', resolution: 'rename the export to `exported`', evidence: 'leaf intent preserved; worktree gate green' },
      { file: 'callers.mjs', resolution: 'update the import to the new name', evidence: 'node probe in the worktree resolves the import and doubles the value' },
    ],
    gates: 'green',
    pushed: false,
  });
  return fx;
}

/** Invalid shape: a valid-JSON artifact without the required decisions array. */
export function invalidShape(t, options) {
  const fx = makeFocusFixture(t, options);
  fx.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  fs.writeFileSync(path.join(fx.worktree, '.taskflow-mvp', 'focus-merge-decisions.json'), `${JSON.stringify({ verdict: 'resolved' })}\n`);
  return fx;
}

/** Base moved: another author lands a commit on master after the decision was recorded. */
export function baseMoved(t, options) {
  const fx = makeFocusFixture(t, options);
  fx.commitInWorktree({ 'app.mjs': 'export const value = 2;\n' }, 'leaf work');
  writeDecisions(fx, { verdict: 'clean', decisions: [], conflicts: [], gates: 'green', pushed: false });
  fx.commitInRepo('other.txt', 'main moved\n', 'main moves on');
  return fx;
}

/** Red gate: the merge succeeds and the GATE is what fails — the test supplies the red command
 * through TF_MVP_GATE_COMMAND (the fixture shape is the clean one). */
export function redGate(t, options) {
  return clean(t, options);
}