import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pruneStaleWorktrees } from "../extensions/pi-agile/launch.ts";
import { defaultRoots } from "../scripts/prune-worktrees.mjs";

const script = path.resolve(process.cwd(), "scripts/prune-worktrees.mjs");
const run = (args, opts = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 120000, ...opts });

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prune-root-"));
  return root;
}

function makeLeaf(root, name, ageHours) {
  const leaf = path.join(root, name);
  fs.mkdirSync(path.join(leaf, "src"), { recursive: true });
  fs.writeFileSync(path.join(leaf, "src", "file.txt"), "content\n");
  const when = new Date(Date.now() - ageHours * 3600 * 1000);
  fs.utimesSync(path.join(leaf, "src", "file.txt"), when, when);
  fs.utimesSync(path.join(leaf, "src"), when, when);
  fs.utimesSync(leaf, when, when);
  return leaf;
}

test("pruneStaleWorktrees is fire-and-forget: it spawns, unrefs and never throws", () => {
  const missing = pruneStaleWorktrees({ scriptPath: path.resolve(process.cwd(), "tests/fixtures/no-such-prune.mjs") });
  assert.equal(missing.started, true, "spawn is attempted; a missing script surfaces as an async child error, never as a throw");
  const failing = pruneStaleWorktrees({ scriptPath: path.resolve(process.cwd(), "tests/fixtures/fail-prune.mjs") });
  assert.equal(failing.started, true, "a nonzero exit in the background is invisible by contract");
  const ok = pruneStaleWorktrees({ scriptPath: path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs") });
  assert.equal(ok.started, true);
});

test("--budget-seconds must be a positive number", () => {
  const result = run(["--budget-seconds", "0"]);
  assert.equal(result.status, 1, "a zero budget is an argument error, not a silent no-op");
});

test("an aged leaf is deleted and a fresh leaf survives", () => {
  const root = makeRoot();
  const aged = makeLeaf(root, "aged-leaf", 30);
  const fresh = makeLeaf(root, "fresh-leaf", 1);
  const result = run(["--roots", root, "--max-age-hours", "24"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 pruned, 1 kept/);
  assert.equal(fs.existsSync(aged), false, "the aged leaf directory is gone");
  assert.equal(fs.existsSync(fresh), true, "the fresh leaf survives");
  fs.rmSync(root, { recursive: true, force: true });
});

test("dry-run reports deletions and changes nothing", () => {
  const root = makeRoot();
  const aged = makeLeaf(root, "aged-leaf", 30);
  const result = run(["--roots", root, "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /would prune/);
  assert.match(result.stdout, /1 would be pruned, 0 kept/);
  assert.equal(fs.existsSync(aged), true, "dry-run deletes nothing");
  fs.rmSync(root, { recursive: true, force: true });
});

test("a missing explicit root is an error but a missing default parent is not", () => {
  const bad = run(["--roots", path.join(os.tmpdir(), "prune-absent-root-xyz")]);
  assert.notEqual(bad.status, 0, "an explicitly requested unreadable root fails loud");
  // Default-parent tolerance without touching real roots: point SystemDrive at a dead drive and
  // TEMP at an empty directory, so both default parents contribute nothing.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "prune-empty-parent-"));
  const ok = run(["--max-age-hours", "24"], {
    env: { ...process.env, SystemDrive: "Z:", TEMP: empty, TMP: empty, TMPDIR: empty },
  });
  fs.rmSync(empty, { recursive: true, force: true });
  assert.equal(ok.status, 0, `default roots scan must tolerate missing parents: ${ok.stderr}`);
});

test("a bad max age fails loud", () => {
  const result = run(["--max-age-hours", "0"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /positive/);
});

test("pruning a real worktree leaf also prunes the owning repo's worktree metadata", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "prune-repo-"));
  const init = spawnSync("git", ["init", "-q", repo], { encoding: "utf8", timeout: 60000 });
  assert.equal(init.status, 0, init.stderr);
  fs.writeFileSync(path.join(repo, "file.txt"), "x\n");
  const stage = spawnSync("git", ["-C", repo, "add", "file.txt"], { encoding: "utf8", timeout: 60000 });
  assert.equal(stage.status, 0, stage.stderr);
  const commit = spawnSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", "file.txt"], { encoding: "utf8", timeout: 60000 });
  assert.equal(commit.status, 0, commit.stderr);
  const root = makeRoot();
  const leaf = path.join(root, "wt-leaf");
  const add = spawnSync("git", ["-C", repo, "worktree", "add", "--detach", leaf, "HEAD"], { encoding: "utf8", timeout: 60000 });
  assert.equal(add.status, 0, add.stderr);
  const when = new Date(Date.now() - 30 * 3600 * 1000);
  fs.utimesSync(path.join(leaf, "file.txt"), when, when);
  fs.utimesSync(leaf, when, when);
  const result = run(["--roots", root, "--max-age-hours", "24"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(leaf), false, "the worktree leaf directory is removed");
  const list = spawnSync("git", ["-C", repo, "worktree", "list"], { encoding: "utf8", timeout: 60000 });
  assert.equal(list.stdout.includes(leaf.replaceAll("\\", "/")), false, "the stale registration is pruned from the repo");
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
test("a mid-scan budget exhaustion exits 0 with a partial marker", () => {
  const root = makeRoot();
  for (let i = 0; i < 12; i += 1) {
    const leaf = path.join(root, `leaf-${i}`);
    fs.mkdirSync(leaf);
    for (let f = 0; f < 4; f += 1) {
      fs.writeFileSync(path.join(leaf, `f${f}.txt`), "x\n");
      const when = new Date(Date.now() - 30 * 3600 * 1000);
      fs.utimesSync(path.join(leaf, `f${f}.txt`), when, when);
    }
    fs.utimesSync(leaf, new Date(Date.now() - 30 * 3600 * 1000), new Date(Date.now() - 30 * 3600 * 1000));
  }
  // 0.1 ms: the deadline is already past when the leaf loop starts, so the scan stops at the
  // first leaf boundary — deterministic on any machine (the root-loop check precedes it by
  // microseconds and never fires, so the pin exercises the LEAF-loop deadline specifically).
  const result = run(["--roots", root, "--budget-seconds", "0.0001"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /budget exceeded: partial scan/);
  fs.rmSync(root, { recursive: true, force: true });
});

// Owner decision 2026-12-19: the win32 default parent moved from the bare drive root to
// `<SystemDrive>\worktrees`, so the default scan set must cover BOTH — the container for new roots
// and the drive root for the convention roots created before the decision. Proven by mutation, not
// by a green suite: drop the container from defaultRoots() and the CONTAINER entry disappears,
// reddening this test. Injected inputs, because SystemDrive CANNOT be faked for a spawned child on
// Windows (measured: a custom env var passes through, SystemDrive comes back as the real drive), so
// the CLI route cannot reach this code path at all.
test("the default scan covers the worktrees container, the drive root and tmpdir", () => {
  const dir = (name) => ({ name, isDirectory: () => true });
  const found = defaultRoots({
    platform: "win32",
    systemDrive: "C:",
    tmpdir: "/legacy-tmp",
    read: (parent) => {
      if (parent === path.join("C:\\", "worktrees")) return [dir("pi-agile-worktrees-CONTAINER")];
      if (parent === "C:\\") return [dir("pi-agile-worktrees-DRIVEROT")];
      if (parent === "/legacy-tmp") return [dir("pi-agile-worktrees-TMPROOT")];
      throw new Error(`unexpected parent: ${parent}`);
    },
  });
  const normalized = found.map((root) => root.replaceAll("\\", "/"));
  assert.ok(normalized.some((root) => root.endsWith("pi-agile-worktrees-CONTAINER")),
    `the worktrees container is scanned: ${found.join(", ")}`);
  assert.ok(normalized.some((root) => root.endsWith("pi-agile-worktrees-DRIVEROT")),
    `the drive root is still scanned for pre-2026-12-19 roots: ${found.join(", ")}`);
  assert.ok(normalized.some((root) => root.endsWith("pi-agile-worktrees-TMPROOT")),
    `the tmpdir convention is still scanned: ${found.join(", ")}`);
  // Teeth: a sibling directory that merely shares the stem is NOT a convention root — widening the
  // prefix to `pi-agile-` would make the prune delete its aged children.
  const widened = defaultRoots({
    platform: "win32",
    systemDrive: "C:",
    tmpdir: "/legacy-tmp",
    read: (parent) => (parent === path.join("C:\\", "worktrees") ? [dir("pi-agile-backup")] : []),
  });
  assert.equal(widened.length, 0, "a pi-agile-* sibling that is not a worktree convention root is not scanned");
});

test("an emptied convention root is removed after its last leaf goes", () => {
  const root = makeRoot();
  const leaf = path.join(root, "only-leaf");
  fs.mkdirSync(leaf);
  fs.writeFileSync(path.join(leaf, "file.txt"), "x\n");
  const when = new Date(Date.now() - 30 * 3600 * 1000);
  fs.utimesSync(path.join(leaf, "file.txt"), when, when);
  fs.utimesSync(leaf, when, when);
  const result = run(["--roots", root]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(leaf), false, "the aged leaf is deleted");
  assert.equal(fs.existsSync(root), false, "the emptied convention root is removed, not left behind");
});
