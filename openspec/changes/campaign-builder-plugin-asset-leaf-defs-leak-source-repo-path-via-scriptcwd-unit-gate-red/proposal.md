# Proposal

## Why

The campaign-builder unit test asserts that the argument defaults baked into plugin-asset leaf defs
carry no hardcoded source-repo-root path, exempting only the plugin-derived `flowSource`. Commit
e32ddcb (2026-12-17) began baking a second plugin-derived path — `scriptCwd`, the flow-owning repo
root that external-repo campaigns require (D1) — into every leaf def's argument defaults, but did
not update the assertion. When the suite runs from a checkout whose root is the hardcoded
`D:/Documents/Repositories/pi-agile` (the main repo / the full-gate run), the `scriptCwd` default
matches the leak regex and `npm run test:unit` goes red, blocking the leaf and merge gates.

`scriptCwd` = source-repo-root is intended, not a leak: it is documented at
`extensions/pi-agile/campaign.ts:55-58`, baked at `:316`, and pinned by
`tests/external-repo-script-resolution.test.mjs` and `tests/agile-focus-openspec.test.mjs:103-108`
(the base flow declares `scriptCwd` required with no default so an omission fails validation rather
than baking a machine path; the campaign bake supplies the install root). The assertion regex is
therefore too broad: it was written 2026-12-01 (fabba85), before `scriptCwd` existed, and strips
only `flowSource`.

## What Changes

- Correct the campaign-builder leaf-def leak check in `tests/campaign-builder.test.mjs`
  (:255-263) so the plugin-derived `scriptCwd` default is exempted exactly as `flowSource` is —
  value-exactly, removing only the complete bare-repo-root default, not the repo root as a prefix
  of other values.
- Keep the check's teeth: it still rejects any other argument default containing the source repo
  root (bare or with a path suffix) or a legacy `tf-leaf-mvp` workspace temp path. A counterexample
  proving this is added to the test (or a runnable repro is documented in the report).
- No product-code change. `extensions/pi-agile/campaign.ts` keeps baking `scriptCwd` =
  flow-owning repo root (the D1 external-repo contract); the fix is test-only.

## Capabilities

### New Capabilities
- `test-suite-hygiene`: contract that this repo's own test gate proves what it claims. Here: the
  campaign-builder leak check distinguishes plugin-derived absolute-path defaults (`flowSource`,
  `scriptCwd`) from real source-repo-root leaks, and is not satisfied by deleting or gutting the
  check. (The capability is also introduced by the in-flight change `test-hygiene-spawngit-pbt-gates`;
  this change adds a distinct requirement to the same capability, so the two accumulate.)

### Modified Capabilities

(none — no requirement in `openspec/specs/` changes; the `scriptCwd` contract itself is owned by the
in-flight D1 change and is not restated here.)

## Impact

- `tests/campaign-builder.test.mjs` — the leaf-defs leak assertion at :255-263 (and a counterexample).
- Unblocks `npm run test:unit` (the leaf + merge gate) when run from the main-repo checkout.
- No runtime/product behavior change; no dependency or API change.