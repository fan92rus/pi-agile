import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyTaskflow } from "taskflow-core/verify";

const flowPath = fileURLToPath(new URL("../docs/plans/taskflow-pilot/agile-focus.json", import.meta.url));
const summaryScriptPath = fileURLToPath(new URL("../docs/plans/taskflow-pilot/mvp/scripts/final-summary.mjs", import.meta.url));
const sourceFlow = JSON.parse(readFileSync(flowPath, "utf8"));
const phase = (id) => sourceFlow.phases.find((candidate) => candidate.id === id);
const phaseIds = sourceFlow.phases.map((candidate) => candidate.id);
const prompts = () => sourceFlow.phases
  .filter((candidate) => typeof candidate.task === "string")
  .map((candidate) => candidate.task)
  .join("\n");

const skillPath = fileURLToPath(new URL("../skills/agile-solve/SKILL.md", import.meta.url));
const skill = readFileSync(skillPath, "utf8");
const focusStart = skill.indexOf("## Двухцикловый focus-запуск одной задачи");
const focusEnd = skill.indexOf("## Prelaunch plan review", focusStart);
assert.ok(focusStart >= 0 && focusEnd > focusStart, "focus section must exist in the source skill");
const skillFocus = skill.slice(focusStart, focusEnd);

const savedFlowPath = () => process.env.PI_TASKFLOW_USER_FLOW || path.join(
  process.env.TASKFLOW_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent"),
  "taskflows", "agile-focus.json");
const readSavedFlow = () => JSON.parse(readFileSync(savedFlowPath(), "utf8"));
const testSource = readFileSync(fileURLToPath(import.meta.url), "utf8");

// Banned identifiers are split so this file's own source stays inside the scanned corpus.
const banned = {
  oldIssueArg: "{" + "args." + "issue" + "}",
  trackerRead: "br " + "show",
  trackerStatus: "br " + "status",
  helperArg: "freeze" + "Script",
  mirrorFile: "freeze" + ".json",
  helperName: "openspec-" + "freeze",
  banner: "FROZEN " + "SPEC",
  hashToken: "sha" + "256",
  mirrorField: "recorded" + "By",
  bareWord: "val" + "id",
  trackerClose: "br " + "close",
};
const helperFile = [banned.helperName, "mjs"].join(".");
const helperPath = fileURLToPath(new URL(`../docs/plans/taskflow-pilot/${helperFile}`, import.meta.url));
const corpus = () => [JSON.stringify(sourceFlow), JSON.stringify(readSavedFlow()), skillFocus, testSource].join("\n");
const bareWordPattern = () => new RegExp("(^|[^A-Za-z0-9_])" + banned.bareWord + "([^A-Za-z0-9_]|$)");

const EXPECTED_PHASES = [
  "plan-author",
  "plan-review",
  "work-author",
  "work-gates",
  "work-review",
  "persist-verdict",
  "final",
];
const REVIEW_IDS = ["plan-review", "work-review"];

test("agile-focus keeps seven phases and no approval phase", () => {
  assert.deepEqual(phaseIds, EXPECTED_PHASES);
  assert.equal(sourceFlow.phases.some((candidate) => candidate.type === "approval"), false);
  assert.equal(phaseIds.some((id) => /approv/i.test(id)), false);
  assert.equal(sourceFlow.strictInterpolation, true);
  assert.deepEqual(phase("work-gates").run, ["git", "-C", "{args.issueCwd}", "diff", "--check"]);
  assert.equal(phase("plan-author").session.key, "plan");
  assert.equal(phase("work-author").session.key, "work");
  assert.equal(phase("plan-review").session, undefined);
  assert.equal(phase("work-review").session, undefined);
  assert.equal(phase("final").final, true);
});

test("agent phases carry the explicit idle watchdog and no other phase gains it", () => {
  // pi-agile-3a6b: a subagent that produces no output for 25 minutes is killed as stalled
  // instead of consuming its wall-clock timeout. taskflow-core accepts idleTimeout on agent
  // and gate phase types (schema.js) and arms the per-phase stall kill (runner-core.js).
  const WATCHDOG_MS = 1500000;
  const AGENT_PHASES = ["plan-author", "plan-review", "work-author", "work-review"];
  for (const id of AGENT_PHASES) {
    assert.equal(phase(id).idleTimeout, WATCHDOG_MS, `${id}: idleTimeout is 25 minutes`);
  }
  for (const candidate of sourceFlow.phases) {
    if (AGENT_PHASES.includes(candidate.id)) continue;
    assert.equal(Object.hasOwn(candidate, "idleTimeout"), false, `${candidate.id}: no idle watchdog outside the agent phases`);
  }
  // The spec requires the edited def to still verify with zero issues. The saved-copy pin
  // may legitimately lag until the owner-run re-save; the source must verify now.
  const result = verifyTaskflow(sourceFlow);
  assert.deepEqual({ ok: result.ok, issues: result.issues }, { ok: true, issues: [] }, "the edited def verifies cleanly");
});

test("taskText is required and no phase reads an issue tracker", () => {
  assert.deepEqual(Object.keys(sourceFlow.args).sort(), [
    "blockerDir", "flowSource", "gateCommand", "issueCwd", "openspecSlug", "planSeed", "scriptCwd", "taskText",
  ]);
  assert.equal(sourceFlow.args.taskText.type, "string");
  assert.equal(sourceFlow.args.taskText.required, true);
  assert.equal(Object.hasOwn(sourceFlow.args.taskText, "default"), false);
  assert.equal(sourceFlow.args.issueCwd.required, true);
  assert.equal(Object.hasOwn(sourceFlow.args.issueCwd, "default"), false);
  // D1 (external-repo campaigns): scriptCwd is the flow-owning repo root the script phases
  // resolve through; required + path type with NO default, so an omission fails at argument
  // validation instead of baking a machine-specific install path into the portable flow.
  assert.equal(sourceFlow.args.scriptCwd.type, "path");
  assert.equal(sourceFlow.args.scriptCwd.required, true);
  assert.equal(Object.hasOwn(sourceFlow.args.scriptCwd, "default"), false);
  assert.equal(Object.hasOwn(sourceFlow.args, "issue"), false);
  for (const candidate of sourceFlow.phases) {
    if (typeof candidate.task !== "string") continue;
    assert.equal(candidate.task.includes(banned.oldIssueArg), false, `${candidate.id}: no removed argument`);
    assert.equal(candidate.task.includes(banned.trackerRead), false, `${candidate.id}: no tracker read`);
    assert.equal(candidate.task.includes(banned.trackerStatus), false, `${candidate.id}: no tracker step`);
    assert.equal(candidate.task.includes(banned.trackerClose), false, `${candidate.id}: closure wording lives in the final script output, not an agent prompt`);
  }
  assert.equal(sourceFlow.description.includes(banned.trackerRead), false);
});

test("plan-author authors the OpenSpec change from taskText", () => {
  const task = phase("plan-author").task;
  assert.ok(task.includes("{args.taskText}"), "task text is the requirements source");
  // Class-3 fix (owner decision 2026-12-13): leaf prompts must state there is no escalation
  // channel — a worker that tried contact_supervisor 9x burned four dispatches on green work.
  assert.match(task, /no escalation channel/);
  assert.match(task, /openspec list --json/);
  assert.match(task, /openspec new change <slug> --schema spec-driven --json/);
  for (const artifact of ["proposal.md", "specs/<capability>/spec.md", "design.md", "tasks.md"]) {
    assert.ok(task.includes(artifact), `artifact ${artifact}`);
  }
  assert.match(task, /openspec instructions <artifact> --change <slug> --json/);
  assert.match(task, /openspec validate <slug> --type change --strict --no-interactive --json/);
  assert.ok(task.includes("{args.blockerDir}/plan.json"));
  assert.ok(task.includes("board_read('plan-blockers')"));
  assert.match(task, /fix ONLY those blockers/i);
  // W3 (owner decision 2026-12-13): a stale/incompatible change must be replaceable.
  assert.match(task, /stale or incompatible with the accepted minimal spec, replace it/);
  assert.match(task, /what and why in one short paragraph/);
  assert.match(task, /expensive to reverse/);
  assert.match(task, /Do NOT author `design\.md` or `tasks\.md` upfront/);
  assert.ok(task.includes("{args.gateCommand}"));
  assert.match(task, /does not write product code/);
  // S4.1 (lean-ctx child surface): pi-lean-ctx is loaded into children via
  // taskflow.piChild.extensions, so ctx_read/ctx_grep are registered and whitelisted
  // across the four agent phases (the S3.1 probe executed both in a real child). The
  // reverted ctx-only-surface incident still governs the rest of the family:
  // ctx_shell/ctx_edit/ctx_ls/ctx_find are NOT registered and --tools silently strips
  // unregistered names, so they must stay out of every agent whitelist.
  const AGENT_PHASE_IDS = ["plan-author", "plan-review", "work-author", "work-review"];
  for (const id of AGENT_PHASE_IDS) {
    assert.ok(phase(id).tools.includes("ctx_read"), `${id}: ctx_read whitelisted`);
    assert.ok(phase(id).tools.includes("ctx_grep"), `${id}: ctx_grep whitelisted`);
    for (const unregistered of ["ctx_shell", "ctx_edit", "ctx_ls", "ctx_find"]) {
      assert.ok(!phase(id).tools.includes(unregistered), `${id}: ${unregistered} stays out`);
    }
  }
  assert.ok(phase("plan-author").tools.includes("bash"));
  assert.ok(phase("plan-author").tools.includes("edit"));
});

test("both review cycles run strict OpenSpec validation", () => {
  for (const id of REVIEW_IDS) {
    assert.match(phase(id).task, /openspec validate <slug> --type change --strict --no-interactive --json/);
    assert.equal(phase(id).task.includes("openspec validate --all"), false, `${id}: validation is scoped to this change, never --all`);
  }
  assert.match(phase("plan-review").task, /openspec status --change <slug> --json/);
});

test("the artifact gate is conditional for work phases and unconditional for plan phases",
  () => {
    // A leaf whose change set never touches openspec/ cannot fail the artifact gate
    // meaningfully: on a docs-only leaf both work phases ran it anyway and the result
    // said nothing about the change under review. The plan phases author and review
    // the spec itself, so there the gate stays unconditional.
    for (const id of ["work-author", "work-review"]) {
      assert.match(phase(id).task, /touches `openspec\//, `${id}: the gate is conditioned on the change set`);
      assert.match(phase(id).task, /skipped/, `${id}: an untouched spec is reported, never silently run`);
    }
    for (const id of ["plan-author", "plan-review"]) {
      assert.match(phase(id).task, /openspec validate <slug> --type change --strict/);
      assert.equal(
        phase(id).task.includes("touches `openspec/`"),
        false,
        `${id} writes or reviews the spec itself; the gate there is unconditional`,
      );
    }
  });

test("plan-review blocks with structured blockers and agrees with specFiles on PASS", () => {
  const review = phase("plan-review");
  const task = review.task;
  assert.ok(task.includes("{args.taskText}"), "coverage target is the caller text");
  assert.ok(task.includes("board_read('plan-blockers')"));
  assert.ok(task.includes("board_write('plan-blockers'"));
  assert.ok(task.includes("{args.blockerDir}/plan.json"));
  assert.ok(task.includes("board_write('plan-agreement'"));
  assert.match(task, /specFiles/);
  assert.match(task, /sorted relative paths/);
  assert.match(task, /Never emit an agreement on BLOCK/);
  assert.match(task, /no human approval phase exists/);
  assert.match(task, /`blockers` array in your JSON output MUST contain objects/, "structured blockers wording preserved");
  assert.match(task, /`minors` and `checks` are informational only/, "informational fields wording preserved");
  assert.equal(task.includes(banned.hashToken), false);
  assert.equal(task.includes(banned.mirrorField), false);
  assert.equal(review.onBlock, "retry");
  assert.equal(review.retry.max, 3);
  assert.equal(review.output, "json");
  assert.deepEqual(Object.keys(review.expect.properties).sort(), ["blockers", "verdict"]);
  assert.deepEqual(review.expect.required, ["verdict", "blockers"]);
});

test("work-author requires agreement and applies tasks without spec edits", () => {
  const worker = phase("work-author");
  const task = worker.task;
  assert.ok(task.includes("{args.taskText}"));
  assert.ok(task.includes("board_read('plan-agreement')"));
  assert.match(task, /verdict `pass` and empty `blockers`/);
  assert.match(task, /the informational `specFiles` list/);
  assert.ok(task.includes("{args.blockerDir}/work.json"));
  assert.match(task, /openspec instructions apply --change <slug> --json/);
  assert.match(task, /MUST NOT write anything under `openspec\/changes\/<slug>\/`/);
  assert.match(task, /MUST NOT tick `- \[ \]` checkboxes in `tasks\.md`/);
  assert.match(task, /report it as a structured work blocker/);
  assert.match(task, /state:"blocked"/);
  assert.ok(task.includes("{args.gateCommand}"));
  assert.ok(task.includes("{args.flowSource}"));
  assert.equal(task.includes(banned.helperArg), false);
  assert.ok(!worker.tools.includes("taskflow"));
  // Audit r10 F3 (fix-flow-contract-cleanup): codemode never resolves in child sessions (the
  // whitelist, the enforcement wording and this pin must state one truth: not registered).
  assert.ok(!worker.tools.includes("codemode"), "codemode absence: it never resolves in child sessions");
  // Audit r10 F3 residue: the work-author task must not direct ctx_edit (unregistered); the
  // replacement wording names the registered edit tool.
  assert.equal(task.includes("Use ctx_edit for existing files"), false, "the ctx_edit residue is gone");
  assert.ok(task.includes("Use edit for existing files"), "the residue is replaced by the edit wording");
  assert.match(task, /no escalation channel/);
  assert.ok(!task.includes('action: \"save\"'), "worker no longer saves the flow via taskflow");
});

test("work-review checks evidence and gates; the change-dir path list never blocks", () => {
  const task = phase("work-review").task;
  assert.ok(task.includes("{args.taskText}"));
  assert.ok(task.includes("board_read('plan-agreement')"));
  assert.ok(task.includes("{args.blockerDir}/work.json"));
  // Owner decision 2026-12-13: the change-dir path blocker was removed — machine-generated
  // metadata (.openspec.yaml) trapped workers in a loop; specFiles stays informational.
  assert.match(task, /`specFiles` list is informational only and never blocks/);
  // W2 (owner decision 2026-12-13): missing agreement is an explicit exception to the
  // new-blocker rule so the two clauses stop contradicting each other.
  assert.match(task, /one allowed exception to the new-blocker rule/);
  assert.equal(/absent from `specFiles` is a blocker/.test(task), false, 'the old path blocker must be gone');
  assert.equal(task.includes('git -C {args.issueCwd} diff --name-only'), false, 'no path-baseline commands remain');
  // Class-4 fix: an infra flake must be re-run once and demoted to a minor.
  assert.match(task, /re-run it once before recording/);
  assert.match(task, /infrastructure failure \(port conflict, file lock, timeout\) is a minor/);
  assert.match(task, /uncovered task/);
  assert.match(task, /openspec instructions apply --change <slug> --json/);
  assert.match(task, /openspec validate <slug> --type change --strict/);
  assert.equal(task.includes("openspec validate --all"), false, "work-review validation is scoped to this change, never --all");
  assert.ok(task.includes("{args.gateCommand}"));
  assert.match(task, /verifyTaskflow/);
  assert.equal(task.includes(banned.hashToken), false);
  assert.equal(task.includes(banned.mirrorField), false);
  assert.equal(task.includes(banned.helperName), false);
});

test("final is an output-preserving script that reports verdicts and denies commit, push, tracker close and approval", () => {
  // pi-agile-1zir (output-preserving per the accepted leaf): the merge stage reads
  // {steps.focus.output} = the final:true phase's output, so the script's printed output
  // must carry the evidence the doc-writer agent used to produce: both verdicts, the slug,
  // blocker counts, the changed-file list, the gate status and the boundary statement.
  const final = phase("final");
  assert.equal(final.type, "script");
  assert.equal(final.final, true);
  assert.equal(final.optional, true);
  assert.deepEqual(final.dependsOn, ["plan-review", "work-review", "persist-verdict"]);
  assert.equal(final.run[0], "node");
  assert.ok(final.run[1].endsWith("mvp/scripts/phase-runner.mjs"), "existing phase-runner adapter, portable path");
  assert.equal(final.run[2], "final-summary");
  assert.ok(final.run.includes("TF_MVP_WORKTREE_CWD={args.issueCwd}"));
  assert.ok(final.run.includes("TF_MVP_PLAN_REVIEW_JSON={steps.plan-review.json}"));
  assert.ok(final.run.includes("TF_MVP_WORK_REVIEW_JSON={steps.work-review.json}"));
  assert.equal(typeof final.task, "undefined", "the agent prompt is gone");
  assert.ok(existsSync(summaryScriptPath), "the summary script ships with the def");
  const summaryScript = readFileSync(summaryScriptPath, "utf8");
  const negative = "no commit, push, `" + banned.trackerClose + "` or human approval was performed by the flow";
  assert.ok(summaryScript.includes(negative), "explicit negative statement preserved in the printed output");
  assert.match(summaryScript, /the parent\/orchestrator handles those/);
  assert.match(summaryScript, /release sync and issue close/);
  // The phases that prompt an agent keep exactly their previous identity.
  for (const [id, type, agent] of [
    ["plan-author", "agent", "worker"],
    ["plan-review", "gate", "reviewer"],
    ["work-author", "agent", "worker"],
    ["work-review", "gate", "reviewer"],
  ]) {
    assert.equal(phase(id).type, type, `${id} keeps its phase type`);
    assert.equal(phase(id).agent, agent, `${id} keeps its agent role`);
  }
});

test("every prompt-bearing phase carries the compact-output rule", () => {
  // Empty-final risk: a narrative final can hit the model output cap, get cut off and
  // arrive empty, killing the phase. The rule is the cheapest remaining lever, so it
  // must be present in every phase that emits a final, and identical everywhere (no drift).
  const MARKER = "Compact-output rule";
  const TERMINATOR = "kills the phase.";
  const REASON = "length-truncation";
  const promptBearing = sourceFlow.phases.filter((candidate) => typeof candidate.task === "string");
  assert.deepEqual(promptBearing.map((candidate) => candidate.id), [
    "plan-author", "plan-review", "work-author", "work-review",
  ], "the prompt-bearing set is the four authoring/review phases; final is a script");
  // Script phases carry no prompt, so "every prompt-bearing phase" stays well-defined.
  for (const candidate of sourceFlow.phases) {
    if (typeof candidate.task === "string") continue;
    assert.equal(candidate.type, "script", `${candidate.id}: a non-prompt phase must be a script phase`);
  }
  const sentences = [];
  for (const candidate of promptBearing) {
    assert.ok(candidate.task.includes(MARKER), `${candidate.id}: compact-output rule present`);
    assert.match(candidate.task, new RegExp(REASON), `${candidate.id}: the rule names length-truncation as the reason`);
    const start = candidate.task.indexOf(MARKER);
    const end = candidate.task.indexOf(TERMINATOR, start);
    assert.ok(end > start, `${candidate.id}: the rule sentence is complete`);
    sentences.push(candidate.task.slice(start, end + TERMINATOR.length));
  }
  assert.equal(new Set(sentences).size, 1, "one canonical rule sentence, no per-phase drift");
});

test("fingerprint helper is gone and banned identifiers are absent", () => {
  assert.equal(existsSync(helperPath), false, "helper file must not exist");
  const scan = corpus();
  for (const [name, literal] of Object.entries(banned)) {
    if (name === "trackerClose" || name === "bareWord") continue;
    assert.equal(scan.includes(literal), false, `banned identifier ${name} must be absent`);
  }
  assert.equal(bareWordPattern().test(scan), false, "no standalone mirror-validity field");
  assert.equal(bareWordPattern().test(prompts()), false);
});

test("source skill documents the text-only wrapper contract and preserved path rules", () => {
  assert.ok(skill.includes("OpenSpec"));
  assert.ok(skillFocus.includes("{args.taskText}"));
  assert.match(skillFocus, /вызывающая сторона \(обёртка\)/i);
  assert.match(skillFocus, /Сам флоу к трекеру не обращается/);
  assert.match(skillFocus, /закрытие br-задачи остаётся за родителем/);
  assert.match(skillFocus, /человеческой фазы\s*\nодобрения нет/i);
  assert.match(skillFocus, /человеческое одобрение не\s*\nдобавляется/i);
  assert.ok(skillFocus.includes("plan-agreement"));
  assert.ok(skillFocus.includes("specFiles"));
  assert.match(skillFocus, /reset-blockers\.mjs/);
  assert.ok(skillFocus.includes("{args.blockerDir}/plan.json"));
  assert.ok(skillFocus.includes("{args.blockerDir}/work.json"));
  assert.match(skillFocus, /`<slug>` берётся из `\{args\.openspecSlug\}`/);
  assert.match(skillFocus, /из `\{args\.taskText\}`/);
  assert.match(skillFocus, /только через `\{args\.planSeed\}`/);
  assert.match(skillFocus, /обязательны и не имеют machine-specific default/);
  assert.match(skillFocus, /передаются\s*\nабсолютными путями/);
  assert.ok(skillFocus.includes("{args.flowSource}"));
  for (const arg of ["taskText", "issueCwd", "blockerDir", "gateCommand", "flowSource", "openspecSlug", "planSeed"]) {
    assert.ok(skillFocus.includes(arg), `skill documents ${arg}`);
  }
  assert.match(skillFocus, /release\.ps1 -Sync -SkipTests/);
  assert.match(skillFocus, /action: "verify"/);
  assert.equal(skillFocus.includes("D:/tmp/agile-focus-blockers"), false);
});

test("saved user-scope flow is content-equal to the source and verifies cleanly", () => {
  const saved = readSavedFlow();
  assert.deepStrictEqual(saved, sourceFlow);
  for (const candidate of [sourceFlow, saved]) {
    const result = verifyTaskflow(candidate);
    assert.deepEqual({ ok: result.ok, issues: result.issues }, { ok: true, issues: [] });
  }
});

test("generic contract stays portable and task-specific rules stay in planSeed", () => {
  const backup = ["D:/tmp/", "agile-focus-backup-", "20261209_141917/"].join("");
  const otherFlow = ["openspec/changes/", "agile-focus-worktree", "/**"].join("");
  const otherArtifacts = new RegExp(["another issue", "s? artifacts", "|other issue", "s? artifacts"].join(""));
  const scan = corpus();
  for (const literal of [backup, otherFlow]) {
    assert.equal(scan.includes(literal), false, `generic contract must not contain ${literal.slice(0, 16)}`);
  }
  assert.equal(otherArtifacts.test(scan), false, "no other-issue artifact rule in the generic contract");
  assert.ok(skillFocus.includes("`{args.planSeed}`"));
  for (const id of ["plan-author", "plan-review", "work-author", "work-review"]) {
    assert.ok(phase(id).task.includes("{args.planSeed}"), `${id} points to planSeed for per-task constraints`);
  }
});

test("OpenSpec arguments have no machine-specific defaults", () => {
  const { args } = sourceFlow;
  assert.equal(args.openspecSlug.type, "string");
  assert.equal(args.openspecSlug.default, "");
  for (const name of ["taskText", "flowSource"]) {
    assert.equal(args[name].type, "string");
    assert.equal(args[name].required, true);
    assert.equal(Object.hasOwn(args[name], "default"), false);
  }
  // `issueCwd` is host-absolute, so it is declared `path`: that is the only
  // declaration that makes it legal as a native Phase.cwd (relative-path would
  // reject the drive-qualified value and need a host resolve-only opt-in).
  assert.equal(args.issueCwd.type, "path");
  assert.equal(args.issueCwd.required, true);
  assert.equal(Object.hasOwn(args.issueCwd, "default"), false);
  const scan = JSON.stringify(args) + prompts() + skillFocus + testSource;
  assert.equal(scan.includes(["D:/Documents/", "Repositories/pi-agile"].join("")), false);
});

test("authoring phases take their working directory from the native phase cwd, not a shell cd", () => {
  for (const id of ["plan-author", "work-author"]) {
    assert.equal(phase(id).cwd, "{args.issueCwd}", `${id} must select the issue cwd natively`);
  }
  // A literal `cd /d/{args.issueCwd}` broke in MSYS bash (/d/ + D:/... never exists),
  // so no prompt may reintroduce the prefix now that the runtime sets the cwd.
  assert.equal(JSON.stringify(sourceFlow).includes("cd /d/"), false, "no /d/ cd prefix in prompt text");
  assert.equal(phase("plan-author").task.includes("cd {args.issueCwd}"), false);
  assert.equal(phase("work-author").task.includes("cd {args.issueCwd}"), false);
  assert.match(phase("plan-author").task, /Run `openspec list --json`;/);
  assert.match(phase("work-author").task, /Run `openspec instructions apply --change <slug> --json`/);
});

test("plan-author derives distinct slugs from taskText", () => {
  const task = phase("plan-author").task;
  assert.match(task, /from `\{args\.taskText\}` by lowercasing/);
  const deriveSlug = (text, override) => {
    const value = override.trim();
    return value !== "" ? value : text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  };
  const slugs = ["Plan A for alpha", "Plan B for beta"].map((text) => deriveSlug(text, ""));
  assert.deepEqual(slugs, ["plan-a-for-alpha", "plan-b-for-beta"]);
  assert.notEqual(slugs[0], slugs[1]);
  assert.equal(deriveSlug("PI_Agile.Beta!", ""), "pi-agile-beta");
  assert.equal(deriveSlug("anything", "custom-slug"), "custom-slug");
});
