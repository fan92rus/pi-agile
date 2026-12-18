# Tasks

## Increment 1 — selector library

- [ ] 1.1 Port the validated spike selector to `tests/gate-select.mjs`: four edge classes, reverse BFS, gate-scope intersection via `tests/blocks.mjs` gateFiles() (do NOT port the spike's `GATE` export — its `/^release-check/` regex never matches `tests/`-prefixed paths), per-test reasons map, fail-open list including `scripts/run-gate.mjs` and `tests/gate-select.mjs`.
- [ ] 1.2 Add `tests/gate-select.test.mjs`: shape pins (beads=0, docs, extension, mechanism-merge, flow-def, single test file), fail-open pins (package.json, wrapper, library), intersection pin (release-check excluded on the launch shape), runPhase-context rule pin (bare `merge` git-subcommand literal does not select), relative-literal rule pin (new URL import), zero-coverage list pin, empty-selection contract (no spawn, exit 0) at library level.

## Increment 2 — wrapper CLI

- [ ] 2.1 Add `scripts/run-gate.mjs`: base resolution — `TF_MVP_BASE_SHA` if set (today nothing sets it; documented), else the merge-target ref when resolvable (epic leaves merge onto the epic branch: resolve from `TF_MVP_MERGE_REPO` branch when present), else `git merge-base HEAD origin/main` (over-selects on epic leaves: safe direction), else full suite; change set = diff + porcelain + untracked; audit line with mode/reason/trigger files/skip size/**wall**; empty selection → skip spawn, exit 0; `--shadow` mode: run the full suite, compute the selection, record failures outside the selection to the change artifacts' shadow log, exit with the full gate's code; spawn `node --test --test-concurrency=6` over the selection with suite-env stripping; propagate exit code.
- [ ] 2.2 Add `package.json` script `test:gate`; verify on a clean tree `npm run test:gate` runs the full gate file set and exits 0, on a docs-only change runs the small selection, on a beads-only change skips the spawn and exits 0, on a package.json change reports mode full.

## Increment 3 — drift guard + shadow + wiring

- [ ] 3.1 Drift guard coverage test (requirement above) green.
- [ ] 3.2 Shadow cycle: campaign testCommand = `npm run test:gate -- --shadow` (full suite per round, same cost as today) for one campaign cycle; misses recorded to the change artifacts; zero misses → switch the campaign leaf testCommand guidance in `docs/CAMPAIGN.md` (launch guidance lines) and the AGENTS.md pipeline table to `npm run test:gate`; state that green shadow rounds record nothing (misses observable only on red rounds).
- [ ] 3.3 Re-run replay-5 with the fixed TAP parser (Windows backslash normalization, as in the mutation harness) and the final proto; record results in the change evidence (the previous replay miss computation was vacuous: the parser returned empty failure sets); close the epic.

## Deferred (separate changes, owner 2026-12-18)

- Split gate tests into tiers (fast / slow subprocess cluster) to push code-edit iterations below ~50s (`pi-agile-jtcs`).
- Restore a real post-merge gate if the owner wants a merge safety net stronger than next-leaf selection + integration + release.