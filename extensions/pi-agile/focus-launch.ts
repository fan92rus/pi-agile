// focus-direct-launch: one-call launch of the saved `agile-focus` flow for a single task.
// The campaign path (agile_run) carries worktree, merge-agent and br phases that a one-issue
// iteration does not need; this entry hosts the saved flow directly in the target repository:
// the run is created with a host rooted at the target cwd (host.ts roots state.cwd at the launch
// options), so phases without an explicit `cwd` of their own resolve to the target checkout
// (runtime.ts:877 resolves a missing phase cwd to the run cwd) exactly as the worktree wrapper's
// `cwd` binding does in campaign mode.
import fs from "node:fs";
import path, { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  getTaskflowHost,
  launchTaskflow,
  isLiveDetachedRun,
  isFreezeZombieRun,
} from "./taskflow-launch.ts";

export const FOCUS_FLOW_NAME = "agile-focus";
export const FAST_FLOW_NAME = "agile-fast";
/** Guard prefixes: one predicate covers the base flow, the fast flow, the worktree wrapper and campaign runs. */
const GUARD_PREFIXES = ["agile-focus", "agile-fast", "agile-campaign-"] as const;

export interface FocusLaunchInput {
  taskText: string;
  cwd?: string;
  gateCommand?: string;
  planSeed?: string;
  openspecSlug?: string;
}

export interface FocusLaunchDeps {
  /** Session cwd (fallback target when input.cwd is absent). */
  cwd: string;
  ui?: unknown;
  /** Root of the loaded pi-agile package (flow source and pipeline scripts live here). */
  installRoot?: string;
  getHost?: (cwd: string) => ReturnType<typeof getTaskflowHost>;
  now?: () => number;
}

/** The blocker mirror lives OUTSIDE the target checkout (campaign.ts:292 invariant: focus must
 * not mutate its own workspace through the mirror): a siblings directory keyed by the repo name. */
export function blockerDirFor(target: string, stamp: number): string {
  const root = resolve(target);
  return path
    .join(path.dirname(root), `${path.basename(root)}-focus-blockers`, `run-${stamp}`)
    .split(path.sep).join("/");
}

/** The saved flow's args, assembled here so the caller supplies only taskText (+ optional cwd).
 * `flowName` parameterizes the flow-source file (agile-focus.json vs the generated agile-fast.json);
 * the default keeps the focus entry's historical behavior. */
export function focusFlowArgs(
  input: FocusLaunchInput,
  installRoot: string,
  target: string,
  stamp: number,
  flowName: string = FOCUS_FLOW_NAME,
): Record<string, unknown> {
  const args: Record<string, unknown> = {
    taskText: input.taskText,
    issueCwd: resolve(target).split(path.sep).join("/"),
    flowSource: path
      .join(resolve(installRoot), "docs", "plans", "taskflow-pilot", `${flowName}.json`)
      .split(path.sep).join("/"),
    scriptCwd: resolve(installRoot).split(path.sep).join("/"),
    blockerDir: blockerDirFor(target, stamp),
    gateCommand: input.gateCommand?.trim() || "npm run test:unit",
  };
  if (input.planSeed?.trim()) args.planSeed = input.planSeed;
  if (input.openspecSlug?.trim()) args.openspecSlug = input.openspecSlug.trim();
  return args;
}

/** Single-writer guard: a live run whose flow name starts with one of the guard prefixes and
 * whose repository is the target. Liveness follows the existing probe semantics (signal-0 with
 * EPERM counting alive) plus the freeze-zombie tie-breaker; repository scoping reads the run-state
 * cwd, falling back to the baked repoCwd for external-repo campaigns. */
export function focusGuardHit(
  runsRoot: string,
  target: string,
  probe?: Parameters<typeof isLiveDetachedRun>[1],
  now?: number,
): { runId: string; flowName: string } | null {
  let entries: string[];
  try {
    entries = fs.readdirSync(runsRoot, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? fs.readdirSync(path.join(runsRoot, entry.name)).map((file) => path.join(runsRoot, entry.name, file))
        : [],
    );
  } catch {
    return null; // no runs root yet: nothing to collide with
  }
  const want = resolve(target);
  for (const file of entries) {
    if (!file.endsWith(".json")) continue;
    let state: Record<string, unknown>;
    try {
      state = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    const flowName = typeof state.flowName === "string" ? state.flowName : "";
    if (!GUARD_PREFIXES.some((prefix) => flowName.startsWith(prefix))) continue;
    const live =
      isLiveDetachedRun(state as never, probe) ||
      isFreezeZombieRun(state as never, now);
    if (!live) continue;
    const baked = (state.def as { args?: { repoCwd?: unknown } } | undefined)?.args?.repoCwd;
    const repo =
      typeof state.cwd === "string" && state.cwd.trim()
        ? state.cwd
        : typeof baked === "string"
          ? baked
          : "";
    if (repo && resolve(repo) === want) {
      return { runId: String(state.runId ?? path.basename(file, ".json")), flowName };
    }
  }
  return null;
}

/** Hygiene notes, never refusals: the direct path has no br-export dirt guard, so pre-existing
 * changes and unignored state directories are surfaced with consequence and cure. */
export function focusHygieneWarnings(target: string): string[] {
  const warnings: string[] = [];
  const root = resolve(target);
  try {
    const git = spawnSync("git", ["-C", root, "status", "--porcelain"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (git.status === 0 && git.stdout.trim()) {
      warnings.push(
        "dirty tree: the work-review diff and the owner's landing will include pre-existing changes; commit or stash them first if the tick must be clean",
      );
    }
  } catch {
    // git absent or the target is not a checkout: nothing to warn about here
  }
  const ignoreText = [
    safeRead(path.join(root, ".gitignore")),
    safeRead(path.join(root, ".git", "info", "exclude")),
  ].join("\n");
  if (!ignoreText.includes(".taskflow-mvp")) {
    warnings.push("`.taskflow-mvp` is not ignored in the target repo: add it to .gitignore to keep gate artifacts out of status");
  }
  if (!ignoreText.includes(".pi")) {
    warnings.push("`.pi` is not ignored in the target repo: add it to .gitignore to keep run state out of status");
  }
  return warnings;
}

function safeRead(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Default install root: the loaded pi-agile package (same derivation as taskflow-install.ts). */
export function defaultInstallRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
}

export async function focusLaunch(
  pi: Parameters<typeof getTaskflowHost>[0],
  deps: FocusLaunchDeps,
  input: FocusLaunchInput,
  flow: string = FOCUS_FLOW_NAME,
): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; error: { message: string } }> {
  try {
    const taskText = input.taskText?.trim();
    if (!taskText) throw new Error(`${flow} requires a non-empty taskText`);
    const target = resolve(input.cwd?.trim() || deps.cwd);
    if (!fs.existsSync(target)) throw new Error(`${flow} target does not exist: ${target}`);
    const hit = focusGuardHit(resolve(target, ".pi", "taskflows", "runs"), target);
    if (hit) {
      throw new Error(
        `refusing to launch: live run ${hit.runId} (${hit.flowName}) is already running in ${target}; wait for it, stop it, or pass another cwd`,
      );
    }
    const warnings = focusHygieneWarnings(target);
    const installRoot = resolve(deps.installRoot ?? defaultInstallRoot());
    const args = focusFlowArgs(input, installRoot, target, (deps.now ?? Date.now)(), flow);
    const host = await (deps.getHost ?? ((cwd: string) => getTaskflowHost(pi, cwd)))(target);
    const { runId, state } = await launchTaskflow(host, {
      flow,
      args,
      ownership: "detached",
      attachUi: deps.ui,
    });
    return { ok: true, result: { runId, status: state?.status, warnings, args } };
  } catch (error) {
    return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
  }
}