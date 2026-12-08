# Model-fallback analysis — pi-agile-model-fallback-jrat

Analysis-only report for issue `pi-agile-model-fallback-jrat` ("Анализ: отказ модели в agile-focus без потери рана").
No production code was changed. Scope is the hard allowlist:

- `D:/Documents/Repositories/taskflow/packages/pi-taskflow/src/runner.ts`
- `D:/Documents/Repositories/taskflow/packages/taskflow-core/src/runtime.ts`
- `D:/Documents/Repositories/pi-agile/extensions/pi-agile/model-check.ts`
- `D:/Documents/Repositories/pi-agile/extensions/pi-agile/launch.ts`
- `D:/Documents/Repositories/pi-agile/docs/plans/taskflow-pilot/agile-focus.json`
- `D:/Documents/Repositories/pi-agile/docs/evidence/model-fallback-analysis/report.md` (this file)

Owner context honored: `vllm-router/qwen4-35b-a3b` is the owner-selected authoritative model for
agile-focus; the earlier GPU fatal and the 1 MiB stdout-record transport failure (fixed at fork
`eb8ef14` (`fix(runner): discard oversized redundant Pi records`) + vendor rebuild) are
infrastructure events, NOT model-selection defects. The original
`Codex error: The usage limit has been reached` from `openai-codex/gpt-6-luna` was a provider capacity
error, not an invalid model id.

## 1. Incident chain (what actually happened)

Run `agile-focus-mxess4py-b91574` died at 0/6 because phase `plan-author` received a provider capacity
error on its FIRST attempt and the phase had no retry path:

1. Flow `docs/plans/taskflow-pilot/agile-focus.json:17-29` defines `plan-author` with a fixed `model`
   (line 21) and `"idempotent": false` (line 24). `work-author` mirrors this (lines 53-59: model line 56,
   `idempotent:false` line 59).
2. The fork passes the phase model straight to the spawned child with no validation:
   - `taskflow-core/src/runtime.ts:1761` — `model: phase.model` is put into `runOptions`.
   - `pi-taskflow/src/runner.ts:471` — `if (model) args.push("--model", model);` — spawn happens without
     any registry/availability check. Negative evidence: `grep -n -iE "list-models|models-store|registry"`
     over both fork files returns NO matches — the fork performs no model availability check anywhere.
3. The provider error propagates back through the child's NDJSON stream:
   - `runner.ts:306-311` — `message_end` with `stopReason === "error"` sets `acc.fatalError` from
     `message.errorMessage`.
   - `runner.ts:321-325` — an `error` event sets `acc.fatalError` from `event.message`.
   - `runner.ts:344` — the completion policy classifies `error` events as `"fatal"`.
4. The runtime's retry decision (`runtime.ts:2001-2010`):
   - `runtime.ts:2001` — `withinExplicit = attempt < explicitMax - 1`; `plan-author` declares no
     `retry {}`, so `explicitMax = 1` and this is false after attempt 0.
   - `runtime.ts:2002` — `transient = isTransientError(last)` (classification is defined in taskflow-core
     host contract — outside this analysis's allowlist; see §6 scope notes).
   - `runtime.ts:2008` — `allowTransient = phase.idempotent !== false` → **false** for `plan-author`
     (`agile-focus.json:24`).
   - `runtime.ts:2009-2010` — `withinTransient = transient && allowTransient && attempt < DEFAULT_TRANSIENT_RETRIES`
     (`DEFAULT_TRANSIENT_RETRIES = 3`, `runtime.ts:1805`) → false; the loop breaks on the first failure.

Result: one attempt, immediate terminal failure, run dead at 0/6 — exactly the observed behavior,
independent of how the usage-limit string is classified. Gate phases (`plan-review`, `work-review`) DO
have explicit retry (`agile-focus.json:39-40`, `82-83`: `onBlock: "retry"`, `retry: {max: 3}`), but they
never ran because their dependency `plan-author` failed.

Raw provider errors are also sanitized before re-injection into prompts on the reflexion path
(`runtime.ts:3591-3597`, `sanitizeErrorMessage`), so downstream prompts never carry raw provider noise.

## 2. Exact anchors: where model identity IS checked today (pi-agile only)

The ONLY pre-launch model check in the estate is in the pi-agile `agile_run` campaign path:

| Site | What it does |
|---|---|
| `extensions/pi-agile/model-check.ts:32` `parseModelIds` | Parses `provider/model` ids from `--list-models` output (table cells and inline tokens). |
| `extensions/pi-agile/model-check.ts:60-70` `selectAvailableModels` | Keeps requested ids the registry knows, in request order, so "a fallback list degrades instead of failing the whole launch". |
| `extensions/pi-agile/model-check.ts:72-90` `checkModels` | Full check; registry read failure or empty listing → `unavailable: true` and the CALLER decides whether to block. |
| `extensions/pi-agile/model-check.ts:92-106` `cliModelProbe` | Source of truth is the live CLI: `spawnSync(execPath, [entry, "--list-models"], { timeout: 60_000 })` (line 100); non-zero exit throws (line 103). Header comment (lines 3-9): a cached models store was stale exactly when it mattered — never use the cache. |
| `extensions/pi-agile/model-check.ts:109-114` `describeModelProblem` | Diagnostic message: missing ids + sample of known ids + "Pass a fallback list — the first id that resolves is used." |
| `extensions/pi-agile/launch.ts:19` | Imports `checkModels`, `cliModelProbe`, `describeModelProblem`. |
| `extensions/pi-agile/launch.ts:159` `modelList`, `:222-223`, `:299-300` | Parses `workModels` / `reviewModels` launch args. |
| `extensions/pi-agile/launch.ts:307-319` | The gate itself, BEFORE any launch work: comment at 308-309 — "A model that no longer resolves must stop the launch, not every leaf's review phase hours later (br pi-agile-djc). Fallback lists degrade in order; only a fully unusable list blocks." `probe` at 310; work-model check 311-315; reviewer-model check 316-319. Each throws the named diagnostic on failure. |
| `extensions/pi-agile/launch.ts:304` | `assertLaunchCodeFresh` runs before the model gate (defined at `:67`). |

**Gap:** this gate only covers `agile_run` campaign launches (`workModels`/`reviewModels`). The
`agile-focus` flow is launched through the taskflow flow path, whose phase models come from
`docs/plans/taskflow-pilot/agile-focus.json:21,34,56,77,99` and are never registry-checked anywhere —
the fork passes them straight to `--model` (`runner.ts:471`). That is the structural reason a dead or
capacity-exhausted model id kills a run mid-flight instead of at launch.

The only automatic fallback in the fork runtime is for unknown AGENT NAMES, not models:
`runtime.ts:4232-4243` (`defaultAgent`, `console.warn('Unknown agent ... falling back to ...')`).
There is no model-fallback mechanism in the runtime today.

## 3. Preflight design (verdict without retry burn)

Two distinct failure classes must be separated:

- **Class A — id not in the registry** (the pi-agile-djc class: id stopped resolving). Detectable
  pre-launch. `checkModels`/`cliModelProbe` already solve it; the missing piece is applying it to
  flow-phase models.
- **Class B — id resolves but provider capacity is exhausted** (this incident: "usage limit reached").
  NOT detectable from `--list-models` — the registry lists the id regardless of quota. Be honest about
  this limit: a registry preflight cannot catch Class B. The only in-flow signal is the provider error
  itself, so Class B is handled by a fail-fast diagnostic verdict, not by a pre-launch probe.

Proposed preflight:

1. **At flow launch, before any phase spawns:** collect every distinct `model` from the flow definition
   (the five phase entries above), run the existing `checkModels(ids, cliModelProbe())` once, and throw a
   named diagnostic in the `describeModelProblem` shape (`model-check.ts:109-114`): flow name, phase ids,
   missing ids, sample of known ids. Fail before the first spawn → zero retries burned, zero leaf work
   spent. This reuses existing, tested code verbatim; no new detection logic.
2. **Registry-unavailable handling:** `checkModels` returns `unavailable: true` when the CLI probe fails
   (`model-check.ts:76-84`). Policy recommendation: for flows, treat unavailable as BLOCK with a named
   error ("registry probe failed: <reason>") — a flow that cannot be checked should not launch, matching
   the code-freshness gate's fail-closed stance (`launch.ts:67` comment block).
3. **Class B handling — no retry burn:** classify provider quota/capacity errors (usage-limit / quota
   exhausted) as a distinct non-retryable diagnostic: fail the phase immediately with a verdict naming
   phase, model, and the provider message, instead of running the transient backoff
   (`runtime.ts:1805-1807`, `2001-2010`). Note the existing design intent: transient retries exist for
   MOMENTARY errors — "rate limits, overload, 5xx, timeouts" (`runtime.ts:1799-1804` comment). A quota
   exhaustion persists until reset, so retrying it 3× with 2s/4s/8s backoff burns attempts without a
   recovery path. `plan-author`/`work-author` already fail fast via `idempotent:false`
   (`agile-focus.json:24,59` → `runtime.ts:2008`); the recommendation is to make the VERDICT diagnostic
   (name the capacity class and the owner's remedy) rather than rely on the incidental `idempotent:false`
   suppression.
4. **Verdict shape (explicit, machine-readable):** `{ verdict: "block", reason: "model-unavailable" |
   "model-capacity-exhausted", phase, model, knownIdsSample?, providerMessage? }` — mirroring the gate
   contract already used by `plan-review`/`work-review` (verdict enum at `agile-focus.json:45` and `:88`; `blockers` objects required at `:48` and `:91`).

## 4. Owner-configured fallback rules (never silent similarity substitution)

1. The flow's `model` field is authoritative. The system NEVER rewrites it, never picks "the closest
   model", never substitutes a similar id because the configured one failed.
2. A fallback is allowed ONLY when the owner declares it explicitly in configuration — e.g. an optional
   per-phase `fallbackModels: [...]` (ordered list) in the flow JSON or launch args. Absent config →
   fail with the diagnostic verdict (§3), do not degrade.
3. Every fallback id is itself registry-checked through `checkModels` before use; `selectAvailableModels`
   (`model-check.ts:60-70`) already degrades an ordered list instead of failing the whole launch.
4. The chosen fallback must be surfaced: results already carry `model` (`runtime.ts:497-499,531` fan-out
   surfacing, `runtime.ts:3745-3826` best-of/race surfacing) — the verdict/report must name WHICH id ran.
5. Precedent to follow, not copy: `describeModelProblem` (`model-check.ts:109-114`) already tells the
   operator "Pass a fallback list — the first id that resolves is used" — fallback is an OWNER action at
   launch, which is exactly the required semantics. The runtime's agent-name fallback
   (`runtime.ts:4232-4243`) is the anti-pattern for models: it is automatic and silent; models must not
   get the same treatment.

## 5. Minimal change-site recommendation

**Recommended: pi-agile launch-guard level (flow config + existing guard code).**

- Reuse `model-check.ts` verbatim (it is complete and tested for Class A) at the flow-launch entry point
  in `extensions/pi-agile` — the same pattern as `launch.ts:307-319` but applied to the flow definition's
  phase models. Scope note: the exact flow-launch entry file is outside this analysis's allowlist; the
  implementation issue must name it (scope gap recorded here, not guessed).
- Additive optional field in the flow schema: `fallbackModels` per phase (owner-configured, ordered).
  Config-only change in `docs/plans/taskflow-pilot/agile-focus.json` once the guard reads it.
- Class B diagnostic verdict: small classification addition where the phase failure is recorded
  (runtime retry decision, `runtime.ts:2001-2010`) OR — cheaper — purely at the pi-agile layer by mapping
  the provider message on failure. Fork-side change requires fork edit + rebuild + `npm run vendor` +
  `npm install` (AGENTS.md release rules) and touches the host-neutral seam
  (`runner.ts:30-44` re-export contract), so it is NOT the minimal site.

**Rejected alternatives:**

- *Flow config alone:* cannot express "check before launch" — a JSON field with no reader is inert.
- *Taskflow runtime preflight:* broadest blast radius (every host, every flow), vendor-rebuild cost, and
  it would duplicate what pi-agile's guard already does for campaigns. Only justified later if flows are
  launched from hosts other than pi-agile.

**Risks:**

1. `--list-models` proves id resolution, NOT provider capacity — Class B still reaches mid-flight. The
   report is explicit that preflight closes Class A only; Class B needs the diagnostic-verdict path.
2. Launch latency: one extra `spawnSync` (≤60s cap, `model-check.ts:100`) per launch; acceptable, and it
   replaces a multi-hour lost run.
3. Registry-unavailable on a healthy model (CLI probe failure) would block a good launch — mitigated by
   naming the probe failure in the verdict so the operator can retry or override explicitly.
4. Adding `fallbackModels` invites drift between flow JSON and the saved user-scope copy — the two must
   be kept in sync by the same owner action (this incident already required updating both).
5. Touching the fork runtime would desync `vendor/` if not rebuilt — a red gate per AGENTS.md.

**Tests (for the implementation issue; proposed, none added here):**

- Guard collects all distinct phase models from a flow definition; a missing id throws the named
  diagnostic BEFORE any spawn (stub `ModelListProbe` — the interface already exists,
  `model-check.ts:15-18`; `launch.ts:141` shows the injection pattern `opts.modelProbe`).
- Ordered `fallbackModels` degrade in order (`selectAvailableModels`, `model-check.ts:60-70`); an
  all-missing list blocks; no-fallback config fails with the diagnostic and NEVER substitutes.
- Registry-unavailable (`unavailable: true`) blocks with the probe reason named.
- Class B: a capacity-error RunResult produces the diagnostic verdict without consuming the transient
  retry budget (`runtime.ts:2001-2010` semantics preserved for genuinely transient errors).
- Regression: existing suite stays green — gate run below.

## 6. Scope notes and open items

- `isTransientError` is defined in taskflow-core's host contract (re-exported at `runner.ts:38`), outside
  this analysis's allowlist; whether "usage limit reached" is classified transient there could not be
  verified from in-scope files. It does not change the conclusion: `idempotent:false`
  (`agile-focus.json:24,59` → `runtime.ts:2008`) suppresses the transient fallback for `plan-author` /
  `work-author` regardless of classification.
- The flow-launch entry file in `extensions/pi-agile` is outside the allowlist; named as the change-site
  owner in §5 without inventing a path.
- Per owner context, the transport bug (1 MiB stdout record, fixed at fork `eb8ef14`) and the transient
  GPU fatal are excluded from model-selection defect analysis; `runner.ts`'s oversized-record discard
  (`PI_OVERSIZED_DISCARD_PREFIXES` block) is the already-shipped mitigation surface.

## 7. Verification numbers (this session)

- Gate: `npm run test:unit` in `D:/Documents/Repositories/pi-agile` → exit 0;
  `# tests 675`, `# pass 675`, `# fail 0`, `# cancelled 0`, `# skipped 0`, `# todo 0`, duration ≈ 137.8 s.
- Working tree after this analysis: only `docs/evidence/model-fallback-analysis/report.md` added;
  allowlisted source files untouched (`git status --porcelain` over the four source paths is empty).
- No commit, no push, no issue close performed by this flow.
- Post-review corrections (review verdict: pass, no blockers): the fork commit cited by owner context as
  the 1 MiB transport fix is corrected `628d3de` → `eb8ef14` — verified in the fork repo: `628d3de` =
  `feat(tui): show cumulative iteration metrics inline`; the actual oversized-record discard fix is its
  parent `eb8ef14` (`fix(runner): discard oversized redundant Pi records`; mitigation surface
  `PI_OVERSIZED_DISCARD_PREFIXES` at `runner.ts:372` verified present). Line-range nits corrected:
  `plan-author` block is `agile-focus.json:17-29` (individually cited lines 21/24 were already exact);
  verdict-enum lines are `:45` and `:88` (contract blocks 42-49 / 85-92). Analysis conclusions unchanged.