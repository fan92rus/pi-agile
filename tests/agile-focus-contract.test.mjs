import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { contractShapeErrors, contractViolations } from "taskflow-core/contract";

const flowPath = new URL("../docs/plans/taskflow-pilot/agile-focus.json", import.meta.url);
const flow = JSON.parse(readFileSync(flowPath, "utf8"));
const phase = (id) => flow.phases.find((p) => p.id === id);
const resetScript = fileURLToPath(new URL("../docs/plans/taskflow-pilot/reset-blockers.mjs", import.meta.url));

test("agile-focus review gates keep only verdict and blockers in the output contract", () => {
  for (const id of ["plan-review", "work-review"]) {
    const expect = phase(id).expect;
    assert.deepEqual(contractShapeErrors(expect), [], `${id}: expect shape`);
    assert.deepEqual(Object.keys(expect.properties).sort(), ["blockers", "verdict"], `${id}: informational fields are not validated`);
    assert.deepEqual(expect.required, ["verdict", "blockers"], `${id}: required fields unchanged`);
    assert.equal(expect.properties.blockers.items.type, "object", `${id}: blockers remain structured`);
    assert.deepEqual(expect.properties.blockers.items.required, ["item", "evidence"], `${id}: blocker item and evidence are required (schema matches the prompt's single-string evidence rule)`);
    // Smoke campaign mxhvg46p died at $.blockers[0].evidence (object instead of string): the
    // prompt must pin evidence as a single string, matching the expect schema's type.
    assert.ok(phase(id).task.includes("a SINGLE string"), `${id}: prompt must pin evidence as a single string`);
  }
});

test("agile-focus review gates accept object and string minors/checks without weakening blockers", () => {
  for (const id of ["plan-review", "work-review"]) {
    const expect = phase(id).expect;
    const objectForm = {
      verdict: "pass",
      blockers: [],
      minors: [{ item: "citation", evidence: "file:12" }],
      checks: [{ name: "unit", ok: true }],
    };
    const stringForm = { verdict: "pass", blockers: [], minors: ["citation"], checks: ["unit ok"] };
    assert.deepEqual(contractViolations(objectForm, expect), [], `${id}: object informational fields`);
    assert.deepEqual(contractViolations(stringForm, expect), [], `${id}: string informational fields`);

    const stringBlocker = { verdict: "block", blockers: ["not structured"] };
    assert.ok(contractViolations(stringBlocker, expect).length > 0, `${id}: string blockers must still fail`);
    const evidenceLessBlocker = { verdict: "block", blockers: [{ item: "no evidence" }] };
    assert.ok(contractViolations(evidenceLessBlocker, expect).length > 0, `${id}: blocker without evidence must fail`);
  }
});

test("agile-focus agent phases search with ffgrep/fffind, never bash grep/find", () => {
  // Eval pi-agile-zzjd (D:/tmp/toolchoice-proto, qwen4-35b-a3b:xhigh x3): the old
  // "Tool choice" sentence told children to search with grep/find via bash,
  // overriding the enforcement header; content-hard ran 22 bash content-greps.
  // The fixed wording cut that to 4 without losing task success.
  for (const id of ["plan-author", "plan-review", "work-author", "work-review"]) {
    const task = phase(id).task;
    assert.doesNotMatch(task, /search content and paths with grep\/find via bash/, `${id}: no bash grep/find search instruction`);
    assert.match(task, /search file contents and paths with ffgrep\/fffind - never with bash grep\/find/, `${id}: ffgrep/fffind search rule`);
    assert.match(task, /grep is allowed only to filter the stdout of a command you just ran/, `${id}: stdout-filter exception stated`);
    // br pi-agile-g6wy.1: the exception must also cover the log file a command just wrote via
    // stdout redirection (work-review greps its own test log), while repo-file search stays banned.
    assert.match(task, /or the log file that command just wrote via stdout redirection/, `${id}: redirected-log exception stated`);
    assert.match(task, /searching repository files or paths with bash grep\/find stays banned/, `${id}: repo-file search ban restated`);
    assert.ok(phase(id).tools.includes("ffgrep") && phase(id).tools.includes("fffind"), `${id}: ffgrep/fffind whitelisted`);
  }
});

test("agile-focus reviews overwrite the blackboard blockers key on PASS (no stale audit file)", () => {
  // Observed 2026-12-22 in browser4agent-host focus run mxyhmvze (br pi-agile-qs2t): a failed
  // attempt's blockers stayed in findings/work-review.json after retries passed, so the audit
  // file read as a failed round. board_write is last-write-wins, so PASS must write '[]'.
  const workReview = phase("work-review").task;
  assert.match(workReview, /On PASS, FIRST call `board_write\('work-blockers', '\[\]'\)` unconditionally/, "work-review: PASS clears the blockers key");
  assert.match(workReview, /last-write-wins per key/, "work-review: the mechanism is stated");
  const planReview = phase("plan-review").task;
  assert.match(planReview, /On PASS, FIRST call `board_write\('plan-blockers', '\[\]'\)` unconditionally/, "plan-review: PASS clears the blockers key");
});

test("agile-focus agent phases carry the jnbs search-scope and time rules (ported from merge-agent)", () => {
  // Observed 2026-12-22 in browser4agent-host-ep4 plan-author: the agent
  // scanned /c/Users/user, /d/tmp, /d/Documents with bash find looking for
  // model artifacts named in a design doc, and three find processes piled
  // up. fffind/ffgrep index the repository only, so a scope rule (not a
  // tool rule) is what blocks the filesystem scan.
  for (const id of ["plan-author", "plan-review", "work-author", "work-review"]) {
    const task = phase(id).task;
    assert.match(task, /Search-scope rule \(owner 2026-12-18, br pi-agile-jnbs, ported to focus phases\)/, `${id}: search-scope rule present`);
    assert.match(task, /your search scope is EXACTLY the issue workspace \{args\.issueCwd\} and the repository it is a worktree of/, `${id}: scope is issueCwd + its repository`);
    assert.match(task, /never grep, find or list outside them/, `${id}: no grep/find/list outside scope`);
    assert.match(task, /located only in the directory the task or spec names for it, never by scanning the filesystem/, `${id}: outside-repo artifacts only via the named directory`);
    assert.match(task, /treat the artifact as absent, record that, and continue/, `${id}: unnamed artifact treated as absent`);
    assert.match(task, /Time rule: every bash call carries an explicit timeout; search commands get at most 60 seconds/, `${id}: time rule present`);
    assert.match(task, /abandoned, not retried, and not relaunched in parallel/, `${id}: timed-out command abandoned, not relaunched`);
  }
});

test("agile-focus reviewer prompts say informational fields are unvalidated", () => {
  for (const id of ["plan-review", "work-review"]) {
    const task = phase(id).task;
    assert.match(task, /`minors` and `checks` are informational only and may be strings or objects/, `${id}: prompt documents unvalidated fields`);
    assert.match(task, /blockers.*MUST contain objects/, `${id}: prompt still requires structured blockers`);
  }
});

test("agile-focus paths are explicit and independent of the run cwd", () => {
  assert.ok(flow.args.blockerDir, "blockerDir is a required flow argument");
  assert.deepEqual(phase("work-gates").run, ["git", "-C", "{args.issueCwd}", "diff", "--check"]);
  const raw = JSON.stringify(flow);
  assert.ok(!raw.includes("D:/tmp/agile-focus-blockers"), "no global blocker path remains");
  for (const [id, file] of [["plan-author", "plan.json"], ["plan-review", "plan.json"], ["work-author", "work.json"], ["work-review", "work.json"]]) {
    const task = phase(id).task;
    assert.ok(task.includes(`{args.blockerDir}/${file}`), `${id}: blocker mirror uses blockerDir`);
  }
  assert.ok(phase("work-review").task.includes("git -C {args.issueCwd} diff"), "work reviewer inspects the target repo diff");
});

test("reset-blockers removes only an issue dir under .pi/agile-focus-blockers", () => {
  const root = mkdtempSync(path.join(tmpdir(), "agile-focus-reset-"));
  try {
    const dir = path.join(root, ".pi", "agile-focus-blockers", "issue-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "plan.json"), "stale");
    const out = execFileSync(process.execPath, [resetScript, dir], { encoding: "utf8" });
    assert.match(out, /BLOCKERS_RESET/);
    assert.equal(existsSync(dir), false, "stale issue dir was removed");

    const outside = path.join(root, "outside");
    mkdirSync(outside, { recursive: true });
    const sentinel = path.join(outside, "keep.txt");
    writeFileSync(sentinel, "keep");
    assert.throws(() => execFileSync(process.execPath, [resetScript, outside], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    assert.equal(existsSync(sentinel), true, "unsafe path was refused without deleting anything");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
