# Tasks

## Precondition (owner-run, before work-author)

- Pre-existing red, verified this round: `npm run test:unit` exits 1 (793 tests, 792 pass, 1 fail: `tests/vendor-taskflow.test.mjs` "--check fails loudly when vendor/ is stale, and passes on the committed tarballs") because `vendor/*.tgz` is stale versus the fork at `D:/Documents/Repositories/taskflow`. Owner-run fix, exact command from the worktree root: `node scripts/vendor-taskflow.mjs` (npm alias: `npm run vendor`); if it refuses because the fork's dist was not rebuilt, rebuild the fork dist first (AGENTS.md: "npm run vendor itself refuses a fork whose dist was not rebuilt"). Then re-run the gate and confirm exit 0 BEFORE work-author starts. This is a plain bullet, not a tracked task; it is not in the worker field and the planner does not run it.

## 1. Artifact

- [ ] 1.1 Create `docs/smoke-demo.md` containing exactly the contract line `This file is a demo artifact of the campaign smoke run (task 6.3).` plus one trailing newline (67-byte file); verify from the worktree root with the targeted check `node -e "const fs=require('node:fs');const t=fs.readFileSync('docs/smoke-demo.md','utf8');const e='This file is a demo artifact of the campaign smoke run (task 6.3).\n';if(t!==e){console.error('MISMATCH');process.exit(1)}console.log('OK')"` and confirm it exits 0.

## 2. Gates

- [ ] 2.1 Run the full unit gate `npm run test:unit` (explicit timeout, 300s) from the worktree root; verify exit 0 — regression-only, the leaf adds no test-visible behavior (`grep -rn smoke-demo tests/` → 0 matches).

## Workflow follow-up

- Engine-owned (not flow actions, per owner decision "no commit, push or close"): the leaf merges via `focus-merge`; evidence for task 6.3: leaf result `status: merged` and the leaf merge commit in git log.
- Orchestrator-owned: close the br issue with a comment — `br close pi-agile-0y1w.1 --comment "<verdict summary: file created, targeted check green, unit gate green, merged>"`; verify with `br show pi-agile-0y1w.1` showing status closed.
- Archive this change after the planner+reviewer agreement is recorded (owner decision: that agreement is authoritative; no human approval phase; six phases preserved).