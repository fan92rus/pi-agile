import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const fail = (m) => { console.error(m); process.exit(1); };
const cwd = process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const dir = path.join(cwd, '.taskflow-mvp');
const baseFile = path.join(dir, 'base-sha.txt');
if (!fs.existsSync(baseFile)) fail('base SHA file missing');
const base = fs.readFileSync(baseFile, 'utf8').trim();
const result = spawnSync('git', ['diff', base, '--', '.'], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
if (result.error || result.status !== 0) fail(`git diff failed: ${result.stderr || result.error?.message}`);
// No Files:/filesHint fence exists any more (pi-agile-ex4o): every untracked file outside the
// bookkeeping paths joins the leaf diff.
const inScope = () => true;
const untrackedResult = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '--', '.'], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
if (untrackedResult.error || untrackedResult.status !== 0) fail(`git ls-files failed: ${untrackedResult.stderr || untrackedResult.error?.message}`);
let patch = result.stdout;
for (const raw of untrackedResult.stdout.split(/\r?\n/).filter(Boolean)) {
  const file = raw.replaceAll('\\', '/');
  if (file.startsWith('.beads/') || file.startsWith('.taskflow-mvp/')) continue;
  const addition = spawnSync('git', ['diff', '--no-index', '--binary', '--', '/dev/null', file], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (addition.error || ![0, 1].includes(addition.status)) fail(`git diff for untracked ${file} failed: ${addition.stderr || addition.error?.message}`);
  patch += addition.stdout;
}
const digest = (v) => createHash('sha256').update(v).digest('hex');
const diffHash = digest(patch);
const criteriaFile = process.env.TF_MVP_CRITERIA_FILE;
if (!criteriaFile || !fs.existsSync(criteriaFile)) fail('criteria file missing');
const criteriaHash = digest(fs.readFileSync(criteriaFile));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'diff.patch'), patch, 'utf8');
fs.writeFileSync(path.join(dir, 'diff-sha256.txt'), `${diffHash}\n`, 'utf8');
fs.writeFileSync(path.join(dir, 'criteria-sha256.txt'), `${criteriaHash}\n`, 'utf8');
fs.writeFileSync(path.join(dir, 'review-fingerprint.txt'), `${diffHash}${criteriaHash}\n`, 'utf8');
const reviewed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', shell: false, windowsHide: true });
if (reviewed.error || reviewed.status !== 0) fail(`git rev-parse failed: ${reviewed.stderr || reviewed.error?.message}`);
fs.writeFileSync(path.join(dir, 'reviewed-sha.txt'), `${reviewed.stdout.trim()}\n`, 'utf8');
console.log('DIFF OK');
