// Vendor-sync: one command from fork HEAD to a verified vendor/ in pi-agile.
//
//   npm run vendor:sync
//
// Chains the four manual steps that used to be remembered by hand
// (docs/RELEASE.md): build the fork, stamp build-info, pack vendor/,
// reinstall, then verify with vendor-taskflow.mjs --check. Refuses to
// vendor from a dirty fork (except .beads/ bookkeeping, which cannot
// alter packed output): vendoring an uncommitted diagnostic patch into
// vendor/ is exactly how a stale vendor bundle once shipped.
//
// Fork location: PI_TASKFLOW_FORK, else ../taskflow next to this repo,
// else D:/Documents/Repositories/taskflow (same precedence as
// vendor-taskflow.mjs).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function findFork(repo, env = process.env, defaultFork = "D:/Documents/Repositories/taskflow") {
  const candidates = [
    env.PI_TASKFLOW_FORK,
    path.resolve(repo, "..", "taskflow"),
    defaultFork,
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "packages", "pi-taskflow", "package.json"))) return c;
  }
  return null;
}

/**
 * Porcelain entries that forbid vendoring. Everything except .beads/
 * bookkeeping blocks: an uncommitted edit under packages/ would be packed
 * without a commit to point at, and a modified lockfile or skill file
 * means the tree being packed is not the committed one.
 */
export function blockingDirtyEntries(porcelain) {
  return porcelain
    .split(/\r?\n/)
    .filter((l) => l.length >= 4)
    .filter((l) => {
      const p = l.slice(3);
      return p !== ".beads" && !p.startsWith(".beads/");
    });
}

function runStep(label, cmd, args, cwd, timeout) {
  console.log(`vendor-sync: ${label}`);
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", timeout });
  if (r.error) {
    console.error(`vendor-sync: ${label} failed to start: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`vendor-sync: ${label} exited ${r.status} in ${cwd}`);
    process.exit(r.status || 1);
  }
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const fork = findFork(repo);
  if (!fork) {
    console.error("vendor-sync: cannot find the Taskflow fork. Set PI_TASKFLOW_FORK to the fork root");
    console.error("  (the directory that contains packages/pi-taskflow).");
    process.exit(2);
  }

  const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: fork, encoding: "utf8", timeout: 60_000 });
  if (dirty.status === 0) {
    const blocking = blockingDirtyEntries(dirty.stdout || "");
    if (blocking.length) {
      console.error(`vendor-sync: fork ${fork} is dirty; commit or stash first:`);
      for (const e of blocking) console.error(`  ${e}`);
      process.exit(2);
    }
  }

  // corepack is a .cmd shim on Windows: spawnSync without a shell cannot start it.
  const buildArgs = ["pnpm", "--filter", "taskflow-core", "--filter", "taskflow-mcp-core", "--filter", "pi-taskflow", "run", "build"];
  if (process.platform === "win32") runStep("build fork", "cmd", ["/c", "corepack", ...buildArgs], fork, 600_000);
  else runStep("build fork", "corepack", buildArgs, fork, 600_000);
  if (fs.existsSync(path.join(fork, "scripts", "stamp-build-info.mjs"))) {
    runStep("stamp build-info", "node", ["scripts/stamp-build-info.mjs"], fork, 120_000);
  }
  runStep("pack vendor/", "node", ["scripts/vendor-taskflow.mjs"], repo, 300_000);
  // npm is a .cmd shim on Windows, like corepack above.
  if (process.platform === "win32") runStep("npm install", "cmd", ["/c", "npm", "install", "--ignore-scripts"], repo, 300_000);
  else runStep("npm install", "npm", ["install", "--ignore-scripts"], repo, 300_000);
  runStep("verify vendor --check", "node", ["scripts/vendor-taskflow.mjs", "--check"], repo, 300_000);
  console.log("vendor-sync: OK — vendor/ matches the fork build; commit vendor/*.tgz and package-lock.json");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
