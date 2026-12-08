// release-check.mjs — the release gate for pi-agile. Logic lives here (testable with node --test);
// release.ps1 is only the Windows entry point.
//
//   node scripts/release-check.mjs                   check only, changes nothing (default)
//   node scripts/release-check.mjs --sync            repair the live copies, then re-check
//   node scripts/release-check.mjs --release X.Y.Z   verify a release at version X.Y.Z (strict)
//   node scripts/release-check.mjs --skip-tests      faster iteration: layers 3 and 6 are skipped
//
// Layers (each reports independently; one red layer never hides another):
//   1 tree        the dev repo is committed and matches origin
//   2 static      syntax, JSON and every relative import of the plugin resolves
//   3 tests       npm run test:serial (the full suite, one worker, deterministic)
//   4 copies      dev repo == live Pi install == skill copy == managed .pi/taskflows/tf
//   5 package     everything the plugin imports is inside `npm pack` (ships after install)
//   6 live        a real RPC campaign launched from the LIVE install, not from a staging copy
//   7 integrity   package.json version == CHANGELOG, no duplicated sections, br sync --flush-only committed
//
// --sync changes files outside the repo (the Pi install and the skill copy). It is opt-in.
// Exit code: 0 all green, 1 at least one layer failed, 2 the gate itself could not run.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkChangelog, checkImports, compareTrees, describeTree, gitState, listFiles, makeReporter,
  mirrorTree, packedFiles, readJson, run, runNpm,
} from "./release-lib.mjs";

// The repo under test. Default: the repo this script lives in. --repo points the gate at another
// checkout, which is how tests/release-check.test.mjs exercises the real gate on throwaway repos.
const argv = process.argv.slice(2);
const value = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const repoArg = value("--repo");
const repo = path.resolve(repoArg ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const SYNC = argv.includes("--sync");
const RELEASE = value("--release");
const SKIP_TESTS = argv.includes("--skip-tests");
const HOME = os.homedir();

// Where the live copies are. Overridable for tests through the environment.
const live = {
  install: process.env.PI_AGILE_LIVE_INSTALL ?? path.join(HOME, ".pi", "agent", "git", "github.com", "fan92rus", "pi-agile"),
  skill: process.env.PI_AGILE_LIVE_SKILL ?? path.join(HOME, ".agents", "skills", "agile-solve"),
  managed: process.env.PI_AGILE_LIVE_MANAGED ?? path.join(repo, ".pi", "taskflows", "tf"),
};
const installDirs = ["extensions", "skills", "docs/plans/taskflow-pilot/campaign", "docs/plans/taskflow-pilot/mvp"];
const pilotDir = path.join(repo, "docs", "plans", "taskflow-pilot");
const isAsset = (f) => f.startsWith("campaign/") || f.startsWith("mvp/");
const flowJson = ["docs/plans/taskflow-pilot/mvp/flow.json", "docs/plans/taskflow-pilot/mvp/final-cycle.json", "docs/plans/taskflow-pilot/mvp/loop-flow.json"];

const pkg = readJson(path.join(repo, "package.json"));
if (!pkg.ok) { console.error(`release-check: package.json unreadable: ${pkg.error}`); process.exit(2); }
const version = RELEASE ?? pkg.value.version;

const R = makeReporter();
R.layer("0 input", { ok: true }, [`repo ${repo}`, `version ${version}`, `mode ${RELEASE ? "release" : SYNC ? "sync" : "check"}${SKIP_TESTS ? " (tests skipped)" : ""}`]);

// --- 1 tree ---------------------------------------------------------------------------------------------------------
const state = gitState(repo);
const treeProblems = [
  ...(state.ok ? [] : [state.error]),
  ...(state.ok ? state.dirty.slice(0, 20).map((d) => `uncommitted: ${d}`) : []),
  ...(state.ahead > 0 ? [`ahead of origin by ${state.ahead} commit(s): push first`] : []),
  ...(state.behind > 0 ? [`behind origin by ${state.behind} commit(s): pull first`] : []),
  ...(RELEASE && state.ok && !state.noUpstream && state.branch !== "main" ? [`release must be cut from main, not ${state.branch}`] : []),
];
R.layer("1 tree: committed and in sync with origin", { ok: state.ok && treeProblems.length === 0, problems: treeProblems },
  state.ok ? [`HEAD ${state.head} on ${state.branch}; uncommitted ${state.dirty.length}, ahead ${Number.isNaN(state.ahead) ? "?" : state.ahead}, behind ${Number.isNaN(state.behind) ? "?" : state.behind}`] : []);
const treeClean = state.ok && state.dirty.length === 0;

// --- 2 static -------------------------------------------------------------------------------------------------------
const under = (dir, keep) => listFiles(path.join(repo, ...dir.split("/"))).filter(keep).map((f) => path.join(repo, ...dir.split("/"), f));
const sourceFiles = [
  ...under("extensions", (f) => /\.(ts|mjs|js)$/.test(f)),
  ...under("workflows", () => true),
  ...under("docs/plans/taskflow-pilot/campaign", (f) => f.endsWith(".mjs")),
  ...under("docs/plans/taskflow-pilot/mvp/scripts", () => true),
];
const statics = { ok: true, problems: [] };
for (const rel of flowJson) {
  const j = readJson(path.join(repo, ...rel.split("/")));
  if (!j.ok) { statics.problems.push(`${rel}: ${j.error}`); }
}
// .mjs files are syntax-checked here; the TypeScript plugin is proven by really loading it (layer 6).
for (const file of sourceFiles.filter((f) => f.endsWith(".mjs"))) {
  const r = run(process.execPath, ["--check", file], { timeout: 30_000 });
  if (r.code !== 0) statics.problems.push(`${path.relative(repo, file)}: ${(r.stderr || r.stdout).trim().split("\n").filter((l) => /Error/.test(l))[0] ?? `exit ${r.code}`}`);
}
// Every relative import of the plugin and the leaf scripts must resolve to a real file.
const imports = checkImports(sourceFiles.filter((f) => /\.(mjs|ts)$/.test(f)));
statics.problems.push(...imports.problems);
statics.ok = statics.problems.length === 0;
R.layer("2 static: syntax, JSON, relative imports", statics, statics.ok ? [`${sourceFiles.length} source files, ${flowJson.length} flow JSON, ${imports.checked} relative imports resolve`] : []);

// --- 3 tests --------------------------------------------------------------------------------------------------------
// Serial on purpose. The suite spawns real `pi` processes and live campaigns; at --test-concurrency=4 they starve
// each other and one of them fails intermittently (measured twice: the RPC campaign launch and the supervisor
// bridge, each green standalone). A release gate that reds for scheduling reasons teaches the operator to ignore
// it, and both failures were unreproducible in isolation. ~250 s serial is the honest price.
if (SKIP_TESTS) R.layer("3 tests: npm run test:serial", { ok: true, skipped: true }, ["skipped by --skip-tests"]);
else {
  const t = runNpm(["run", "test:serial"], { cwd: repo, timeout: 900_000 });
  const failed = Number((/^# fail (\d+)/m.exec(t.stdout) ?? [])[1] ?? NaN);
  const passed = Number((/^# pass (\d+)/m.exec(t.stdout) ?? [])[1] ?? NaN);
  const problems = [t.notFound ? t.stderr : `exit ${t.code}${t.timedOut ? " (timeout)" : ""}; pass=${Number.isNaN(passed) ? "?" : passed} fail=${Number.isNaN(failed) ? "?" : failed}`];
  R.layer("3 tests: npm run test:serial", t.code === 0 && failed === 0 ? { ok: true } : { ok: false, problems: [
    ...problems, ...t.stdout.split("\n").filter((l) => /^not ok /.test(l)).slice(0, 20),
  ] }, [`pass ${passed}, fail ${failed}`]);
}

// --- 4 copies -------------------------------------------------------------------------------------------------------
// The live Pi install is a git clone (moved with git, never by copying over it). The skill copy
// and the managed assets are plain files (mirrored). Compare CONTENT, never mtimes.
function measureCopies() {
  const problems = [], info = [];
  const g = gitState(live.install);
  const p = readJson(path.join(live.install, "package.json"));
  info.push(`live install: ${p.ok ? `v${p.value.version}` : "package.json unreadable"}, HEAD ${g.ok ? g.head : "no git"}, dirty ${g.ok ? g.dirty.length : "?"}`);
  if (!g.ok) problems.push(`live install is not a git repo: ${g.error}`);
  else {
    if (g.dirty.length) problems.push(`live install has ${g.dirty.length} uncommitted change(s): ${g.dirty.slice(0, 3).join(", ")}`);
    if (g.head !== state.head) problems.push(`live install HEAD ${g.head} != dev HEAD ${state.head}`);
  }
  for (const dir of installDirs) {
    const v = compareTrees(path.join(repo, ...dir.split("/")), path.join(live.install, ...dir.split("/")));
    const lines = describeTree(`live/${dir}`, v, 4);
    info.push(lines[0]);
    if (!v.ok) problems.push(...lines.slice(1));
  }
  // Managed assets: INSTALL.json is the installer's own stamp; files it preserved as local edits
  // are intentional and are reported, not failed on.
  const m = compareTrees(pilotDir, live.managed, { filter: isAsset });
  const stamp = readJson(path.join(live.managed, "INSTALL.json"));
  const preserved = new Set(stamp.ok && Array.isArray(stamp.value.conflicts) ? stamp.value.conflicts : []);
  const real = { ...m, extra: m.extra.filter((f) => f !== "INSTALL.json" && !preserved.has(f)) };
  real.ok = real.missing.length === 0 && real.different.length === 0 && real.extra.length === 0;
  const mLines = describeTree("managed .pi/taskflows/tf", real, 4);
  info.push(mLines[0]);
  if (!real.ok) problems.push(...mLines.slice(1));
  // The skill copy is a plain mirror that anyone (or any agent) may hand-edit. It must be compared
  // on its own: it is not part of the install clone, so the per-directory loop above never sees it.
  const s = compareTrees(path.join(repo, "skills", "agile-solve"), live.skill);
  const sLines = describeTree("skill ~/.agents/skills/agile-solve", s, 4);
  info.push(sLines[0]);
  if (!s.ok) problems.push(...sLines.slice(1));
  if (stamp.ok && stamp.value.version !== version) info.push(`    stamp is v${stamp.value.version} (dev ${version}); a session start refreshes it`);
  return { problems, info };
}

function syncCopies() {
  const actions = [];  const g = gitState(live.install);
  if (g.ok) {
    const branch = g.branch || "main";
    const pull = run("git", ["pull", "--ff-only", "origin", branch], { cwd: live.install, timeout: 120_000 });
    actions.push(pull.code === 0
      ? `git pull --ff-only origin ${branch}: ${(pull.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "up to date").slice(0, 100)}`
      : `git pull FAILED: ${(pull.stderr.trim() || pull.stdout.trim()).split("\n")[0]}`);
  } else actions.push("live install is not a git clone: skipped, repair it manually");
  const m = mirrorTree(pilotDir, live.managed, { filter: isAsset });
  actions.push(m.ok ? `managed assets: ${m.actions.length} change(s)` : `managed assets: ${m.error}`);
  actions.push(...m.actions.slice(0, 6).map((a) => `    ${a}`));
  // Pi runs npm install after reconciling a git package, and the plugin cannot load
  // "pi-taskflow/host" without the vendored dependency. Only do it when the package actually has
  // dependencies: otherwise npm would CREATE a package-lock.json and leave the fresh clone dirty,
  // which the post-sync measurement would rightly report as a sync that did not converge.
  const livePkg = readJson(path.join(live.install, "package.json"));
  if (livePkg.ok && Object.keys(livePkg.value.dependencies ?? {}).length) {
    const install = runNpm(["install", "--no-audit", "--no-fund"], { cwd: live.install, timeout: 900_000 });
    const lastLine = (install.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "").slice(0, 100);
    actions.push(install.code === 0
      ? `npm install: ${lastLine || "up to date"}`
      : `npm install FAILED: ${(install.stderr.trim() || install.stdout.trim()).split("\n").filter(Boolean)[0] ?? "see output"}`);
    if (install.code !== 0) problemsAfterSync = true;
  }
  const s = mirrorTree(path.join(repo, "skills", "agile-solve"), live.skill);
  actions.push(s.ok ? `skill copy: ${s.actions.length} change(s)` : `skill copy: ${s.error}`);
  actions.push(...s.actions.map((a) => `    ${a}`));
  return actions;
}

let copyProblems = [], copyLines = [], problemsAfterSync = false, copiesSkipped = false;
if (treeClean) {
  let measured = measureCopies();
  copyLines.push(...measured.info);
  if (SYNC) {
    copyLines.push(...syncCopies().map((a) => `  sync> ${a}`));
    measured = measureCopies(); // a sync that does not converge is a failed sync
    copyLines.push("  after sync:", ...measured.info.map((l) => `    ${l}`));
  }
  copyProblems = measured.problems;
  if (problemsAfterSync) copyProblems.push("npm install in the live install failed: the installed plugin cannot load its vendored dependencies");
} else {
  copyLines.push("skipped: fix layer 1 first (a dirty tree is not one definite tree to compare against)");
  copiesSkipped = true;
}
R.layer(SYNC ? "4 copies: dev == live install == skill == managed (sync)" : "4 copies: dev == live install == skill == managed",
  { ok: copyProblems.length === 0, problems: copyProblems, skipped: copiesSkipped }, copyLines);

// --- 5 package ------------------------------------------------------------------------------------------------------
// A file can exist in the repo, be imported, and still not ship: `files` in package.json forgot
// it. That only fails AFTER installation, so prove the tarball here.
const pack = packedFiles(repo);
const packSet = new Set(pack.files.map((f) => f.replace(/\\/g, "/")));
const packProblems = [];
if (!pack.ok) packProblems.push(`npm pack failed: ${pack.error}`);
for (const must of ["extensions/pi-agile/index.ts", "skills/agile-solve/SKILL.md", "package.json"]) {
  if (pack.ok && !packSet.has(must)) packProblems.push(`npm pack does not include ${must}`);
}
const shippedImports = checkImports(sourceFiles.filter((f) => f.startsWith(path.join(repo, "extensions"))),
  { shipped: { root: repo, includes: (rel) => packSet.has(rel) } });
packProblems.push(...shippedImports.problems);
for (const dir of installDirs) {
  const notPacked = listFiles(path.join(repo, ...dir.split("/"))).filter((f) => !packSet.has(`${dir}/${f}`));
  if (notPacked.length) packProblems.push(`${dir}: ${notPacked.length} file(s) not packed, e.g. ${notPacked[0]}`);
}
R.layer("5 package: everything the plugin imports ships", pack.ok && packProblems.length === 0 ? { ok: true } : { ok: false, problems: packProblems },
  pack.ok ? [`${packSet.size} files in the tarball; ${shippedImports.checked} plugin imports resolve inside it`] : []);

// --- 6 live ---------------------------------------------------------------------------------------------------------
// The campaign RPC test stages a COPY of the repo and proves the dev tree works. It does not prove
// the INSTALLED plugin works (2026-12-01: the live install was 261 commits behind while every test
// was green). PI_AGILE_PLUGIN_ROOT makes the test load the plugin from the live install instead.
if (SKIP_TESTS) R.layer("6 live: campaign launched from the installed plugin", { ok: true, skipped: true }, ["skipped by --skip-tests"]);
else if (!fs.existsSync(path.join(live.install, "extensions", "pi-agile", "index.ts"))) {
  R.layer("6 live: campaign launched from the installed plugin", { ok: false, problems: [`live plugin missing: ${path.join(live.install, "extensions", "pi-agile", "index.ts")}`] });
} else {
  const r = run(process.execPath, ["--test", path.join(repo, "tests", "pi-rpc-campaign-launch.test.mjs")], {
    cwd: repo, timeout: 300_000, env: { PI_AGILE_PLUGIN_ROOT: live.install },
  });
  const failed = Number((/^# fail (\d+)/m.exec(r.stdout) ?? [])[1] ?? NaN);
  R.layer("6 live: campaign launched from the installed plugin", r.code === 0 && failed === 0 ? { ok: true } : { ok: false, problems: [
    `exit ${r.code}, fail=${failed}${r.timedOut ? " (timeout)" : ""}`,
    ...r.stdout.split("\n").filter((l) => /^not ok |^\s+(error|message|expected|actual):/.test(l)).slice(0, 12),
  ] }, [`plugin under test: ${live.install}`]);
}

// --- 7 integrity ----------------------------------------------------------------------------------------------------
const integrity = { ok: true, problems: [] };
let vendorInfo = "";
const changelog = fs.readFileSync(path.join(repo, "CHANGELOG.md"), "utf8");
const cl = checkChangelog(changelog, version);
integrity.problems.push(...cl.problems.map((p) => `CHANGELOG: ${p}`));
if (RELEASE && pkg.value.version !== RELEASE) {
  integrity.problems.push(`--release ${RELEASE}: package.json still says ${pkg.value.version}; bump it and add a "## ${RELEASE}" changelog section first`);
}
const beadsDirty = state.ok ? state.dirty.filter((d) => d.includes(".beads/")) : [];
if (beadsDirty.length) integrity.problems.push(`br sync --flush-only not committed: ${beadsDirty.join(", ")}`);
if (!(pkg.value.pi?.extensions?.length === 1) || !(pkg.value.pi?.skills?.length === 1)) integrity.problems.push("package.json: pi.extensions and pi.skills must list exactly one entry each");
// The vendored Taskflow tarballs are a committed build artifact: if the fork moved on and nobody
// re-ran `npm run vendor`, the release would ship old Taskflow code (pi-agile-1e6). A repo that
// does not vendor anything (e.g. a test fixture) simply has nothing to verify.
if (!fs.existsSync(path.join(repo, "vendor"))) {
  vendorInfo = "no vendor/ in this repo: nothing vendored to verify";
} else if (!treeClean) {
  integrity.problems.push("vendor check skipped: fix layer 1 first");
} else {
  const vendored = run(process.execPath, [path.join(repo, "scripts", "vendor-taskflow.mjs"), "--check"], { cwd: repo, timeout: 600_000 });
  if (vendored.code !== 0) {
    integrity.problems.push(`vendor/: committed tarballs are not a fresh build of the Taskflow fork:\n${(vendored.stdout + vendored.stderr).trim().split("\n").filter((l) => /^\s+- /.test(l)).join("\n") || "run npm run vendor"}`);
  } else vendorInfo = "vendor/ matches a fresh build of the fork";
}
integrity.ok = integrity.problems.length === 0;
R.layer(`7 integrity: version ${version}, changelog, br sync --flush-only`, integrity, cl.ok ? [`newest changelog section ${cl.versions[0]}, ${cl.versions.length} sections`].concat(vendorInfo ? [vendorInfo] : []) : (vendorInfo ? [vendorInfo] : []));

process.exit(R.summary().length ? 1 : 0);
