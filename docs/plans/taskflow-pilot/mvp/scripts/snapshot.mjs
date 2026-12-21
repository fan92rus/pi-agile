import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const fail = (m) => { console.error(`SNAPSHOT FAIL: ${m}`); process.exit(1); };
// The snapshot set is the worktree's actual changes (modified + untracked), not a
// declared filesHint list (removed, pi-agile-gnvm): a declared set silently missed
// undeclared work and snapshotted files that never changed.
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
  if (!/^\d+$/.test(cycle)) throw new Error('TF_MVP_CYCLE must be digits');
  const dir = path.join(cwd, '.taskflow-mvp', 'snapshots', `cycle-${cycle}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const rel of changedFiles(cwd)) {
    const src = path.join(cwd, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    files.push(rel);
  }
  const runId = String(process.env.TF_MVP_RUN_ID || '');
  const state = {
    ...(/^[A-Za-z0-9._-]+$/.test(runId) ? { runId } : {}),
    cycle,
    files,
    sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
  };
  fs.writeFileSync(path.join(dir, 'snapshot-state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  console.log(`SNAPSHOT OK cycle-${cycle}`);
} catch (e) {
  fail(e.message);
}
