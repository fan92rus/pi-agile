# Focus run summary: `pi-agile-hspo` (round 2)

Issue: `pi-agile-hspo` — document the isolated-worktree launch recipe for the `agile-focus` flow.
The br issue was closed 2026-12-10; this round is parent-session bookkeeping (documenting the
portable-def state after the taskflow fixes landed).

**The flow performed NO commit, NO push, NO `br close`, and NO human approval.** Those steps
belong to the parent/orchestrator and the owner — see "Remaining owner steps" below.

## Accepted plan and OpenSpec change

- OpenSpec slug: `agile-focus-worktree-docs`
- Change directory: `openspec/changes/agile-focus-worktree-docs/` — `proposal.md`, `design.md`,
  `tasks.md`, `specs/worktree-launch-recipe/spec.md`
- Planner/reviewer agreement: **valid** — `verdict: pass`, `blockers: []`, slug
  `agile-focus-worktree-docs`, spec files: `design.md`, `proposal.md`,
  `specs/worktree-launch-recipe/spec.md`, `tasks.md`. No pre-existing work-blockers
  (`ctx_read` null, `work.json` absent).

Strict-validation results — run independently in BOTH reviews, both green:

- Plan review: `openspec validate --all --strict --no-interactive --json` → `exit 0`,
  **7/7 valid, 0 failed**, includes `agile-focus-worktree-docs`.
- Work review: same command → `exit 0`, **7/7 valid, 0 invalid**, `agile-focus-worktree-docs`
  `valid=true`.
- `openspec status --change agile-focus-worktree-docs --json` → `isPlanningComplete=true`,
  all 4 artifacts `done` (plan review).
- `openspec instructions apply --change agile-focus-worktree-docs --json` → 7 tasks mapped,
  every task has worker evidence (work review); no uncovered task.

## Taskflow save/verify results

The worker did **not** run the taskflow tool's save/verify calls (tool not loaded in its session) —
a reported deviation, not faked. The work review compensated independently:

- Saved user-scope def (`~/.pi/agent/taskflows/agile-focus-worktree.json`) vs builder output
  rebuilt from the main-repo checkout (with `mergeModel=vllm-router/qwen4-35b-a3b`, `push=true`):
  **0 differing key paths** — equivalence proven by the review's own run.
- `verifyTaskflow(saved)` → `ok=true`, `issues=[]`; strict validate residual `[]` (only the
  `[effects]` advisory, matching the contract-test filter); `TASKFLOW_VERIFY ok=true` ×2 in the
  contract gate log.
- Saved def declares `repoCwd`/`worktreeCwd` with `type: "path"` (portable-def property present);
  `meta.json` states portable 9-phase def, retry allowed with path cwd.
- Informational: repo `agile-focus.json` vs user-store copy differ textually only (formatting:
  `5.0` vs `5`, array wrapping) — semantically identical, 0 deep-equal diffs. Byte equality of the
  installed copy is deliberately left to `release.ps1` layer 4.

## Implemented diff

Working tree — exactly 5 paths (`git status --porcelain`), all in scope:

- `docs/plans/taskflow-pilot/agile-focus-worktree.md` — **11 insertions, 23 deletions**
  (confirmed via `git diff --stat`). Step 1 replaces the literal-cwd paragraph wholesale; the
  portable-def doc pins `type: "path"` cwd, cites `taskflow-tc8` / `taskflow-3ad` / `taskflow-r0p`,
  keeps `onBlock: "retry"`, `TF_MVP_PUSH=0/1`, `TF_MVP_KEEP_WORKTREE=1`, the 9-phase chain string and
  one 11-key arg-list block.
- 4 change artifacts under `openspec/changes/agile-focus-worktree-docs/` (all 4 present in the
  agreement's specFiles).

No test, builder, flow-JSON or fork file modified; `docs/CAMPAIGN.md` untouched (its item 6, lines
42–48, already cites the tc8/3ad fixes from `3d19ae4`/`757d622`/`6a631e9`). Staged diff empty;
HEAD = `3d19ae4` on both main and worktree branches. Builder `.ts` differs between checkouts only
by EOL (identical modulo CRLF, both clean at `3d19ae4`); `docs/plans/taskflow-pilot/agile-focus-worktree.ts:112`
carries `onBlock: "retry"` on the merge-agent whose cwd is `{args.worktreeCwd}` — retry/path-cwd
coexistence verified real in source; only `mergeModel` (.ts:99) and `push` (.ts:148) bake from input.

## Verification commands and pass/fail numbers

| Command | Result |
|---|---|
| `node --test tests/agile-focus-worktree-contract.test.mjs` | `exit 0`, **13 tests / 13 pass / 0 fail** (both reviews, independent) |
| `node --test tests/agile-focus-worktree-docs.test.mjs` | `exit 0`, **6 tests / 6 pass / 0 fail** (both reviews; pins chain string + 11-key arg block) |
| `openspec validate --all --strict --no-interactive --json` | `exit 0`, **7/7 valid, 0 failed** (both reviews, independent) |
| `openspec status --change agile-focus-worktree-docs --json` | `isPlanningComplete=true`, 4/4 artifacts `done` |
| `openspec instructions apply --change agile-focus-worktree-docs --json` | 7/7 tasks mapped to worker evidence |
| Saved-vs-builder deep compare + `verifyTaskflow` + strict validate | 0 differing key paths; `ok=true, issues=[]`; residual `[]` |
| `git status --porcelain` | exactly 5 paths (1 doc + 4 change artifacts), nothing else |
| Token greps on the target doc | presence: `args.repoCwd`=1, `args.worktreeCwd`=1, `type: "path"`=1, `taskflow-tc8`=1, `taskflow-3ad`=1, `taskflow-r0p`=1, `3d19ae4`=1, `onBlock: "retry"`=1, `relative-path`=1, `433`=1, `models.json`=1, `vllm-router/qwen4-35b-a3b`=1, `TF_MVP_PUSH=0`=2, `TF_MVP_PUSH=1`=2, `TF_MVP_KEEP_WORKTREE=1`=1, `60000`=1; **all absence tokens = 0**: `blocked-on-taskflow-r0p`, `pi-agile-2nqh`, `D:/tmp`, `Literal-cwd`, `only valid form`, `must be declared with type`, `action:"list"`, `.bak`, `atomic rename`, `interim re-save` |

Commits and fork state verified by both reviews: `3d19ae4` (retires `scripts/regen-worktree-flow.mjs`,
rewrites CAMPAIGN.md item 6), `757d622` (builder onto `type: "path"` cwd), `6a631e9` (vendor repack);
fork issues `taskflow-r0p` (closed 2026-12-10), `taskflow-tc8`/`taskflow-3ad` (closed 2026-12-11);
vendored tarball extracted — `dist/schema.js` carries both fixes.

## Review verdicts

### Plan review: PASS

`verdict: pass`, `blockers: []`. Minors (all non-blocking):

- Proposal/design attribute the vendored repack to "commit 6a631e9 from fork dist 857c11a", but
  `6a631e9`'s own message says "from fork 2bb8ed9"; the 3ad fix entered via `757d622`'s repack.
  The substantive claim holds — the vendored tarball was extracted and verified to carry BOTH
  fixes. Motivation prose only.
- `design.md` Context says the target doc is "123 lines"; `wc -l` measures 146. Cosmetic.
- Plan claims "docs test gained a 6th pin in 3d19ae4" — the file already had 6 tests at
  `3d19ae4^`; that commit replaced the regen-precondition pin with the portable-def pin.
  Baseline 6/6 unaffected.
- Absence tokens `only valid form` and the full error string wrap across lines in the current
  document, so single-line grep cannot observe them today; step 1 replaces the paragraph
  wholesale so they vanish anyway, but `pi-agile-2nqh` is a more robust absence token.
- br issue `pi-agile-hspo` is already CLOSED (2026-12-10); the plan uses it only for the Files pin
  (verified verbatim). Parent-session bookkeeping only.

### Work review: PASS

`verdict: pass`, `blockers: []`. Independently reran tests, strict validation, apply mapping,
scope checks, token greps, builder source check, saved-vs-source compare, `verifyTaskflow`, and
commit/fork verification. Minors:

- Worker deviation (reported, not faked): taskflow save/verify not run in the worker session
  (tool not loaded); compensated by the review's own run — see "Taskflow save/verify" above.
- Repo vs user-store `agile-focus.json` differ in formatting only; informational.
- Carried plan minor: `design.md` "123 lines" vs measured 146 — cosmetic, planner-owned file.

## Remaining owner steps

1. Review the diff and change directory (5 working-tree paths).
2. Commit the planned files with a conventional commit message.
3. Push (`git pull --rebase` → `br sync --flush-only` → commit `.beads/` → `git push`).
4. Release sync per `docs/RELEASE.md` (`.\release.ps1` check-only, then `-Sync` if needed;
   byte equality of the installed taskflow copy is layer 4's job).
5. Bookkeeping for the already-closed `pi-agile-hspo` (parent-session only).

**Restated explicitly:** the flow itself performed **no commit, no push, no `br close`, and no
human approval**. The parent/orchestrator handles all of those.