// self-healing-leaf-workspaces Fix 3 (owner decision 2026-12-14): persist the nested flow's
// work-review verdict JSON into the leaf worktree so post-run inspection and the cleanup
// evidence export have a durable trace of the gate outcome. The def binds the same-flow
// reference TF_MVP_VERDICT_JSON={steps.work-review.json} (a declared phase id, never unknown)
// and TF_MVP_WORKTREE_CWD={args.issueCwd}; phase-runner.mjs turns both KEY=VALUE pairs into env.
// Fail-open by contract: a missing or unresolvable binding writes nothing and exits 0 — the
// persistence must never block the flow. The artifact is optional for the cleanup export, so
// no other phase reads it back.
import fs from 'node:fs';
import path from 'node:path';

const worktree = process.env.TF_MVP_WORKTREE_CWD;
const verdict = process.env.TF_MVP_VERDICT_JSON;
if (!worktree || !verdict || !verdict.trim()) {
  console.log('PERSIST VERDICT: no work-review verdict bound; nothing persisted (fail-open)');
  process.exit(0);
}
let parsed;
try { parsed = JSON.parse(verdict); } catch { parsed = undefined; }
if (parsed === undefined || typeof parsed !== 'object' || parsed === null) {
  console.log('PERSIST VERDICT: bound value is not a verdict object; nothing persisted (fail-open)');
  process.exit(0);
}
const target = path.join(worktree, '.taskflow-mvp', 'gate-verdict.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, verdict, 'utf8');
console.log(`PERSIST VERDICT OK ${target}`);