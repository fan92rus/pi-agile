#!/usr/bin/env node
/** Read-only backlog snapshot for the leaf planning phase. */
import fs from 'node:fs';
import path from 'node:path';
// The br read goes through the one boundary (pi-agile-y0x.4): the br binary and its quoting rules
// live inside the boundary, and a read never normalizes -- normalize: false is explicit because
// 'ready' is not in the boundary's read-action set. The success line goes to stderr so the stdout
// contract (one JSON line) is unchanged for healthy runs.
import { runBr } from './lib/br-boundary.mjs';
const repo = process.env.TF_MVP_REPO || process.env.TF_MVP_WORKTREE_CWD || process.cwd();
const worktree = process.env.TF_MVP_WORKTREE_CWD || repo;
const currentId = process.env.TF_MVP_TASK_ID || '';
const result = runBr(['ready', '--json'], { repo, normalize: false, log: (line) => process.stderr.write(`${line}\n`) });
let rows;
try { rows = JSON.parse(result.stdout); } catch { throw new Error('br ready returned invalid JSON'); }
const eligible = (row) => {
  const description = String(row?.description || '');
  // Files:/Файлы: is optional; a leaf with only Acceptance: is eligible and the planner derives
  // its file set from the issue and the call graph.
  return row?.id && row.id !== currentId && row.status !== 'closed'
    && description.includes('Acceptance:');
};
const backlog = (Array.isArray(rows) ? rows : []).filter(eligible).map((row) => ({
  id: String(row.id),
  title: String(row.title || ''),
  description: String(row.description || ''),
}));
const dir = path.join(worktree, '.taskflow-mvp');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'planning-context.json'), `${JSON.stringify({
  currentTaskId: currentId,
  generatedAt: new Date().toISOString(),
  backlog,
}, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify({ count: backlog.length, currentTaskId: currentId })}\n`);
