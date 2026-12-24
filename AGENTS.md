# Agent Instructions

This project uses **br (beads_rust)** for issue tracking. Run `br prime` for full workflow context.

## Quick Reference

```bash
br ready              # Find available work
br show <id>          # View issue details
br update <id> --claim  # Claim work atomically
br close <id>         # Complete work
br sync --flush-only  # Flush issue data before committing
```

## Default launch model (agile_run)

Launch every `agile_run` campaign with **`vllm-router/qwen4-35b-a3b:xhigh`** for both
`workModels` and `reviewerModel` unless explicitly told otherwise. Pass it explicitly:
the built-in code default (`openai-codex/gpt-6-luna`, extensions/pi-agile/campaign.ts)
is NOT in this machine's `subagents.modelScope.allow`, so an omitted model fails the leaf
at launch with «Subagent exited successfully without a final output». The `:xhigh`
thinking suffix is accepted — model-check strips it for registry matching and keeps it
for `pi --model` (extensions/pi-agile/model-check.ts).

**Concurrency on this model:** up to **6 live agents at once** on `vllm-router/qwen4-35b-a3b:xhigh`
(workers + reviewers together). This overrides the global 2-per-model cap for this model only —
a full fan-out of a campaign (workers and their reviewers) may run concurrently.

**gpt-* models are banned in every delegation (owner 2026-12-16, re-confirmed after an incident):**
a taskflow `reviewer` role resolved to `gpt-6.2-sol` by default and ran a review before the ban was
caught. Any delegation — taskflow agent/role defaults, modelRoles, campaign work/review models —
that resolves to a `gpt-*` model must be stopped (kill the run tree) and relaunched with an
explicit `model: vllm-router/qwen4-35b-a3b`. Never rely on agent defaults or role resolution for
model choice; check what the child actually ran on and stop it when it is gpt.

**Simple taskflow launches:** a simple one-off flow runs with an inline `define` — no flow-file
save (`action=save`) and no separate `verify` pass; those extra round-trips are for reusable or
multi-phase flows only. Do not pay validation requests for single-shot launches.

## Tool enablement: new agile_* tools are NOT auto-enabled

A tool a new pi-agile version registers (e.g. `agile_focus`, landed 2026-12-18, incident
2026-12-19) does not appear in the next session by itself. The persistent tool state falls back to
the global allowlist `~/.pi/agent/tools-config.json` (pi-extension-manager `lib-tool-menu`), and
that fallback path is STRICT: a tool absent from the saved list is disabled. The manager's
session-entry merge path does enable genuinely new tools, but the global-config fallback does not —
that gap is what silently disabled `agile_focus` while its four siblings worked.

**Symptom:** extension loads, sibling tools (`agile_run`, `agile_taskflow`, `agile_campaigns`,
`agile_status`) work, the new tool is missing from the session's tool list.

**Fix (one call, no code):** `pi_extension_manager({ action: "enable", target: "tool", name:
"<tool>" })` — applies instantly, appends the name to `tools-config.json`, no reload needed.

**Rule:** after any release that adds a tool to `extensions/pi-agile/index.ts`, check the next
session's tool list (or run the enable call once). No globs/regex exist for this state — only exact
tool names (the CLI `--tools 'pattern*'` wildcard is per-invocation only and does not persist).
Details: `docs/CAMPAIGN.md` "Before the launch" item 8 and `skills/agile-solve/SKILL.md` rule 5.

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**
```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**
- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->
## Beads Issue Tracker

This project uses **br (beads_rust)** for issue tracking. Run `br prime` to see full workflow context and commands.

> Note: be mindful of `.beads` state and coordinate issue-database changes with the campaign owner.

### Quick Reference

```bash
br ready              # Find available work
br show <id>          # View issue details
br update <id> --claim  # Claim work
br close <id>         # Complete work
```

### Rules

- Use `br` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `br prime` for detailed command reference and session close protocol
- Use `br remember` for persistent knowledge — do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   br sync --flush-only
   git add .beads/
   git commit -m "chore: sync beads data"
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->

## Release and the two repositories

This project ships with a **Taskflow fork** (`D:\Documents\Repositories\taskflow`). pi-agile imports
`pi-taskflow/host` from its own `node_modules`, which is filled from committed tarballs in
`vendor/`. Details: `docs/WORKSPACE.md` (who owns which copy) and `docs/RELEASE.md` (the protocol).

```powershell
.\release.ps1                    # check only: tree, static, tests, copies, package, live RPC, integrity
.\release.ps1 -Sync              # repair the live Pi install + skill copy + managed assets, then re-check
.\release.ps1 -Release 0.2.11    # strict check of a release at that version (never with -SkipTests)
npm run vendor                   # re-pack the fork into vendor/ (REQUIRED after any fork change)
npm test                         # the whole suite; --test-concurrency=4 is deliberate, see below
npm run test:serial              # the same suite, one worker — what the release gate runs
npm run test:gate                # change-based selection of the gate set — the leaf and merge gate
npm run test:integration         # the RPC/live-campaign tests, serial, once at the end
npm run mutation                 # Stryker on mvp/scripts/lib (break threshold 80)
```

### Campaign pipeline: what each layer proves

The leaf pipeline is only as trustworthy as its failure signal, so the layers are split by what they
can prove reliably rather than by what sounds thorough:

| Layer | Runs | Proves |
|---|---|---|
| leaf `gates` | `npm run test:gate` | the change itself, on the leaf's own tree |
| `merge` | `npm run test:gate` again | the same on the merged tree, before the commit lands |
| `campaign-integration` | `npm run test:integration` | the merged result against real `pi` processes. A red (or unbound) integration marks the campaign non-merged and `campaign-report` exits 1 with a `warning` — the merges stay landed, but the run is reported failed rather than green over a red suite (`campaign/report.mjs:108`). The suite is load-sensitive: `tests/pi-rpc-*` spawns real `pi` processes, so re-run a red RPC test standalone before treating it as a defect |
| `campaign-end-gate` (opt-in) | phase script `campaign/end-gate.mjs` spawns the repo wrapper with `--end-gate` (full gate set) | once per campaign on the merged tree; **off by default**, on with the `agile_run` option `endGate: true`; enable when the leaf gate is change-based or leaves are not sequentially full-gated (docs/CAMPAIGN.md item 3); epic mode runs it concurrently with `campaign-integration` |
| `release.ps1` layer 3 | `npm run test:serial` | everything, on the operator's machine |

`tests/pi-rpc-*` spawn real `pi` processes and live campaigns. Measured 2026-12-01: inside a leaf gate
they failed with a model fallback (`No API key found for openai-codex`) and with a nested fixture
leaf reporting `status: missing`, while each test passes standalone — three leaves and one merge gate
died on that, which teaches the operator to ignore red. They belong to integration, not to every leaf.

The leaf and merge gates also run the suite with an operator's environment: `TF_MVP_*`,
`TASKFLOW_*` and `PI_TASKFLOW_*` are stripped (`mvp/scripts/lib/suite-env.mjs`), keeping only the
suite-lock handshake, because a suite that spawns its own campaign must not inherit its parent's
identity. `tests/gates-env.test.mjs` pins that; mutation-proof in a throwaway copy.

Rules for the pipeline's own logic (`mvp/scripts/lib/*`):

- **One rule, one module.** `change-set.mjs` answers "which files may this leaf change" for both the
gate and the merge; `test-command.mjs` is the only command parser; `cycle-contract.mjs` owns the
cycle JSON. They were four hand-copied regexes and loops that had already drifted apart.
- **Property tests state the rule** (`tests/mvp-lib.pbt.test.mjs`, fast-check): a change set is a
partition, a parsed command never loses a token, the suite env never leaks a leaf's variables, the
cycle contract is total. Examples pin today's bug; properties pin the rule.
- **`npm run mutation` must stay green.** Stryker scored the first version of those properties at
**51%**; the weak spots were the failure messages and the boundary conditions. Tightening them took it
to **91%**, and the score is a gate (break 80) so a new vacuous property is visible immediately.

`npm run mutation:scanner` scopes Stryker to the tokenizer's regex-context and delimiter-decision
ranges in `import-specifiers.mjs`, excluding character scanning, string/template parsing, and
unrelated token construction. Those areas generated hundreds of low-signal mutants and made an
unscoped run take more than 25 minutes. The focused run scored **53.40%** (55 killed, 48 survived,
0 timeouts) in **18 seconds**; use this score as evidence for those decision ranges only.

Rules that keep the machine honest:

- **Change the fork → rebuild → `npm run vendor` → `npm install`.** A stale `vendor/` is a red gate,
  and `npm run vendor` itself refuses a fork whose `dist` was not rebuilt.
- **Never hand-edit derived copies** (`~/.pi/agent/git/...`, `~/.agents/skills/agile-solve`,
  `.pi/taskflows/tf`). Fix the source, then `-Sync`.
- **Never add `npm:pi-taskflow` back** to Pi's `settings.json`: the registry `1.0.0` has no
  `launch()`, and a second taskflow package only adds a `Tool "taskflow" conflicts with …`
  diagnostic — which definition then wins follows load order, not your intent.
- **Push the fork to `fork`**, never to `origin` (that is upstream `heggria/taskflow`).
- Commit `vendor/*.tgz` (~1.2 MB): a fresh clone must install without the fork being present.

Rules for anyone changing the gate itself (`scripts/release-lib.mjs`, `scripts/release-check.mjs`):

- **A layer that did not run must print `[SKIP]`, never `[ OK ]`** — and the summary counts it apart.
  A gate that greens an unchecked layer is worse than no gate; this was a real reviewer blocker.
- **Prove a gate change by mutation, not by a green suite.** Break the check in a throwaway copy and
  require a named test to go red. This is not ceremony: removing the skill-copy comparison once left
  the whole suite green, because the test's assertion also matched a different drift in the fixture.
- **Layer 4 compares by content, never by mtime**, and tolerates EOL-only differences; `package.json`
  is compared as key-sorted JSON because `pnpm` rewrites `workspace:*` with varying key order.
- `npm test` runs with `--test-concurrency=4` on purpose: the RPC suites spawn real `pi` processes and
  starve each other at the default one-per-CPU concurrency, failing intermittently. **The release gate
  layer 3 therefore runs `npm run test:serial`**: at concurrency 4 the same suites still collided under a
  full-suite load (RPC campaign launch once, the supervisor bridge once — each green standalone), and a
  gate that reds for scheduling reasons trains the operator to ignore it.
