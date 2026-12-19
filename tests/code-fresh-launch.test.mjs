// pi-agile-1vm.1 acceptance 1-3: the launch path must be code-fresh AND bridge-connected.
//
// The catch-22 this pins: a long-lived Pi process loaded its pi-agile modules at startup, so a
// release.ps1 -Sync afterwards only refreshed disk - the frozen def was still built from the old
// module graph (pi-agile-y0x/mx9briyn: campaign-integration missing the TF_MVP_RUN_ID pair dev
// commit ac27e6a already carried). The opposite mode - a fresh headless launcher - runs new code
// but stamps its own soon-dead session into PI_SUBAGENT_ORCHESTRATOR_TARGET, so planner supervisor
// questions target a dead session. Both defects fail HERE, before host.launch.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { DEV_ROOT_ENV, assertLaunchCodeFresh, runLaunch } from "../extensions/pi-agile/launch.ts";

// Launch-time prune hook stub: the default script scans real worktree roots, tests stay hermetic.
const NOOP_PRUNE = path.resolve(process.cwd(), "tests/fixtures/noop-prune.mjs");
import { ORCHESTRATOR_TARGET_ENV } from "../extensions/pi-agile/taskflow-launch.ts";
import { packageRoot } from "../extensions/pi-agile/taskflow-install.ts";

// A detached launch resolves the Pi CLI entry before spawning (br pi-agile-tn2). Inside `node --test`
// argv[1] is this test file, so pin the entry: the contract under test is the launch gate, not the lookup.
process.env.PI_TASKFLOW_PI_ENTRY ||= "/test/pi-coding-agent/dist/cli.js";
// Launch-plumbing tests predate the workspace pool: pin them to the kill switch so no lease
// record is minted into the machine pool root. Pool behavior is pinned hermetically in
// tests/workspace-pool.test.mjs.
process.env.TF_MVP_WORKTREE_POOL = "0";

const base = { epic: "E", testCommand: "npm test" };
const INTERCOM_ENV = "PI_INTERCOM_SESSION_ID";

function fixture() {
  const epic = { id: "E", title: "Campaign", status: "open" };
  const leaf = { id: "A", title: "Leaf", status: "open", description: "Files: a.js\nAcceptance: gate passes" };
  const run = async ([command, ...args]) => {
    if (command === "show") return JSON.stringify(args.slice(0, -1).map((id) => ({ E: epic, A: leaf })[id]));
    if (command === "list" && args[0] === "--all") return JSON.stringify([{ ...leaf, parent: "E" }]);
    assert.fail(`unexpected read: ${command} ${args.join(" ")}`);
  };
  const launches = [];
  const targetAtLaunch = [];
  const host = {
    listRuns() { return []; },
    async launch(request) {
      // The host snapshots process.env when it spawns the runner: whatever PI_INTERCOM_SESSION_ID
      // says at this moment is what the runner stamps into PI_SUBAGENT_ORCHESTRATOR_TARGET.
      launches.push(request);
      targetAtLaunch.push(process.env[INTERCOM_ENV]);
      return { runId: "run-1", state: { runId: "run-1", status: "running" }, child: {} };
    },
    async attach() { return { attached: true }; },
    status() { return { runId: "run-1", status: "running" }; },
  };
  const opts = { cwd: process.cwd(), run, ui: { setWidget() {} }, pruneScript: NOOP_PRUNE, getHost: () => host };
  return { launches, targetAtLaunch, opts };
}

/** Sets (or deletes, with undefined) an env var for the duration of fn and restores it afterwards. */
async function withEnv(name, value, fn) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

/** The gate must stay off for tests that are not about it, even on a machine that exports the dev root. */
function withoutDevRoot(fn) {
  return withEnv(DEV_ROOT_ENV, undefined, fn);
}

const integrationScript = path.join(packageRoot(), "docs", "plans", "taskflow-pilot", "campaign", "integration.mjs");

function frozenDef(launches) {
  const def = launches[0].define;
  const integration = def.phases.find((phase) => phase.id === "campaign-integration");
  // The campaign run id is baked into the leaf's artifact phases (not a def arg on the worktree path).
  const leaf = def.phases.find((phase) => phase.type === "flow");
  const report = leaf.def.phases.find((phase) => phase.id === "report");
  const tailRunId = (report.run ?? []).find((entry) => entry.startsWith("TF_MVP_RUN_ID=")).slice("TF_MVP_RUN_ID=".length);
  return { integration, tailRunId };
}

// ---------------------------------------------------------------- acceptance 1: code-fresh gate

test("a launch from a stale module graph is refused with a diagnostic naming both sides", async () => {
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "fresh-gate-dev-"));
  try {
    await withEnv(DEV_ROOT_ENV, devDir, async () => {
      const { launches, opts } = fixture();
      const headOf = (root) => (path.resolve(root) === path.resolve(devDir) ? "d".repeat(40) : "a".repeat(40));
      await assert.rejects(
        runLaunch({ ...base, action: "start" }, { ...opts, headOf }),
        (error) => {
          assert.match(error.message, /refusing to launch.*not code-fresh/i);
          assert.ok(error.message.includes(path.resolve(devDir)), "the diagnostic must name the dev root");
          assert.match(error.message, /d{40}/, "the diagnostic must name the dev HEAD");
          assert.match(error.message, /a{40}/, "the diagnostic must name the loaded (installed) HEAD");
          assert.ok(error.message.includes(packageRoot()), "the diagnostic must name the loaded root");
          assert.match(error.message, /campaign\.ts/, "the diagnostic must name the loaded module path");
          return true;
        },
      );
      assert.deepEqual(launches, [], "a stale module graph must never reach host.launch");
    });
  } finally {
    fs.rmSync(devDir, { recursive: true, force: true });
  }
});

test("an unverifiable HEAD refuses instead of silently launching from an installed module of unknown age", async () => {
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "fresh-gate-nogit-"));
  try {
    await withEnv(DEV_ROOT_ENV, devDir, async () => {
      const { launches, opts } = fixture();
      await assert.rejects(
        runLaunch({ ...base, action: "start" }, { ...opts, headOf: () => undefined }),
        /<unresolved HEAD>/,
      );
      assert.deepEqual(launches, []);
    });
  } finally {
    fs.rmSync(devDir, { recursive: true, force: true });
  }
});

test("an extension loaded from the dev checkout itself is fresh without any git probe", () => {
  // Identity branch: same root means the module graph IS the current source; no HEAD comparison,
  // and a headOf that would explode proves the gate never reaches for git on this path.
  assertLaunchCodeFresh({
    devRoot: packageRoot(),
    loadedRoot: packageRoot(),
    headOf: () => { throw new Error("identity must short-circuit before any HEAD probe"); },
  });
});

test("the default HEAD probe reads real git repositories and refuses on drift", (t) => {
  const probe = spawnSync("git", ["--version"], { encoding: "utf8", timeout: 10_000 });
  if (probe.status !== 0) return t.skip("git unavailable");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fresh-gate-git-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitIn = (cwd, ...args) => {
    const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const dev = path.join(root, "dev");
  fs.mkdirSync(dev);
  gitIn(dev, "init", "-q");
  gitIn(dev, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  // A clone carries the identical HEAD - the "install matches dev" case.
  const install = path.join(root, "install");
  assert.equal(spawnSync("git", ["clone", "-q", dev, install], { encoding: "utf8", timeout: 30_000 }).status, 0);
  assertLaunchCodeFresh({ devRoot: dev, loadedRoot: install });
  // A new dev commit makes the loaded copy stale: the exact mx9briyn condition.
  gitIn(dev, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "next");
  assert.throws(
    () => assertLaunchCodeFresh({ devRoot: dev, loadedRoot: install }),
    /refusing to launch.*not code-fresh/i,
  );
});

// ------------------------------------------------- acceptance 3: fresh launch freezes the pair

test("a fresh live-session launch freezes the TF_MVP_RUN_ID pair with no installed-path drift", async () => {
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "fresh-gate-ok-"));
  try {
    await withEnv(DEV_ROOT_ENV, devDir, async () => {
      const { launches, opts } = fixture();
      const same = "b".repeat(40);
      const result = await runLaunch({ ...base, action: "start" }, { ...opts, headOf: () => same });
      assert.equal(result.runId, "run-1", "matching HEADs must let the launch proceed");
      assert.equal(launches.length, 1);
      const { integration, tailRunId } = frozenDef(launches);
      assert.match(tailRunId, /^[a-f0-9]{32}$/);
      assert.ok(
        integration.run.includes(`TF_MVP_RUN_ID=${tailRunId}`),
        "the frozen def must carry this campaign's run id into campaign-integration",
      );
      assert.equal(
        path.normalize(integration.run[1]),
        path.normalize(integrationScript),
        "the integration script must resolve inside the verified-fresh root, not some other installed copy",
      );
    });
  } finally {
    fs.rmSync(devDir, { recursive: true, force: true });
  }
});

test("without a dev root configured the gate is a no-op and the launch still freezes the pair", async () => {
  await withEnv(DEV_ROOT_ENV, undefined, async () => {
    const { launches, opts } = fixture();
    const result = await runLaunch({ ...base, action: "start" }, opts);
    assert.equal(result.runId, "run-1");
    const { integration, tailRunId } = frozenDef(launches);
    assert.ok(integration.run.includes(`TF_MVP_RUN_ID=${tailRunId}`));
    assert.equal(path.normalize(integration.run[1]), path.normalize(integrationScript));
  });
});

// ------------------------------------------- acceptance 2: bridge-connected fresh-process launch

test("an explicit input target replaces the launcher session stamped into children", async () => {
  await withoutDevRoot(() =>
    withEnv(ORCHESTRATOR_TARGET_ENV, undefined, () =>
      withEnv(INTERCOM_ENV, "launcher-own-session", async () => {
        const { targetAtLaunch, opts } = fixture();
        const result = await runLaunch({ ...base, action: "start", orchestratorTarget: "live-supervisor-1" }, opts);
        assert.equal(result.runId, "run-1");
        assert.deepEqual(targetAtLaunch, ["live-supervisor-1"], "children must target the live supervisor session, not the launcher's own");
        assert.equal(process.env[INTERCOM_ENV], "launcher-own-session", "the override must not leak past the launch window");
      })));
});

test("the env channel targets the same session for headless launches that cannot pass tool args", async () => {
  await withoutDevRoot(() =>
    withEnv(INTERCOM_ENV, "launcher-own-session", () =>
      withEnv(ORCHESTRATOR_TARGET_ENV, "live-supervisor-2", async () => {
        const { targetAtLaunch, opts } = fixture();
        await runLaunch({ ...base, action: "start" }, opts);
        assert.deepEqual(targetAtLaunch, ["live-supervisor-2"]);
        assert.equal(process.env[INTERCOM_ENV], "launcher-own-session");
      })));
});

test("without an explicit target the launcher's own session is stamped unchanged", async () => {
  await withoutDevRoot(() =>
    withEnv(ORCHESTRATOR_TARGET_ENV, undefined, () =>
      withEnv(INTERCOM_ENV, "launcher-own-session", async () => {
        const { targetAtLaunch, opts } = fixture();
        await runLaunch({ ...base, action: "start" }, opts);
        assert.deepEqual(targetAtLaunch, ["launcher-own-session"], "no explicit target means the runner's default stamping stands");
      })));
});

test("a target set on an empty environment is removed again after the launch", async () => {
  await withoutDevRoot(() =>
    withEnv(INTERCOM_ENV, undefined, () =>
      withEnv(ORCHESTRATOR_TARGET_ENV, "live-supervisor-3", async () => {
        const { targetAtLaunch, opts } = fixture();
        await runLaunch({ ...base, action: "start" }, opts);
        assert.deepEqual(targetAtLaunch, ["live-supervisor-3"]);
        assert.equal(process.env[INTERCOM_ENV], undefined, "the scoped override must restore the absent state, not leave an empty string");
      })));
});

test("a malformed target fails the launch before any br read or host spawn", async () => {
  await withoutDevRoot(() =>
    withEnv(ORCHESTRATOR_TARGET_ENV, undefined, () =>
      withEnv(INTERCOM_ENV, "launcher-own-session", async () => {
        const { launches, opts } = fixture();
        await assert.rejects(
          runLaunch({ ...base, action: "start", orchestratorTarget: "two words" }, opts),
          /single session id without whitespace/,
        );
        assert.deepEqual(launches, []);
        assert.equal(process.env[INTERCOM_ENV], "launcher-own-session");
      })));
});
