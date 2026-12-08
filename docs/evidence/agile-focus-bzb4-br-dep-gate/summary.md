# Focus-run summary: `pi-agile-bzb.4` — br-dependency gate in the agile-solve skill

Issue: `pi-agile-bzb.4` (P2, OPEN at review time) — «agile-solve должен требовать br-зависимости
между листьями». Scope: `skills/agile-solve/SKILL.md` + `tests/skill-dependency-gate.test.mjs`.
Blocking: `-> pi-agile-teu.1` (case-safety canonicalization) — landing-order coordination only,
no file overlap.

Run type: `agile-focus` — retained planner + retained worker sessions, fresh adversarial reviewers
on every pass.

**No commit, no push, and no issue close was performed by this flow.** The change sits in the
working tree of the target repo (`M skills/agile-solve/SKILL.md`, `?? tests/skill-dependency-gate.test.mjs`)
for the operator to integrate after the steps below.

## Approved plan (accepted via plan review, PASS)

Motivation (from the issue body): campaign ReLampa-7oo8 (2026-12-08) started leaves in the order
`.3 -> .2 -> .1` because no br dependencies existed, so `orderLeaves` could not derive the stage
order. The plan turns the manual fix into a documentation gate plus a deterministic contract test.

Acceptance items (read live from `br show pi-agile-bzb.4`, each independently verified by the work
reviewer):

| Item | Requirement |
|---|---|
| 1 | The skill requires explicit br dependencies when one leaf creates a schema/contract, the next uses it, and a third tests it |
| 2 | Before `agile_run action="start"` the skill requires checking that the `leafIds` order derived from br dependencies matches the declared stages S1..Sn; without dependencies the plan is refused with the named diagnostic `missing-br-dependencies` |
| 3 | The skill contains a worked example of `br dep add` and `br show` for three leaves S1/S2/S3 |
| 4 | A deterministic test reads SKILL.md and fails if any of these requirements disappears |
| 5 | `node --test tests/skill-dependency-gate.test.mjs` and `npm run test:unit` green; no changes to the runtime campaign engine |

Doc citations the plan rests on (verified live): `orderLeaves` at `extensions/pi-agile/campaign.ts:39`;
the `blocks` dependency filter at `campaign.ts:223` (loop 221–227), matching `br dep add`'s default
type `blocks` (`br dep add --help`: `<ISSUE> <DEPENDS_ON>`).

## Implemented diff (per the work reviewer's independent inspection)

`git diff --stat` — exactly one file: `skills/agile-solve/SKILL.md | 31 ++++++++++++++++++++++++++`
(31 insertions, 0 deletions), plus the new 44-line test file:

- `skills/agile-solve/SKILL.md` — new section
  `## BR-зависимости между листьями: порядок S1..Sn (до agile_run start)` inserted immediately
  before the unique anchor `## Порядок работы` (was line 154, count 1). It states the dependency
  requirement (acceptance 1), the pre-start `leafIds` vs S1..Sn check with the
  `missing-br-dependencies` diagnostic (acceptance 2), and a fenced worked example pinning
  `br dep add <epic>.2 <epic>.1`, `br dep add <epic>.3 <epic>.2`, `br show <epic>.1/.2/.3`
  (acceptance 3), citing the ReLampa-7oo8 precedent.
- `tests/skill-dependency-gate.test.mjs` — new deterministic contract test, 4 `test()` cases:
  the gate text, the pre-start check + diagnostic, the worked-example literals, and a `\bbd\b`
  guard asserting the file says `br`, never `bd` (owner correction).
- No runtime engine changes: `git diff --stat` over `extensions/ src/ mvp/` is empty;
  `git status --porcelain` shows exactly the two allowlisted paths (acceptance 5, boundary).

## Verification commands and numbers (recomputed by executed commands, not estimated)

| Check | Command / evidence | Result |
|---|---|---|
| Plan-review content check | `node D:/tmp/bzb4-review-check.mjs` | exit 0, **28/28 PASS**; all R1/R2/R3 assertions and the bd-guard match the planned section text; all four go RED when the section is absent (mutation direction proven) |
| No collateral breakage | same script | insertion trips none of the six `STALE_PLANNED` regexes nor the other `agile-loop.test.mjs` SKILL.md assertions (lines 2128–2209 verified); `release-check.test.mjs` uses fixture repos, unaffected |
| Byte hygiene (python) | CRLF / LF / zero-width scan of SKILL.md | **239 CRLF / 0 bare LF / 0 U+200B**; anchor `## Порядок работы` count 1; `\bbd\b` matches **0**; all pinned regexes/literals present |
| Targeted test | `node --test tests/skill-dependency-gate.test.mjs` | exit 0, **4 pass / 0 fail** (96 ms) |
| Mutation proof (independent) | throwaway copy `D:/tmp/bzb4-mutation`, section stripped | exit 1, **1 pass / 3 fail** (tests 1–3 red, bd-guard stays green); mutated copy sha256 prefix `21a0cb72` matches the worker's baseline (`D:/tmp/bzb4-skill-backup.md`) |
| Full gate | `npm run test:unit` | exit 0, **675 tests / 675 pass / 0 fail**; new tests present at TAP 628–631 in `D:/tmp/bzb4-review-unit.log`; glob `tests/!(pi-rpc-*).test.mjs` (package.json:60) includes the new file |
| Working-tree hygiene | `git status --porcelain` after review runs | unchanged: exactly the two allowlisted paths |

## Review verdicts

| Phase | Verdict | Blockers | Minors |
|---|---|---|---|
| plan-review (fresh adversarial) | **PASS** | 0 | 4 |
| work-review (fresh adversarial) | **PASS** | 0 | 3 |

### Minors (none require action; all traceability/coordination only)

Plan review:
1. The plan cited `campaign.ts:218–226` for the dependency filter; the actual filter is at
   `campaign.ts:223` (loop 221–227). `orderLeaves` at `:39` exact; semantics verified by read.
2. Plan section text rendered fences with U+200B prefixes for readability; the worker had to
   insert real triple-backtick fences and verify no zero-width characters leak — verified: 0 U+200B.
3. The mutation proof (step 6) must keep byte-exact CRLF/LF through edit-remove/edit-restore; the
   sha256 compare against `D:/tmp/bzb4-skill-backup.md` is the guard — passed.
4. `pi-agile-teu.1` case-safety prelaunch risk is correctly flagged as landing-order coordination;
   no file overlap, outside this flow's gate.

Work review:
1. Test pins are literal-tied to the section text in SKILL.md; rewording the section requires a
   same-change test update (worker-flagged, accepted risk).
2. `pi-agile-teu.1` still blocks this issue in br (case-safety canonicalization); no file overlap,
   but landing order needs coordination with the epic owner — owner-run/pending, not a blocker
   of this flow.
3. The issue acceptance text uses the old identifier `bd` («явных bd-зависимостей»); the skill and
   tests use the current tool name `br` per the owner correction, pinned by the `\bbd\b` guard
   test (0 matches verified).

## Remaining integration steps

1. **Operator integration (not done by the flow):** targeted `git add` of the two paths
   (Conventional Commits, e.g. `docs: pin br-dependency gate in agile-solve skill + contract test`),
   commit, push, then `br close pi-agile-bzb.4` with a verdict comment citing the numbers above.
2. **Owner-run, pending:** coordinate landing order with `pi-agile-teu.1` (case-safety
   canonicalization may rewrite SKILL.md to lowercase) — no file overlap, but the epic owner
   decides which lands first.