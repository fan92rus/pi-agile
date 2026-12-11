# Tasks

## 1. Artifact

- [ ] 1.1 Create `docs/direct-launch-smoke.md` containing exactly one non-empty line describing this smoke run (suggested line: `This file is the smoke artifact of the direct-launch run (br pi-agile-wxym).`); verify from the worktree root with the targeted check `test -f docs/direct-launch-smoke.md && [ "$(awk 'NF{c++} END{print c+0}' docs/direct-launch-smoke.md)" -eq 1 ] && echo OK` and confirm it prints `OK` with exit 0.

## 2. Gates

- [ ] 2.1 Run the full unit gate `npm run test:unit` (explicit timeout 600 s) from the worktree root; verify exit 0 (verified green this planning session: 793/793 pass, ~212 s) — regression-only, the leaf adds no test-visible behavior (`grep -rln direct-launch-smoke tests/` → 0 matches).

## Workflow follow-up

- Engine-owned (not a flow action, per owner decision "no commit, push or close"): the leaf merges via `focus-merge`; verify post-merge acceptance on the trunk with `git cat-file -e main:docs/direct-launch-smoke.md && [ "$(git show main:docs/direct-launch-smoke.md | awk 'NF{c++} END{print c+0}')" -eq 1 ] && echo OK` and confirm `OK`. (Task acceptance text says "master"; this repository's trunk is `main` — no `master` branch exists.)
- Orchestrator-owned: close the br leaf with a verdict comment (file created, targeted check green, unit gate green, merged); verify with `br show <leaf-id>`.
- Archive this change after the planner+reviewer agreement is recorded (owner decision: that agreement is authoritative; no human approval phase; six phases preserved).