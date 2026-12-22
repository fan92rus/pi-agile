import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { blockingDirtyEntries, findFork } from "../scripts/vendor-sync.mjs";

function fakeFork(root, name) {
  const pkg = path.join(root, name, "packages", "pi-taskflow");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), "{}");
  return path.join(root, name);
}

test("findFork prefers PI_TASKFLOW_FORK over sibling and default", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vsync-"));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const envFork = fakeFork(root, "env-fork");
  const sibling = fakeFork(root, "taskflow");
  const missingDefault = path.join(root, "no-such-default");
  assert.equal(findFork(repo, { PI_TASKFLOW_FORK: envFork }, missingDefault), envFork);
  assert.equal(findFork(repo, {}, missingDefault), sibling);
  assert.equal(findFork(repo, {}, envFork), sibling); // sibling beats default
});

test("findFork returns null when no candidate has packages/pi-taskflow", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vsync-"));
  assert.equal(findFork(root, {}, path.join(root, "no-such-default")), null);
});

test("blockingDirtyEntries allows .beads bookkeeping only", () => {
  assert.deepEqual(blockingDirtyEntries(" M .beads/issues.jsonl\n"), []);
  assert.deepEqual(blockingDirtyEntries("?? .beads/\n"), []);
  assert.deepEqual(blockingDirtyEntries(""), []);
});

test("blockingDirtyEntries blocks source, lockfile and untracked files", () => {
  const out = " M packages/pi-taskflow/src/host.ts\n M pnpm-lock.yaml\n?? docs/internal/x.md\n M .beads/issues.jsonl\n";
  assert.deepEqual(blockingDirtyEntries(out), [
    " M packages/pi-taskflow/src/host.ts",
    " M pnpm-lock.yaml",
    "?? docs/internal/x.md",
  ]);
});
