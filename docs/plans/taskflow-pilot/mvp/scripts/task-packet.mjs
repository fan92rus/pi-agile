import fs from 'node:fs';
import path from 'node:path';
// The br read goes through the one boundary (pi-agile-y0x.4): the br binary and its quoting rules
// live inside the boundary; a read never normalizes. The success line goes to stderr so the
// stdout contract (TASK PACKET OK) is unchanged for healthy runs.
import { runBr } from './lib/br-boundary.mjs';
const fail = (m) => { console.error(m); process.exit(1); };
const { TF_MVP_REPO: repo, TF_MVP_WORKTREE_CWD: cwd, TF_MVP_TASK_ID: taskId, TF_MVP_ACCEPTANCE_FILE: acceptance } = process.env;
if (![repo, cwd, taskId, acceptance].every(Boolean)) fail('Missing required TF_MVP_* environment variable');
let result;
try {
  result = runBr(['show', taskId, '--json'], { repo, normalize: false, log: (line) => process.stderr.write(`${line}\n`) });
} catch (error) {
  fail(error.message);
}
let task;
try { task = JSON.parse(result.stdout); } catch { fail('br show returned invalid JSON'); }
const dir = path.join(cwd, '.taskflow-mvp');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'task.json'), `${JSON.stringify(task, null, 2)}\n`, 'utf8');
fs.copyFileSync(acceptance, path.join(dir, 'acceptance.txt'));
console.log('TASK PACKET OK');
