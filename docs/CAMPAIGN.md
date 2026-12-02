# Campaign runbook

How to run a bd campaign with `agile_run` and what must be true before you do. Measurements in this
file come from this repository's own campaigns (2026-12-01/02), not from estimates.

## Before the launch

1. **A bd epic with open leaves**, each leaf carrying `Файлы:`/`Files:` and `Acceptance:`. A leaf
   without a Files line is ineligible — the gate enforces that allowlist, so an under-scoped Files
   line is not a warning, it is a leaf that cannot add the test its acceptance requires.
2. **A gate command that is fast and deterministic.** For this repo: `npm run test:unit`.
   `tests/pi-rpc-*` spawn real `pi` processes and live campaigns; they belong to
   `campaign-integration` (once, after the merge), never to every leaf. Three leaves and one merge
   gate died on that before the split.
3. **Models that actually resolve.** The launch now checks the live registry and refuses to start on
   an unknown id — a model outage must not be discovered in every leaf's review phase hours later
   (bd pi-agile-djc). Pass a fallback list; the first id that resolves is used:

   ```jsonc
   { "workModels": ["openai-codex/gpt-6-luna"], "reviewModels": ["openai-codex/gpt-5.6-luna"] }
   ```

   Defaults now match this shape: work `openai-codex/gpt-6-luna`, review `openai-codex/gpt-5.6-luna`.
   Measured 2026-12-01/02: `zcode/glm-5.3-flash` resolved from the CLI but failed inside spawned
   children with `Model ... not found` (the zcode provider registers through an extension, absent in
   leaf spawns under `--no-extensions`), so the reviewer must be a different, verified id — and it
   must differ from the work model.
4. **A clean base repo.** `bd` rewrites `.beads/issues.jsonl` on *every* command, including reads, so
   a stray `bd` write mid-campaign fails other leaves' preflight with `Base repo must be clean`.
   Planners therefore return `ready` with empty `createdIds`; follow-ups are filed by the lead after
   the campaign.

### Windows: the Pi CLI entry

A detached campaign runs `detached-runner.js`, not `pi`, so Taskflow cannot infer the CLI from its
own argv, and on Windows it cannot spawn the npm `pi.cmd` shim. Without an entry every leaf dies with
`Unable to resolve the Pi CLI JavaScript entry on Windows` (bd pi-agile-tn2).

The plugin resolves it automatically — from `process.argv[1]` of the running Pi, then from the
installed package (`<prefix>/node_modules/@earendil-works/pi-coding-agent/dist/cli.js`, including the
Windows `%APPDATA%\npm` prefix) — and publishes `PI_TASKFLOW_PI_ENTRY` for every child. Set it
yourself only when the launch says it cannot resolve:

```powershell
$env:PI_TASKFLOW_PI_ENTRY = "$env:APPDATA\npm\node_modules\@earendil-works\pi-coding-agent\dist\cli.js"
```

## During the campaign

- **A red gate is a repair obligation, not a dead leaf.** `gates.mjs full` records the failure in
  `.taskflow-mvp/gates.log` and prints `{"needsRepair": true, "reason": "..."}`; the `gates-repair`
  agent gets that log as its blocker input, and `gates.mjs retry` decides: green → the leaf proceeds,
  still red → the leaf stops with `GATES FAIL`. This exists because a genuine worker error used to
  kill the leaf with no repair attempt (bd pi-agile-r44).
- **One full suite at a time, machine-wide** (`TF_MVP_TEST_LOCK`, re-entrant via an owner token):
  two suites at once starve the tests that spawn child processes and turn a green leaf red.
- **The suite sees an operator's environment**, not the leaf's: `TF_MVP_*`, `TASKFLOW_*`,
  `PI_TASKFLOW_*`, `NODE_TEST*` and `NODE_V8_COVERAGE` are stripped, keeping only the lock
  handshake. Otherwise the suite inherits the outer campaign identity — or, worse, a test runner
  marker that makes a nested `node --test` exit 0 without running anything.
- **Do not commit to the base repo while a campaign runs.** Operator commits landing mid-run failed
  a concurrent leaf's preflight (`Base repo must be clean`). Fix the pipeline first, then relaunch.

## After the campaign

`.pi/taskflows/results/campaign-<name>.json` is the verdict: `status: merged` requires every leaf
merged with `bdClosed: true`. It also carries the `campaign-integration` outcome — the RPC/live suite
run once on the merged result. A green `merged` summary over a red integration suite is a lie by
omission, which is why it is a field, not a footnote.
