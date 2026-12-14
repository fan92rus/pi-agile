// End-to-end tests for the release gate script (scripts/release-check.mjs).
//
// Each case builds a throwaway git repo shaped like pi-agile and runs the real gate against it with
// the three live-copy locations pointed into the temp dir. Nothing here touches the real Pi install.
//
// Why these cases: while building the gate two "false green" defects appeared (a verdict flag that
// overruled a non-empty problem list, and a PowerShell wrapper that returned 0 on failure). A gate
// that lies is worse than no gate, so the red paths are pinned first.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const gate = path.join(repoRoot, "scripts", "release-check.mjs");

const put = (root, rel, text) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const PLUGIN = `import { helper } from "./helper.ts";\nexport default function (pi) { return helper(pi); }\n`;
const HELPER = `export const helper = (pi) => pi;\n`;

/** Hermetic git: no system/global config, no prompts. One definition for the factory, the live clone and the gate. */
const gitEnvFor = (root) => ({ ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "gc"), GIT_TERMINAL_PROMPT: "0" });

/** `git` in `cwd` under the hermetic env. Every exit code is asserted: a failed commit can never pass
 *  for a successful one (it did once while writing these tests). Windows resource pressure
 *  (0xC0000142 STATUS_DLL_INIT_FAILED when concurrency=4 exhausts process slots, pi-agile-ftqk)
 *  retries bounded; any other non-zero status still fails the assertion — no blanket masking. */
const TRANSIENT_GIT_STATUS = new Set([3221225794]); // 0xC0000142
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const spawnGitTolerant = (args, opts) => {
  for (let attempt = 1; ; attempt += 1) {
    const r = spawnSync("git", args, opts);
    const transient = TRANSIENT_GIT_STATUS.has(r.status ?? -1)
      || ["ENOENT", "EAGAIN", "EMFILE", "ENFILE"].includes(r.error?.code);
    if (!transient || attempt >= 4) return r;
    sleepMs(150 * attempt);
  }
};
const gitIn = (root, cwd) => (...a) => {
  const r = spawnGitTolerant(a, { cwd, encoding: "utf8", env: gitEnvFor(root) });
  assert.equal(r.status, 0, `git ${a.join(" ")} in ${cwd}:\n${r.stderr}`);
  return r;
};

/** A minimal but structurally faithful pi-agile: package, plugin, skill, assets, changelog. */
function makeRepo(root, { version = "1.0.0", changelog, plugin = PLUGIN } = {}) {
  const repo = path.join(root, "repo");
  put(repo, "package.json", JSON.stringify({
    name: "pi-agile", version, type: "module",
    files: ["extensions", "skills", "docs/plans/taskflow-pilot/campaign", "docs/plans/taskflow-pilot/mvp"],
    pi: { extensions: ["./extensions"], skills: ["./skills"] },
  }));
  put(repo, "extensions/pi-agile/index.ts", plugin);
  put(repo, "extensions/pi-agile/helper.ts", HELPER);
  put(repo, "skills/agile-solve/SKILL.md", "---\nname: agile-solve\n---\n");
  put(repo, "docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs", "export const safeId = /x/;\nexport const parseFilesHint = () => ({});\nexport const codeFields = () => ({});\nexport function guardrailConflict() { return null; }\n");
  put(repo, "docs/plans/taskflow-pilot/mvp/flow.json", "{ \"phases\": [] }");
  put(repo, "docs/plans/taskflow-pilot/mvp/final-cycle.json", "{ \"phases\": [] }");
  put(repo, "docs/plans/taskflow-pilot/mvp/loop-flow.json", "{ \"phases\": [] }");
  put(repo, "docs/plans/taskflow-pilot/campaign/report.mjs", "export {};\n");
  put(repo, "CHANGELOG.md", changelog ?? `## ${version}\n\n### Added\n- initial\n`);
  put(repo, ".gitignore", ".pi/\n"); // as in the real repo: managed assets are agent-local, never tracked
  // A bare "origin" that is just another local repo: the gate must see ahead/behind honestly.
  const origin = path.join(root, "origin.git");
  const g = gitIn(root, repo);
  g("init", "--quiet", "--bare", "--initial-branch=main", origin);
  g("init", "--quiet", "--initial-branch=main");
  g("config", "user.email", "t@t"); g("config", "user.name", "t");
  g("remote", "add", "origin", origin);
  g("add", "."); g("commit", "--quiet", "-m", "init");
  g("push", "--quiet", "-u", "origin", "main");
  return { repo, g, commit: () => g("rev-parse", "--short", "HEAD").stdout.trim() };
}

/** A live Pi install: a clone of the dev repo, as Pi lays it out. */
function makeLive(root, repo) {
  const install = path.join(root, "live", "pi-agile");
  const r = spawnSync("git", ["clone", "--quiet", repo, install], { encoding: "utf8", env: gitEnvFor(root) });
  assert.equal(r.status, 0, r.stderr);
  const skill = path.join(root, "live", "agile-solve");
  fs.mkdirSync(skill, { recursive: true });
  for (const f of fs.readdirSync(path.join(repo, "skills", "agile-solve"))) fs.copyFileSync(path.join(repo, "skills", "agile-solve", f), path.join(skill, f));
  const managed = path.join(repo, ".pi", "taskflows", "tf");
  for (const dir of ["campaign", "mvp"]) fs.cpSync(path.join(repo, "docs", "plans", "taskflow-pilot", dir), path.join(managed, dir), { recursive: true });
  return { repo, install, skill, managed, gitIn: gitIn(root, install) };
}

function runGate(root, live, ...args) {
  // The gate must not depend on the caller's cwd. The directory has to EXIST: on Windows a
  // missing cwd makes spawnSync report ENOENT for the executable, not for the directory.
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere, { recursive: true });
  const r = spawnSync(process.execPath, [gate, "--repo", live.repo, "--skip-tests", ...args], {
    cwd: elsewhere,
    encoding: "utf8", timeout: 240_000,
    env: {
      ...process.env,
      PI_AGILE_LIVE_INSTALL: live.install, PI_AGILE_LIVE_SKILL: live.skill, PI_AGILE_LIVE_MANAGED: live.managed,
      ...gitEnvFor(root),
    },
  });
  // Surface a gate that did not even start, instead of failing later on a non-string.
  if (r.error) return { code: r.status, out: `GATE DID NOT START: ${r.error.message}`, layer: () => ({ ok: false, title: "gate did not start" }) };
  const out = r.stdout + r.stderr;
  const layer = (prefix) => {
    const m = new RegExp(`\\[( OK |FAIL|SKIP)\\] (${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]*)`).exec(out);
    return m
      ? { ok: m[1] === " OK ", skipped: m[1] === "SKIP", title: m[2] }
      : { ok: false, skipped: false, title: `(layer "${prefix}" not reported)` };
  };
  return { code: r.status, out, layer };
}

const T = () => fs.mkdtempSync(path.join(os.tmpdir(), "release-check-"));

test("green path: a committed, pushed, in-sync repo passes every layer and exits 0", () => {
  const root = T();
  try {
    const { repo } = makeRepo(root);
    const live = makeLive(root, repo);
    const r = runGate(root, live);
    for (const n of ["0 ", "1 ", "2 ", "4 ", "5 ", "7 "]) {
      assert.equal(r.layer(n).ok, true, `layer ${n} red:\n${r.out}`);
    }
    // --skip-tests: layers 3 and 6 did not run, so they must be reported as skipped, never as ok.
    for (const n of ["3 ", "6 "]) {
      const l = r.layer(n);
      assert.equal(l.skipped, true, `layer ${n} must be SKIP under --skip-tests:\n${r.out}`);
      assert.equal(l.ok, false, `layer ${n} must not read as ok:`);
    }
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /RELEASE CHECK PASSED: 6\/6 layers ok, 2 skipped \(not checked\)/);
    assert.doesNotMatch(r.out, /\[ OK \] (3 tests|6 live)/, "a skipped layer must never print OK");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 1: uncommitted work is red, lists the files, and blocks the copy comparison", () => {
  const root = T();
  try {
    const { repo } = makeRepo(root);
    const live = makeLive(root, repo);
    put(repo, "extensions/pi-agile/index.ts", PLUGIN + "// edit\n");
    const r = runGate(root, live);
    assert.equal(r.layer("1 ").ok, false);
    assert.match(r.out, /uncommitted: M extensions\/pi-agile\/index\.ts/);
    assert.match(r.out, /skipped: fix layer 1 first/, "a dirty tree is not one definite tree to compare");
    // An unchecked layer must not read as checked: [SKIP], and it is not counted among the ok layers.
    assert.match(r.out, /\[SKIP\] 4 copies/, "layer 4 must print SKIP, not OK, when it did not run");
    assert.doesNotMatch(r.out, /\[ OK \] 4 copies/);
    assert.match(r.out, /skipped \(not checked\)/);
    assert.equal(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 1: commits that exist only locally are red (push first), never silently accepted", () => {
  const root = T();
  try {
    const { repo, g } = makeRepo(root);
    const live = makeLive(root, repo);
    put(repo, "docs/notes.md", "local only\n");
    g("add", "."); g("commit", "--quiet", "-m", "unpushed");
    const r = runGate(root, live);
    assert.equal(r.layer("1 ").ok, false);
    assert.match(r.out, /ahead of origin by 1 commit\(s\): push first/);
    assert.equal(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 2: a dangling relative import and a broken JSON are both reported in one run", () => {
  const root = T();
  try {
    const { repo, g } = makeRepo(root);
    put(repo, "extensions/pi-agile/index.ts", 'import x from "./gone.ts";\nexport default x;\n');
    put(repo, "docs/plans/taskflow-pilot/mvp/flow.json", "{ not json");
    g("add", "."); g("commit", "--quiet", "-m", "broken"); g("push", "--quiet", "origin", "main");
    const r = runGate(root, { repo, install: path.join(root, "x"), skill: path.join(root, "y"), managed: path.join(root, "z") });
    assert.equal(r.layer("2 ").ok, false);
    assert.match(r.out, /index\.ts: import "\.\/gone\.ts" does not resolve/);
    assert.match(r.out, /flow\.json:/, "one red finding must not hide the other");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 4: every kind of live drift is named - stale clone, missing file, edited skill copy", () => {
  const root = T();
  try {
    const { repo, g, commit } = makeRepo(root);
    const live = makeLive(root, repo);
    // advance dev by one commit so the clone is one behind
    put(repo, "docs/plans/taskflow-pilot/campaign/report.mjs", "export const v = 2;\n");
    g("add", "."); g("commit", "--quiet", "-m", "dev moved on"); g("push", "--quiet", "origin", "main");
    // the live clone is stale by construction now; additionally edit its skill copy and delete a file
    put(live.skill, "SKILL.md", "---\nname: agile-solve\n---\nlocal edit\n");
    fs.rmSync(path.join(live.managed, "mvp", "scripts", "inline-leaf.mjs"));
    const r = runGate(root, live);
    assert.equal(r.layer("4 ").ok, false);
    assert.match(r.out, new RegExp(`live install HEAD ${commit()} is not what is installed|live install HEAD [0-9a-f]+ != dev HEAD ${commit()}`));
    assert.match(r.out, /differs:\s+agile-solve\/SKILL\.md|skill ~\/\.agents\/skills\/agile-solve: DRIFT/);
    assert.match(r.out, /missing in target:\s+mvp\/scripts\/inline-leaf\.mjs/);
    assert.equal(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 5: a plugin file left out of `files` is red even though it exists and is imported", () => {
  const root = T();
  try {
    const { repo, g } = makeRepo(root, { plugin: PLUGIN });
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
    pkg.files = ["extensions/pi-agile/index.ts", "skills", "docs"]; // helper.ts forgotten on purpose
    put(repo, "package.json", JSON.stringify(pkg));
    g("add", "."); g("commit", "--quiet", "-m", "forgot helper"); g("push", "--quiet", "origin", "main");
    const r = runGate(root, { repo, install: path.join(root, "x"), skill: path.join(root, "y"), managed: path.join(root, "z") });
    assert.equal(r.layer("5 ").ok, false);
    assert.match(r.out, /imports "\.\/helper\.ts" \(extensions\/pi-agile\/helper\.ts\) which is NOT shipped/);
    assert.match(r.out, /extensions: 1 file\(s\) not packed/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("layer 7: a duplicated changelog section is red, and --release with an unbumped version is red", () => {
  const root = T();
  try {
    const dup = "## 1.0.0\n\n### Fixed\n- a\n\n### Fixed\n- b\n";
    const { repo } = makeRepo(root, { changelog: dup });
    const live = makeLive(root, repo);
    const r = runGate(root, live);
    assert.equal(r.layer("7 ").ok, false);
    assert.match(r.out, /CHANGELOG: duplicate "### Fixed" under 1\.0\.0/);
    const rel = runGate(root, live, "--release", "1.1.0");
    assert.equal(rel.layer("7 ").ok, false);
    assert.match(rel.out, /--release 1\.1\.0: package\.json still says 1\.0\.0/);
    assert.equal(rel.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the skill copy is compared on its own: editing only ~/.agents/skills/agile-solve is red", () => {
  // Without this case the skill comparison is untested: in the combined-drift test above the
  // assertion also matches the INSTALL clone's skills difference, so removing the skill check there
  // left the suite green (found by mutation testing). Here nothing else drifts.
  const root = T();
  try {
    const { repo } = makeRepo(root);
    const live = makeLive(root, repo);
    put(live.skill, "SKILL.md", "---\nname: agile-solve\n---\nhand-edited\n");
    const r = runGate(root, live);
    assert.equal(r.layer("1 ").ok, true, "precondition: the repo itself is clean");
    assert.equal(r.layer("4 ").ok, false, `layer 4 must fail when only the skill copy was edited:\n${r.out}`);
    assert.match(r.out, /skill ~\/\.agents\/skills\/agile-solve: DRIFT/, "the skill copy must be named as a target");
    assert.equal(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("--sync converges a stale clone, an edited skill copy and stale managed assets; a second run is clean", () => {
  const root = T();
  try {
    const { repo, g, commit } = makeRepo(root);
    const live = makeLive(root, repo);
    put(repo, "skills/agile-solve/SKILL.md", "---\nname: agile-solve\n---\nv2\n");
    put(repo, "docs/plans/taskflow-pilot/campaign/report.mjs", "export const v = 2;\n");
    g("add", "."); g("commit", "--quiet", "-m", "dev v2"); g("push", "--quiet", "origin", "main");
    put(live.skill, "SKILL.md", "hand edit\n");
    put(live.managed, "campaign/old-generator.mjs", "// removed upstream\n");
    assert.equal(runGate(root, live).layer("4 ").ok, false, "precondition: drifted");

    const first = runGate(root, live, "--sync");
    assert.equal(first.layer("4 ").ok, true, first.out);
    assert.match(first.out, /git pull --ff-only origin main/);
    assert.equal(fs.readFileSync(path.join(live.skill, "SKILL.md"), "utf8"), "---\nname: agile-solve\n---\nv2\n");
    assert.equal(fs.readFileSync(path.join(repo, "docs/plans/taskflow-pilot/campaign/report.mjs"), "utf8"), fs.readFileSync(path.join(live.managed, "campaign/report.mjs"), "utf8"));
    assert.equal(fs.existsSync(path.join(live.managed, "campaign/old-generator.mjs")), false, "stale managed file is removed");
    const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: live.install, encoding: "utf8" }).stdout.trim();
    assert.equal(head, commit(), "live clone fast-forwarded to dev HEAD");

    const second = runGate(root, live);
    assert.equal(second.code, 0, "idempotent: nothing left to sync\n" + second.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("--sync refuses to fast-forward a clone with local commits and says so instead of forcing", () => {
  const root = T();
  try {
    const { repo, g } = makeRepo(root);
    const live = makeLive(root, repo);
    // a local commit in the live clone, then dev moves on: histories diverge
    put(live.install, "LOCAL.txt", "hand-made in the install\n");
    live.gitIn("config", "user.email", "t@t"); live.gitIn("config", "user.name", "t");
    live.gitIn("add", "."); live.gitIn("commit", "--quiet", "-m", "local");
    put(repo, "docs/notes.md", "dev\n");
    g("add", "."); g("commit", "--quiet", "-m", "dev"); g("push", "--quiet", "origin", "main");

    const r = runGate(root, live, "--sync");
    assert.equal(r.layer("4 ").ok, false);
    assert.match(r.out, /git pull FAILED/);
    assert.equal(fs.existsSync(path.join(live.install, "LOCAL.txt")), true, "local work in the install is never destroyed");
    assert.equal(r.code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the gate never depends on the caller's working directory", () => {
  const root = T();
  try {
    const { repo } = makeRepo(root);
    const live = makeLive(root, repo);
    assert.equal(runGate(root, live).code, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// k2eg.11 packaging-regression pin: campaign.ts imports the pilot-root builder and bakes
// flowSource = the pilot-root agile-focus.json (read by the nested flow's work-author taskflow
// save). Both live outside the shipped campaign/ and mvp/ subdirs, so if either drops out of
// `files` the installed plugin fails at layer 5 (unshipped import) or at runtime (missing
// flowSource). This asserts against the REAL package.json, not a fixture.
test("the real package.json ships the pilot-root flow dependencies", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.ok(Array.isArray(pkg.files), "package.json files must be an array");
  for (const required of [
    "docs/plans/taskflow-pilot/agile-focus-worktree.ts",
    "docs/plans/taskflow-pilot/agile-focus.json",
  ]) {
    assert.ok(pkg.files.includes(required), `package.json files must ship ${required}`);
  }
});
