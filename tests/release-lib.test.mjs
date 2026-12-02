// Unit tests for the release gate engine (scripts/release-lib.mjs). Every case below is a real
// failure mode met while building the gate on 2026-12-01: a commit without an mtime change,
// CRLF checkouts, a file imported but not shipped, duplicate changelog sections, an empty source
// that must never wipe a live install.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  checkChangelog, checkImports, compareTrees, describeTree, dropVendoredFromInstall, gitState, listFiles,
  makeReporter, mirrorTree, readJson, run, runNpm, VENDORED_PACKAGES,
} from "../scripts/release-lib.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "release-lib-"));
const put = (root, rel, text) => {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const rm = (root) => fs.rmSync(root, { recursive: true, force: true });

test("listFiles: nested, sorted, posix separators, missing dir is empty", () => {
  const root = tmp();
  put(root, "b/z.txt", "1"); put(root, "a/y.txt", "2"); put(root, "c.txt", "3");
  assert.deepEqual(listFiles(root), ["a/y.txt", "b/z.txt", "c.txt"]);
  assert.deepEqual(listFiles(path.join(root, "nope")), []);
  rm(root);
});

test("compareTrees: content, not mtime - a touched-but-identical file is not drift", () => {
  const src = tmp(), dst = tmp();
  put(src, "a.js", "x"); put(dst, "a.js", "x");
  const later = new Date(Date.now() + 3600_000);
  fs.utimesSync(path.join(dst, "a.js"), later, later);
  assert.equal(compareTrees(src, dst).ok, true);
  put(dst, "a.js", "y");
  const v = compareTrees(src, dst);
  assert.equal(v.ok, false);
  assert.deepEqual(v.different, ["a.js"]);
  put(dst, "extra.txt", "e"); put(src, "new.txt", "n");
  const w = compareTrees(src, dst);
  assert.deepEqual([w.missing, w.extra], [["new.txt"], ["extra.txt"]]);
  rm(src); rm(dst);
});

test("compareTrees: CRLF vs LF is EOL-only, reported but not drift", () => {
  const src = tmp(), dst = tmp();
  put(src, "a.md", "one\r\ntwo\r\n");
  put(dst, "a.md", "one\ntwo\n");
  const v = compareTrees(src, dst);
  assert.equal(v.ok, true);
  assert.deepEqual(v.eol, ["a.md"]);
  assert.match(describeTree("x", v)[0], /EOL-only/);
  rm(src); rm(dst);
});

test("compareTrees: the filter applies to both sides; out-of-scope target files are not 'extra'", () => {
  const src = tmp(), dst = tmp();
  put(src, "campaign/a.mjs", "1"); put(src, "notes.md", "n");
  put(dst, "campaign/a.mjs", "1"); put(dst, "INSTALL.json", "{}"); put(dst, "campaign/local.md", "kept");
  const v = compareTrees(src, dst, { filter: (f) => f.startsWith("campaign/") && f.endsWith(".mjs") });
  assert.equal(v.ok, true, "paths outside the filter are ignored on BOTH sides");
  assert.deepEqual(v.extra, [], "an out-of-filter target file is not 'extra'");
  assert.deepEqual(v.missing, []);
  assert.equal(v.same, 1);
  const gone = compareTrees(src, path.join(dst, "absent"));
  assert.equal(gone.ok, false);
  assert.deepEqual(gone.missingDir, ["target"]);
  rm(src); rm(dst);
});

test("mirrorTree: repairs missing/different/extra and is a no-op afterwards", () => {
  const src = tmp(), dst = tmp();
  put(src, "a.js", "new"); put(src, "d/b.js", "b");
  put(dst, "a.js", "old"); put(dst, "stale.js", "s");
  const dry = mirrorTree(src, dst, { dryRun: true });
  assert.equal(dry.actions.length, 3);
  assert.equal(fs.readFileSync(path.join(dst, "a.js"), "utf8"), "old", "dry run changes nothing");
  const done = mirrorTree(src, dst);
  assert.deepEqual(done.actions.sort(), ["add d/b.js", "remove stale.js", "update a.js"].sort());
  assert.equal(fs.existsSync(path.join(dst, "stale.js")), false);
  assert.equal(compareTrees(src, dst).ok, true, "converged");
  assert.deepEqual(mirrorTree(src, dst).actions, [], "idempotent");
  rm(src); rm(dst);
});

test("mirrorTree: an empty or missing source never wipes the target", () => {
  const src = tmp(), dst = tmp();
  put(dst, " precious.js", "keep"); put(dst, "precious.js", "keep");
  fs.rmSync(path.join(dst, " precious.js"));
  const empty = mirrorTree(src, dst);
  assert.equal(empty.ok, false);
  assert.equal(fs.readFileSync(path.join(dst, "precious.js"), "utf8"), "keep");
  assert.equal(mirrorTree(path.join(src, "missing"), dst).ok, false);
  rm(src); rm(dst);
});

test("checkChangelog: a duplicated section under one version is a defect (pi-agile 0.2.10)", () => {
  const bad = "## 0.2.10\n\n### Fixed\n- a\n\n### Fixed\n- b\n\n## 0.2.9\n\n### Added\n- c\n";
  const v = checkChangelog(bad, "0.2.10");
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, ['duplicate "### Fixed" under 0.2.10']);
  assert.deepEqual(v.versions, ["0.2.10", "0.2.9"]);
  const good = "## 0.2.11\n\n### Fixed\n- a\n\n### Changed\n- b\n";
  assert.equal(checkChangelog(good, "0.2.11").ok, true);
  const stale = checkChangelog(good, "0.2.10");
  assert.equal(stale.ok, false);
  assert.match(stale.problems.join("\n"), /newest changelog section is 0\.2\.11/);
  assert.equal(checkChangelog("no headings", "1.0.0").ok, false);
});

test("checkImports: resolves relative imports, flags dangling ones and files that do not ship", () => {
  const root = tmp();
  put(root, "extensions/a.ts", 'import { b } from "./b.ts";\nimport("pkg");\nexport * from "./c.mjs";\n');
  put(root, "extensions/b.ts", "export const b = 1;");
  put(root, "extensions/c.mjs", "export {};");
  put(root, "README.md", "import \"./nowhere.ts\"");
  put(root, "extensions/comments.ts", `/* import "./comment.ts" */\n// export { x } from "./line.ts"\nconst text = 'import "./string.ts"';\nconst template = \`import("./template.ts")\`;\nconst pattern = /import\\s+\\"\\.\\/regex\\.ts\\"/;`);
  const files = ["extensions/a.ts", "extensions/c.mjs"].map((f) => path.join(root, f));
  const commentsOnly = checkImports([path.join(root, "extensions/comments.ts")]);
  assert.deepEqual(commentsOnly.problems, []);
  assert.equal(commentsOnly.checked, 0);
  const ok = checkImports(files);
  assert.equal(ok.ok, true);
  assert.equal(ok.checked, 2, "bare specifiers are skipped");
  put(root, "extensions/c.mjs", 'import x from "./missing.js";');
  const dangling = checkImports(files);
  assert.equal(dangling.ok, false);
  assert.match(dangling.problems[0], /c\.mjs: import "\.\/missing\.js" does not resolve/);
  // b.ts exists and resolves, but is outside the shipped set -> must fail.
  const notShipped = checkImports([path.join(root, "extensions/a.ts")], {
    shipped: { root, includes: (rel) => rel === "extensions/a.ts" },
  });
  assert.equal(notShipped.ok, false);
  assert.match(notShipped.problems[0], /imports "\.\/b\.ts" \(extensions\/b\.ts\) which is NOT shipped/);
  rm(root);
});

test("gitState: reports head, dirty files and ahead/behind against upstream", () => {
  const root = tmp();
  const g = (...a) => run("git", a, { cwd: root, env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "gc"), GIT_TERMINAL_PROMPT: "0" } });
  g("init", "--quiet", "--initial-branch=main");
  g("config", "user.email", "t@t"); g("config", "user.name", "t");
  put(root, "a.txt", "1"); g("add", "a.txt"); g("commit", "--quiet", "-m", "init");
  const clean = gitState(root);
  assert.equal(clean.ok, true);
  assert.equal(clean.dirty.length, 0);
  assert.equal(clean.branch, "main");
  assert.equal(clean.noUpstream, true, "no upstream is not an error");
  put(root, "b.txt", "2");
  assert.deepEqual(gitState(root).dirty, ["?? b.txt"]);
  assert.equal(gitState(path.join(root, "a.txt")).ok, false);
  assert.equal(gitState(path.join(root, "nope")).ok, false);
  rm(root);
});

test("run: never throws, reports ENOENT as notFound and captures the exit code", () => {
  const ok = run(process.execPath, ["-e", "process.stdout.write('hi'); process.exit(3)"], { timeout: 30_000 });
  assert.equal(ok.code, 3);
  assert.equal(ok.stdout, "hi");
  const missing = run("definitely-not-a-command-xyz", [], { timeout: 30_000 });
  assert.equal(missing.notFound, true);
  assert.equal(missing.code, 127);
});

test("runNpm: works without a shell (Windows npm.cmd cannot be spawned directly)", { skip: process.platform !== "win32" && !fs.existsSync(path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")) }, () => {
  const v = runNpm(["--version"], { timeout: 60_000 });
  assert.equal(v.notFound, false);
  assert.equal(v.code, 0);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test("readJson: value or error, never a throw", () => {
  const root = tmp();
  put(root, "ok.json", "{\"a\":1}"); put(root, "bad.json", "{");
  assert.deepEqual(readJson(path.join(root, "ok.json")), { ok: true, value: { a: 1 } });
  assert.equal(readJson(path.join(root, "bad.json")).ok, false);
  assert.equal(readJson(path.join(root, "nope.json")).ok, false);
  rm(root);
});

test("makeReporter: a layer with problems but ok:true is still FAIL; verdict by problems, not by flag", () => {
  let out = "";
  const R = makeReporter({ write: (s) => { out += s; } });
  R.layer("fine", { ok: true });
  R.layer("liar", { ok: true, problems: ["something is wrong"] });
  R.layer("honest", { ok: false });
  const failed = R.summary();
  assert.deepEqual(failed, ["liar", "honest"]);
  assert.match(out, /\[ OK \] fine/);
  assert.match(out, /\[FAIL\] liar\n    - something is wrong/);
  assert.match(out, /RELEASE CHECK FAILED: 1\/3/);
});

test("describeTree: lists each kind of drift and truncates long lists", () => {
  const v = { ok: false, same: 1, missing: ["m1"], extra: ["e1", "e2"], different: ["d1"], eol: [], missingDir: [] };
  const lines = describeTree("copy", v, 1);
  assert.match(lines[0], /DRIFT \(same 1, missing 1, extra 2, different 1\)/);
  assert.ok(lines.some((l) => l.includes("missing in target: m1")));
  assert.ok(lines.some((l) => l.includes("extra in target:   e1")));
  assert.ok(lines.some((l) => l.includes("differs:           d1")));
  assert.equal(describeTree("copy", { ...v, ok: true, missing: [], extra: [], different: [] })[0], "copy: OK (1 files)");
});

test("dropVendoredFromInstall: a re-vendored tarball keeps version 1.0.0, so the lock entry must go", () => {
  // Measured 2026-12-01: after re-packing taskflow-core with new code, `npm install` (and even
  // --force) reported "up to date" and left the OLD engine installed, because the lock still
  // recorded the old integrity. Dropping the entry plus the installed dir is what re-resolves it.
  const root = tmp();
  try {
    const lock = {
      name: "pi-agile",
      packages: {
        "": { name: "pi-agile", dependencies: { "pi-taskflow": "file:vendor/pi-taskflow-1.0.0.tgz" } },
        "node_modules/pi-taskflow": { version: "1.0.0", integrity: "sha512-old" },
        "node_modules/taskflow-core": { version: "1.0.0", integrity: "sha512-old" },
        "node_modules/taskflow-mcp-core": { version: "1.0.0", integrity: "sha512-old" },
        "node_modules/left-pad": { version: "1.3.0", integrity: "sha512-keep" },
      },
    };
    fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify(lock, null, 2));
    for (const name of VENDORED_PACKAGES) fs.mkdirSync(path.join(root, "node_modules", name), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules", "left-pad"), { recursive: true });

    const dropped = dropVendoredFromInstall(root);
    assert.deepEqual(dropped, ["package-lock.json entries", "node_modules/pi-taskflow", "node_modules/taskflow-core", "node_modules/taskflow-mcp-core"]);

    const after = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    for (const name of VENDORED_PACKAGES) {
      assert.equal(after.packages[`node_modules/${name}`], undefined, `${name} must be re-resolved`);
      assert.equal(fs.existsSync(path.join(root, "node_modules", name)), false, `${name} dir must be gone`);
    }
    assert.equal(after.packages["node_modules/left-pad"].integrity, "sha512-keep", "unrelated packages are untouched");
    assert.deepEqual(after.packages[""], lock.packages[""], "the root entry is untouched");

    assert.deepEqual(dropVendoredFromInstall(root), [], "a second call has nothing left to drop");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
