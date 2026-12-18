# Tasks

## Increment 1 — selector library

- [ ] 1.1 Port the validated spike selector to `tests/gate-select.mjs`: four edge classes, reverse BFS, gate-scope intersection via `tests/blocks.mjs`, per-test reasons map, fail-open list.
- [ ] 1.2 Add `tests/gate-select.test.mjs`: shape pins (beads=0, docs, extension, mechanism-merge, flow-def, single test file), fail-open pins, gate-scope intersection pin, runPhase-context rule pin (bare `merge` string does not select), relative-literal rule pin, zero-coverage list pin.

## Increment 2 — wrapper CLI

- [ ] 2.1 Add `scripts/run-gate.mjs`: base resolution (`TF_MVP_BASE_SHA` → `git merge-base HEAD origin/main` → full), change set (diff + porcelain + untracked), audit line (mode/reason/triggers/skip size), spawn `node --test --test-concurrency=6` over the selection with suite-env stripping, propagate exit code.
- [ ] 2.2 Add `package.json` script `test:gate`; verify `npm run test:gate` on a clean tree equals the full gate and on a docs-only change runs the small selection.

## Increment 3 — drift guard + shadow + wiring

- [ ] 3.1 Drift guard coverage test (requirement above) green.
- [ ] 3.2 Shadow period: one campaign cycle runs wrapper alongside `npm run test:unit`; record misses (failure outside selection) to the change evidence; zero misses → switch campaign leaf testCommand to `test:gate`.
- [ ] 3.3 Record the switch and remaining numbers in the change artifacts; close br epic.

## Deferred (separate change, owner 2026-12-18)

- Split gate tests into tiers (fast / slow subprocess cluster) to push code-edit iterations below ~50s; not part of this change.