// Campaign-start gate: the repository must declare its dependency setup in .taskflow/setup.sh.
// Fail closed with a pointer to the skill when it is absent, before any leaf/plan work begins.
import fs from 'node:fs';
import path from 'node:path';

const repo = process.argv[2];
if (!repo) { console.error('usage: repo-setup-check.mjs <repo>'); process.exit(2); }
const setup = path.join(repo, '.taskflow', 'setup.sh');
if (!fs.existsSync(setup)) {
  console.error(`repo-setup-check FAIL: missing .taskflow/setup.sh in ${repo}. The repo must declare its dependency-setup command there (run it inside each leaf worktree; use the package manager's global cache to avoid per-task installs). See skills/agile-solve/SKILL.md — "Настройка зависимостей репо (.taskflow/setup.sh)".`);
  process.exit(1);
}
console.log('repo-setup-check ok: .taskflow/setup.sh present');