import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const flowPath = fileURLToPath(new URL("../docs/plans/taskflow-pilot/agile-focus.json", import.meta.url));
const sourceFlow = JSON.parse(readFileSync(flowPath, "utf8"));
const phase = (id) => sourceFlow.phases.find((p) => p.id === id);
const freezeScript = fileURLToPath(new URL("../docs/plans/taskflow-pilot/openspec-freeze.mjs", import.meta.url));
const skillPath = fileURLToPath(new URL("../skills/agile-solve/SKILL.md", import.meta.url));
const skill = readFileSync(skillPath, "utf8");
const savedFlowPath = () => process.env.PI_TASKFLOW_USER_FLOW || path.join(
  process.env.TASKFLOW_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent"),
  "taskflows", "agile-focus.json");
const readSavedFlow = () => JSON.parse(readFileSync(savedFlowPath(), "utf8"));
const deriveSlug = (issue, override) => {
  const value = override.trim();
  return value !== "" ? value : issue.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
};
const render = (task, issue, slug) => task
  .replaceAll("{args.issue}", issue)
  .replaceAll("{args.openspecSlug}", slug)
  .replace(/\{args\.[a-zA-Z0-9_-]+\}/g, "arg");
const genericContractText = () => JSON.stringify({
  flow: sourceFlow,
  saved: readSavedFlow(),
  skill,
  tests: readFileSync(fileURLToPath(import.meta.url), "utf8"),
});

function runFreeze(args) {
  return spawnSync(process.execPath, [freezeScript, ...args], { encoding: "utf8" });
}

test("agile-focus keeps six phases and has no human approval phase", () => {
  assert.deepEqual(sourceFlow.phases.map((p) => p.id), [
    "plan-author",
    "plan-review",
    "work-author",
    "work-gates",
    "work-review",
    "final",
  ]);
  assert.equal(sourceFlow.phases.some((p) => p.type === "approval"), false);
  assert.match(phase("plan-review").task, /agent freeze is authoritative/i);
  assert.match(phase("work-review").task, /agent freeze is authoritative/i);
});

test("plan-author writes OpenSpec change artifacts and emits a content fingerprint", () => {
  const task = phase("plan-author").task;
  assert.match(task, /openspec new change/);
  assert.match(task, /proposal\.md/);
  assert.match(task, /specs\/<capability>\/spec\.md/);
  assert.match(task, /design\.md/);
  assert.match(task, /tasks\.md/);
  assert.match(task, /openspec instructions <artifact> --change <slug> --json/);
  assert.match(task, /openspec validate --all --strict/);
  assert.ok(task.includes("{args.freezeScript}"));
  assert.match(task, /does not write product code/);
  assert.match(task, /FROZEN SPEC: slug=<slug> sha256=<hex> files=<sorted relative paths>/);
  assert.ok(phase("plan-author").tools.includes("edit"));
});

test("both review cycles run strict OpenSpec validation", () => {
  for (const id of ["plan-review", "work-review"]) {
    assert.match(phase(id).task, /openspec validate --all --strict/, `${id}: strict validation`);
  }
});

test("plan-review freezes slug and SHA for downstream phases", () => {
  const task = phase("plan-review").task;
  assert.match(task, /ctx_write\('openspec-freeze'/);
  assert.match(task, /recordedBy:'plan-review'/);
  assert.ok(task.includes("{args.blockerDir}/freeze.json"));
  assert.match(task, /Never record a valid freeze on BLOCK/);
  const expect = phase("plan-review").expect;
  assert.deepEqual(Object.keys(expect.properties).sort(), ["blockers", "verdict"]);
});

test("work-author implements only the frozen change", () => {
  const task = phase("work-author").task;
  assert.match(task, /ctx_read\('openspec-freeze'\)/);
  assert.match(task, /openspec instructions apply --change <slug> --json/);
  assert.match(task, /\{args\.freezeScript\} check/);
  assert.match(task, /MUST NOT write anything under `openspec\/changes\/<slug>\/`/);
  assert.match(task, /MUST NOT tick `- \[ \]` checkboxes in `tasks\.md`/);
  assert.match(task, /state:"blocked"/);
  assert.match(task, /post-work SHA/);
});

test("work-review asserts frozen SHA before and after and reruns both gates", () => {
  const task = phase("work-review").task;
  assert.match(task, /ctx_read\('openspec-freeze'\)/);
  assert.match(task, /as `before`/);
  assert.match(task, /as `after`/);
  assert.ok(task.includes("{args.gateCommand}"));
  assert.match(task, /openspec validate --all --strict/);
  assert.match(task, /git -C \{args\.issueCwd\} diff --name-only -- openspec\/changes\/<slug>\//);
  assert.match(task, /git -C \{args\.issueCwd\} status --porcelain --untracked-files=all -- openspec\/changes\/<slug>\//);
  assert.match(task, /`freeze\.files` as `before` baseline/);
  assert.match(task, /Matching SHA and unchanged file set PASS/);
  assert.match(task, /git-derived `drift` list is informational/);
  assert.match(task, /openspec instructions apply --change <slug> --json/);
  assert.match(task, /uncovered task/);
});

test("openspec-freeze is deterministic and detects drift", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openspec-freeze-"));
  const changeDir = path.join(root, "openspec", "changes", "sample-cycle");
  try {
    mkdirSync(path.join(changeDir, "specs", "sample"), { recursive: true });
    writeFileSync(path.join(changeDir, "proposal.md"), "why\n");
    writeFileSync(path.join(changeDir, "design.md"), "how\n");
    writeFileSync(path.join(changeDir, "tasks.md"), "- [ ] 1.1 work\n");
    writeFileSync(path.join(changeDir, "specs", "sample", "spec.md"), "## ADDED Requirements\n");

    const first = runFreeze(["sha", "--repo", root, "--slug", "sample-cycle"]);
    assert.equal(first.status, 0, first.stderr);
    const snapshot = JSON.parse(first.stdout);
    assert.equal(snapshot.slug, "sample-cycle");
    assert.deepEqual(snapshot.files, [
      "design.md",
      "proposal.md",
      "specs/sample/spec.md",
      "tasks.md",
    ]);
    const second = runFreeze(["sha", "--repo", root, "--slug", "sample-cycle"]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(second.stdout).sha256, snapshot.sha256);

    const same = runFreeze(["check", "--repo", root, "--slug", "sample-cycle", "--expected", snapshot.sha256]);
    assert.equal(same.status, 0, same.stdout);
    assert.deepEqual(JSON.parse(same.stdout), {
      ok: true,
      expected: snapshot.sha256,
      actual: snapshot.sha256,
      drift: [],
    });

    writeFileSync(path.join(changeDir, "proposal.md"), "why changed\n");
    const drifted = runFreeze(["sha", "--repo", root, "--slug", "sample-cycle"]);
    assert.equal(drifted.status, 0, drifted.stderr);
    assert.notEqual(JSON.parse(drifted.stdout).sha256, snapshot.sha256);

    const mismatch = runFreeze(["check", "--repo", root, "--slug", "sample-cycle", "--expected", snapshot.sha256]);
    assert.equal(mismatch.status, 1);
    const reported = JSON.parse(mismatch.stdout);
    assert.equal(reported.ok, false);
    assert.equal(reported.actual, JSON.parse(drifted.stdout).sha256);
    assert.ok(reported.drift.length > 0);

    const traversal = runFreeze(["sha", "--repo", root, "--slug", "../outside"]);
    assert.notEqual(traversal.status, 0);
    assert.match(traversal.stderr, /refused unsafe change slug/);
    assert.equal(existsSync(path.join(root, "outside")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("source skill documents the OpenSpec focus contract and absolute path rules", () => {
  assert.match(skill, /OpenSpec/);
  assert.match(skill, /FROZEN SPEC/);
  assert.match(skill, /заморозку/);
  assert.match(skill, /Человеческой фазы одобрения нет/);
  assert.match(skill, /Человеческое одобрение не добавляется/);
  assert.match(skill, /reset-blockers\.mjs/);
  assert.ok(skill.includes("{args.blockerDir}/plan.json"));
  assert.ok(skill.includes("{args.blockerDir}/work.json"));
  assert.match(skill, /`<slug>` берётся из `\{args\.openspecSlug\}`/);
  assert.match(skill, /только через `\{args\.planSeed\}`/);
  assert.match(skill, /обязателен и не\s*\nимеет machine-specific default/);
  assert.ok(skill.includes("{args.flowSource}"));
  assert.ok(!skill.includes(["D:/Documents/", "Repositories/pi-agile", "/docs/plans/taskflow-pilot/reset-blockers.mjs"].join("")));
  for (const arg of ["issueCwd", "blockerDir", "gateCommand", "freezeScript", "flowSource", "openspecSlug", "planSeed"]) {
    assert.ok(skill.includes(arg), `skill documents ${arg}`);
  }
  assert.match(skill, /абсолютными\s*\nпутями/);
  assert.match(skill, /release\.ps1 -Sync -SkipTests/);
  assert.match(skill, /taskflow/);
  assert.match(skill, /scope: "user"/);
  assert.match(skill, /action: "verify"/);
  assert.ok(!skill.includes("D:/tmp/agile-focus-blockers"), "no stale global blocker path in skill");
});

test("saved user-scope flow is content-equal to the source flow", () => {
  const savedPath = savedFlowPath();
  assert.ok(existsSync(savedPath), `saved flow missing: ${savedPath}`);
  assert.deepStrictEqual(readSavedFlow(), sourceFlow);
});

test("A5 save/verify has an executable call site", () => {
  const worker = phase("work-author");
  assert.ok(worker.tools.includes("taskflow"), "work-author can call taskflow");
  const saveCall = 'taskflow({ action: "save", name: "agile-focus", defineFile: "{args.flowSource}", scope: "user" })';
  const verifyCall = 'taskflow({ action: "verify", name: "agile-focus" })';
  assert.ok(worker.task.includes(saveCall), "exact save call is in the worker prompt");
  assert.ok(worker.task.includes(verifyCall), "exact verify call is in the worker prompt");
});

test("plan-author derives a distinct slug for each of two issue ids", () => {
  const task = phase("plan-author").task;
  assert.match(task, /derive `<slug>` from `\{args\.openspecSlug\}` when it is non-empty, otherwise from `\{args\.issue\}` by lowercasing, replacing every run outside `\[a-z0-9\]` with `-`, and trimming/i);
  const slugs = ["pi-agile-alpha-aaaa", "pi-agile-beta-bbbb"].map((issue) => {
    const prompt = render(task, issue, "");
    assert.ok(prompt.includes(`for issue ${issue}`));
    const renderedIssue = /for issue (pi-agile-[a-z]+-[a-z0-9]+)/.exec(prompt)[1];
    return deriveSlug(renderedIssue, "");
  });
  assert.deepEqual(slugs, ["pi-agile-alpha-aaaa", "pi-agile-beta-bbbb"]);
  assert.notEqual(slugs[0], slugs[1]);
  assert.equal(deriveSlug("PI_Agile.Beta!", ""), "pi-agile-beta");
  assert.equal(deriveSlug("pi-agile-beta-bbbb", "custom-slug"), "custom-slug");
});

test("generic flow, saved flow, skill and tests carry no issue-specific literals", () => {
  const backup = ["D:/tmp/", "agile-focus-backup-", "20261209_141917/"].join("");
  const worktree = ["openspec/changes/", "agile-focus-worktree", "/**"].join("");
  const otherIssueArtifacts = new RegExp(["another issue", "s? artifacts", "|other issue", "s? artifacts"].join(""));
  const corpus = genericContractText();
  for (const literal of [backup, worktree]) {
    assert.equal(corpus.includes(literal), false, `generic contract must not contain ${literal.slice(0, 16)}`);
  }
  assert.equal(otherIssueArtifacts.test(corpus), false, "no other-issue artifact rule in the generic contract");
  assert.match(skill, /`\{args\.planSeed\}`/);
  for (const id of ["plan-author", "plan-review", "work-author", "work-review"]) {
    assert.ok(phase(id).task.includes("{args.planSeed}"), `${id} points to planSeed for per-issue constraints`);
  }
});

test("portable OpenSpec arguments have no machine-specific defaults", () => {
  const { args } = sourceFlow;
  assert.equal(args.openspecSlug.type, "string");
  assert.equal(args.openspecSlug.default, "");
  for (const name of ["freezeScript", "flowSource"]) {
    assert.equal(args[name].type, "string");
    assert.equal(args[name].required, true);
    assert.equal(Object.hasOwn(args[name], "default"), false);
  }
  assert.ok(phase("plan-author").task.includes("node {args.freezeScript} sha"));
  assert.ok(phase("work-author").task.includes("node {args.freezeScript} check"));
  assert.ok(phase("work-review").task.includes("node {args.freezeScript} check"));
  assert.ok(skill.includes("{args.freezeScript}"));
  assert.ok(skill.includes("{args.flowSource}"));
  const defaults = JSON.stringify(args) + phase("work-author").task + skill + readFileSync(fileURLToPath(import.meta.url), "utf8");
  assert.equal(defaults.includes(["D:/Documents/", "Repositories/pi-agile"].join("")), false);
});
