import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const fail = (m) => { console.error(`INCREMENTAL DIFF FAIL: ${m}`); process.exit(1); };
// Same file-set source as snapshot.mjs: the worktree's actual changes, not a
// declared filesHint list (removed, pi-agile-gnvm).
function changedFiles(cwd) {
  const result = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '-z'], {
    cwd, encoding: 'utf8', shell: false, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git status failed: ${(result.stderr || '').trim()}`);
  const tokens = result.stdout.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    let rel = entry.slice(3);
    if (entry.startsWith('R') || entry.startsWith('C')) rel = tokens[++i] || ''; // rename/copy: next token is the destination
    rel = rel.replaceAll('\\', '/');
    if (!rel || rel.startsWith('.taskflow-mvp/')) continue; // snapshot bookkeeping, not work
    files.push(rel);
  }
  return files;
}
try {
  const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
  const cycle = String(process.env.TF_MVP_CYCLE || '');
  const reviewedDirArg = process.env.TF_MVP_REVIEWED_DIR || '';
  const fixSummary = process.env.TF_MVP_FIX_SUMMARY || '';
  if (!/^\d+$/.test(cycle) || !reviewedDirArg) throw new Error('TF_MVP_CYCLE and TF_MVP_REVIEWED_DIR are required');
  const reviewed = path.isAbsolute(reviewedDirArg) ? reviewedDirArg : path.join(cwd, reviewedDirArg);
  if (!fs.existsSync(reviewed)) throw new Error(`reviewed snapshot missing: ${reviewed}`);
  const current = path.join(cwd, '.taskflow-mvp', 'snapshots', `cycle-${cycle}-current`);
  fs.rmSync(current, { recursive: true, force: true });
  fs.mkdirSync(current, { recursive: true });
  for (const rel of changedFiles(cwd)) {
    const src = path.join(cwd, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    const dst = path.join(current, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  const result = spawnSync('git', ['diff', '--no-index', '--binary', '--', reviewed, current], {
    cwd, encoding: 'utf8', shell: false, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (![0, 1].includes(result.status)) throw new Error(result.stderr || `git diff exited ${result.status}`);
  const sections = (result.stdout || '').split(/(?=^diff --git )/m)
    .filter((section) => !section.includes('snapshot-state.json'));
  const patch = sections.filter((s) => s.trim()).join('');
  const dir = path.join(cwd, '.taskflow-mvp');
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const stampedPatch = /^[A-Za-z0-9._-]+$/.test(runId) ? `RUN ${runId}\n${patch}` : patch;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `diff-cycle-${cycle}.patch`), stampedPatch, 'utf8');
  fs.writeFileSync(path.join(dir, 'fix-summary.json'), `${JSON.stringify({ ...(/^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {}), cycle, summary: fixSummary }, null, 2)}\n`, 'utf8');
  const hashFile = (file) => {
    if (!file || !fs.existsSync(file)) return '<missing>';
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  };
  const criteriaFile = process.env.TF_MVP_CRITERIA_FILE || '';
  const acceptanceFile = process.env.TF_MVP_ACCEPTANCE_FILE || '';
  const testCommand = process.env.TF_MVP_TEST_COMMAND || '';
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({
      cycle,
      patch: createHash('sha256').update(stampedPatch).digest('hex'),
      criteria: hashFile(criteriaFile),
      acceptance: hashFile(acceptanceFile),
      testCommand,
      fixSummary,
    }))
    .digest('hex');
  fs.writeFileSync(path.join(dir, 'review-fingerprint.txt'), `${fingerprint}\n`, 'utf8');
  fs.rmSync(current, { recursive: true, force: true });
  console.log(`INCREMENTAL DIFF OK cycle-${cycle}`);
} catch (e) {
  fail(e.message);
}
