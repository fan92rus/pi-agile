// Locating the Pi CLI JavaScript entry for detached runs.
//
// Why this exists: a detached campaign runs `detached-runner.js`, not `pi`, so Taskflow cannot infer
// the CLI from its own argv. On Windows it cannot spawn the npm `pi.cmd` shim either (EPERM/EINVAL),
// and every leaf then dies with "Unable to resolve the Pi CLI JavaScript entry on Windows" — measured
// 2026-12-01, campaign mx4qdq7h: three leaves and one nested final cycle.
//
// The running Pi process already knows the answer: it *is* that entry (`process.argv[1]`). When it is
// a bundle rather than a file on disk we fall back to the installed package next to the node binary.

import { existsSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import process from "node:process";

const ENTRY_ENV = "PI_TASKFLOW_PI_ENTRY";
const BIN_ENV = "PI_TASKFLOW_PI_BIN";
const PACKAGE = "@earendil-works/pi-coding-agent";

export interface PiEntryProbe {
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  execPath?: string;
  platform?: NodeJS.Platform;
  exists?: (file: string) => boolean;
}

export interface PiEntryResolution {
  /** The entry the process should advertise, or undefined when it already had one. */
  entry?: string;
  /** Where the answer came from — useful in a launch log. */
  source: "already-set" | "argv" | "installed-package" | "unresolved";
  /** True when the run cannot work without an entry (detached on win32). */
  required: boolean;
  /** Set when nothing could be resolved and the caller must not launch detached on win32. */
  problem?: string;
}

function looksLikeEntry(file: string): boolean {
  return /(^|[\\/])(cli|main|index)\.(js|mjs|cjs)$/i.test(file) || file.includes("pi-coding-agent");
}

export function resolvePiEntry(probe: PiEntryProbe = {}): PiEntryResolution {
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? existsSync;
  const platform = probe.platform ?? process.platform;
  const argv = probe.argv ?? process.argv;
  const required = platform === "win32";

  if (env[ENTRY_ENV] || env[BIN_ENV]) return { source: "already-set", required };

  const fromArgv = argv[1] ? resolvePath(argv[1]) : undefined;
  if (fromArgv && looksLikeEntry(fromArgv) && exists(fromArgv)) {
    return { entry: fromArgv, source: "argv", required };
  }

  const execDir = dirname(probe.execPath ?? process.execPath);
  // npm's global layout: <prefix>/node_modules/@scope/pkg/... with node at <prefix>/node(.exe).
  const candidates = [
    join(execDir, "node_modules", PACKAGE, "dist", "cli.js"),
    join(execDir, "..", "lib", "node_modules", PACKAGE, "dist", "cli.js"),
    join(execDir, "..", "node_modules", PACKAGE, "dist", "cli.js"),
  ];
  // Windows' npm prefix lives outside the node directory (measured here: node in Program Files, the
  // global package under %APPDATA%\\npm), so a plain "next to node" search is not enough.
  const prefixes = [env.npm_config_prefix, env.APPDATA ? join(env.APPDATA, "npm") : undefined, env.PREFIX];
  for (const prefix of prefixes) {
    if (prefix) candidates.push(join(prefix, "node_modules", PACKAGE, "dist", "cli.js"));
  }
  for (const candidate of candidates) {
    if (exists(candidate)) return { entry: resolvePath(candidate), source: "installed-package", required };
  }

  return {
    source: "unresolved",
    required,
    problem: `cannot resolve the Pi CLI JavaScript entry for a detached run (platform ${platform}). `
      + `Set ${ENTRY_ENV} to <npm prefix>/node_modules/${PACKAGE}/dist/cli.js before launching.`,
  };
}

/** Publish the resolved entry on this process so every detached child inherits it. */
export function ensurePiEntryForDetached(probe: PiEntryProbe = {}): PiEntryResolution {
  const resolution = resolvePiEntry(probe);
  if (resolution.entry) process.env[ENTRY_ENV] = resolution.entry;
  return resolution;
}
