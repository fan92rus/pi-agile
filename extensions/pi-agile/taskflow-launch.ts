import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
import * as path from "node:path";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { createTaskflowHost } from "pi-taskflow/host";
import { ensurePiEntryForDetached } from "./pi-entry.ts";

type HostControls = ReturnType<typeof createTaskflowHost>;
export type TaskflowUi = Parameters<HostControls["attach"]>[1];

/** Env channel for orchestratorTarget: a fresh headless launcher can point campaign children at an
 *  existing live supervisor session without tool arguments (pi-agile-1vm.1 acceptance 2). */
export const ORCHESTRATOR_TARGET_ENV = "PI_AGILE_ORCHESTRATOR_TARGET";
/** The variable the Taskflow runner reads from its own env - a snapshot of the launcher's env taken at
 *  spawn - when it stamps PI_SUBAGENT_ORCHESTRATOR_TARGET into every child. */
const INTERCOM_SESSION_ID_ENV = "PI_INTERCOM_SESSION_ID";

interface LaunchRequest {
  flow?: string;
  define?: unknown;
  args?: Record<string, unknown>;
  ownership?: "session" | "detached";
  attachUi?: TaskflowUi;
  timeoutMs?: number;
}

/** Validates and normalizes an explicit supervisor target; undefined/empty means "keep the launcher's own session". */
export function resolveOrchestratorTarget(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return undefined;
  if (!/^\S+$/.test(text)) {
    throw new Error(`orchestratorTarget must be a single session id without whitespace (got ${JSON.stringify(String(value))})`);
  }
  return text;
}

// Older pi-taskflow builds have the controls but not the public launch method.
// registerWaitListener: leaf-failure wakeups (leaf-wake.ts) subscribe to the host's wait events;
// present in current builds, omitted by older ones only together with emitWaitEvent itself.
export type TaskflowHost = Pick<HostControls, "attach" | "status" | "stop" | "wait" | "registerWaitListener"> & {
  list?: () => ReturnType<HostControls["list"]>;
  listRuns?: () => ReturnType<HostControls["list"]>;
  launch?: (request: LaunchRequest) => Promise<{ runId: string; state: NonNullable<ReturnType<HostControls["status"]>> }>;
};

const hosts = new WeakMap<ExtensionAPI, Map<string, Promise<TaskflowHost>>>();
/**
 * wake = the idle/wake coordination surfaces (same objects the leaf-failure watcher uses).
 * The fork's detached-view joins the pi.idle-wake.v1 contract keyed by the sessionManager:
 * passing OUR manager object is what makes Side A (leaf-wake) and Side B (detached-view)
 * share one reservation namespace - omitting it leaves the fork waking unconditionally and
 * a leaf failure delivering twice (contract-consistency review, 2026-12-03).
 */
export function getTaskflowHost(pi: ExtensionAPI, cwd: string, wake?: { isIdle: () => boolean; sessionManager: { getSessionId(): string } }): Promise<TaskflowHost> {
  const root = resolve(cwd);
  let byRoot = hosts.get(pi);
  if (!byRoot) hosts.set(pi, byRoot = new Map());
  const cacheKey = wake ? `${root}\u0000${wake.sessionManager.getSessionId()}` : root;
  let host = byRoot.get(cacheKey);
  if (!host) {
    host = import("pi-taskflow/host").then(({ createTaskflowHost }) => createTaskflowHost(pi, { cwd: root, isIdle: wake?.isIdle, sessionManager: wake?.sessionManager })).catch((error) => {
      byRoot!.delete(cacheKey);
      throw new Error("Could not load pi-taskflow/host; install or sync the Taskflow fork build", { cause: error });
    });
    byRoot.set(cacheKey, host);
  }
  return host;
}

/** Attach a just-launched detached run to the live UI, retrying one transient host failure.
 *  Freshness is contractual: a campaign must never be returned as silently detached when
 *  the caller asked for attachment (br pi-agile-93f.1). */
export async function attachLaunchedRun(host: TaskflowHost, runId: string, ui: TaskflowUi | undefined): Promise<void> {
  if (!ui) throw new Error(`Cannot attach campaign ${runId}: no live UI is available`);
  if (typeof host.attach !== "function") {
    throw new Error(`Cannot attach campaign ${runId}: Taskflow host does not expose attach()`);
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await host.attach(runId, ui);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Cannot attach campaign ${runId} to the live UI: ${reason}`, { cause: lastError });
}

export async function launchTaskflow(
  host: TaskflowHost,
  request: LaunchRequest,
  opts: { orchestratorTarget?: unknown } = {},
) {
  if (typeof host.launch !== "function") {
    throw new Error("Installed pi-taskflow does not expose launch(); sync the Taskflow fork build");
  }
  const target = resolveOrchestratorTarget(opts.orchestratorTarget ?? process.env[ORCHESTRATOR_TARGET_ENV]);
  // A detached run cannot infer the Pi CLI from its own argv, and on Windows it cannot spawn the npm
  // shim either; publishing the entry here keeps leaves from dying with "Unable to resolve the Pi CLI
  // JavaScript entry" (br pi-agile-tn2).
  if (request.ownership === "detached") {
    const entry = ensurePiEntryForDetached();
    // Only an unresolved entry is a launch problem; an entry the operator already set needs nothing.
    if (entry.source === "unresolved" && entry.required) throw new Error(entry.problem);
  }
  // Bridge connection (pi-agile-1vm.1): the detached runner stamps PI_SUBAGENT_ORCHESTRATOR_TARGET from
  // PI_INTERCOM_SESSION_ID in ITS env, which the host snapshots from this process at spawn. A fresh
  // headless launcher would stamp its own session - dead by the time a leaf asks - so planner supervisor
  // questions target a dead session; an explicit target keeps children bridged to the live supervisor.
  // Scoped override restored in finally (same window pattern as TASKFLOW_DEBUG in launch.ts).
  const previousTarget = process.env[INTERCOM_SESSION_ID_ENV];
  if (target) process.env[INTERCOM_SESSION_ID_ENV] = target;
  try {
    // ChildProcess is a runtime handle, not part of a tool's JSON result.
    const { runId, state } = await host.launch(request);
    return { runId, state };
  } finally {
    if (target) {
      if (previousTarget === undefined) delete process.env[INTERCOM_SESSION_ID_ENV];
      else process.env[INTERCOM_SESSION_ID_ENV] = previousTarget;
    }
  }
}

/** Stable dedupe key: at most one detached view per (session, run). A run this session already
 *  attached (launch or restore) must never get a second view after a Pi restart. */
export function detachedViewKey(sessionId: string, runId: string): string {
  return `${sessionId}\u0000${runId}`;
}

/** Liveness of a run by its own state: non-running is dead; a non-detached run is owned by the host
 *  process and is live while running; a detached run is live only while its runner pid answers
 *  signal 0 (EPERM = pid owned by another user = alive). Shared by the campaign duplicate guard
 *  (via isLiveCampaignRun) and the session_start detached-run restore. */
export function isLiveDetachedRun(run: { status: string; detached?: boolean; pid?: unknown }): boolean {
  if (run.status !== "running") return false;
  if (!run.detached) return true;
  if (!Number.isInteger(run.pid) || (run.pid as number) < 1) return false;
  try {
    process.kill(run.pid as number, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Detached campaign state can outlive its process; only such runs need a pid liveness check. */
export function isLiveCampaignRun(run: { status: string; flowName: string; detached?: boolean; pid?: unknown }): boolean {
  return run.flowName.startsWith("agile-campaign-") && isLiveDetachedRun(run);
}

/** Flow-name prefix of the isolated worktree launches: the nine-phase `agile-focus-worktree` def
 *  and its `agile-focus-worktree-focus-only` variant both carry it; the base `agile-focus` flow
 *  never does, so a direct base launch stays distinguishable from a worktree launch. */
export const FOCUS_WORKTREE_FLOW_PREFIX = "agile-focus-worktree";

/** True for the saved worktree flows (both the nine-phase def and the focus-only variant). */
export function isFocusWorktreeFlow(flowName: unknown): boolean {
  return typeof flowName === "string" && flowName.startsWith(FOCUS_WORKTREE_FLOW_PREFIX);
}

/** The run-state fields the terminal failure notice reads; taskflow-core `RunState`
 *  (`flowName` + `phases`) satisfies it structurally. */
export interface TerminalFailureState {
  flowName?: string;
  phases?: Record<string, { id?: string; status?: string; error?: string }>;
}

/** Terminal failure notice for a finished run, built from the host's run state so it is testable
 *  outside the extension closure. Campaign runs (`agile-campaign-*`) keep the legacy leaf-failure
 *  notice byte-for-byte; every other (direct) run names its first failed phase of any id instead of
 *  an unknown `leaf-*` phase. The fallback chain is unchanged: phase error, event error, joined
 *  diagnostics, then a fixed line. */
export function formatTerminalFailureNotice(input: {
  runId: string;
  error?: string;
  diagnostics?: readonly string[];
  state?: TerminalFailureState | null;
}): string {
  const { runId, error, diagnostics, state } = input;
  const phases = Object.values(state?.phases ?? {});
  if (state?.flowName?.startsWith("agile-campaign-")) {
    const leaf = phases
      .filter((phase) => typeof phase.id === "string" && phase.id.startsWith("leaf-"))
      .find((phase) => phase.status === "failed");
    const errorLine = leaf?.error ?? error ?? diagnostics?.join("\n") ?? "leaf sub-flow failed";
    return `Campaign ${runId}: leaf phase failed\nPhase: ${leaf?.id ?? "unknown"}\nError: ${errorLine}`;
  }
  const failed = phases.find((phase) => phase.status === "failed");
  const errorLine = failed?.error ?? error ?? diagnostics?.join("\n") ?? "phase failed";
  return `Run ${runId}: ${state?.flowName ?? "unknown"} phase failed\nPhase: ${failed?.id ?? "unknown"}\nError: ${errorLine}`;
}

/** Candidate shape the restore selection reads: runId/cwd/status/detached/pid only. flowName is
 *  deliberately absent - restore covers every live detached run in cwd, not just agile-campaign-*. */
export interface DetachedRunCandidate {
  runId: string;
  status: string;
  cwd: string;
  detached?: boolean;
  pid?: unknown;
}

export interface DetachedRunRestoreOutcome {
  restored: string[];
  failed: Array<{ runId: string; message: string }>;
}

/** Re-attach detached runs still running in opts.cwd after a Pi restart. Selection is flow-name-free
 *  (any live detached run in cwd), skips runs this session already attached (detachedViewKey in
 *  opts.seen, recorded after each success), and attaches with the caller's options - emitResult:false
 *  keeps a restored view from replaying a terminal result the session already reported. Per-run
 *  failures degrade into `failed`; one bad run never skips the rest. */
export async function restoreDetachedRuns(
  host: TaskflowHost,
  runs: readonly DetachedRunCandidate[],
  opts: { cwd: string; sessionId: string; ui: TaskflowUi; seen: Set<string>; options?: { emitResult?: boolean } },
): Promise<DetachedRunRestoreOutcome> {
  const restored: string[] = [];
  const failed: Array<{ runId: string; message: string }> = [];
  const cwd = resolve(opts.cwd);
  for (const run of runs) {
    if (run.status !== "running" || run.detached !== true || resolve(run.cwd) !== cwd) continue;
    if (!isLiveDetachedRun(run)) continue;
    const key = detachedViewKey(opts.sessionId, run.runId);
    if (opts.seen.has(key)) continue;
    try {
      await host.attach(run.runId, opts.ui, opts.options ?? {});
      opts.seen.add(key);
      restored.push(run.runId);
    } catch (error) {
      failed.push({ runId: run.runId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { restored, failed };
}

export interface TaskflowLaunchInput {
  flow?: string;
  args?: Record<string, unknown>;
  ownership?: "session" | "detached";
  action?: "start" | "attach" | "status" | "wait" | "stop";
  runId?: string;
  timeoutMs?: number;
}

/** Default cap for session-owned waits: host.wait() alone can block the tool call forever (br pi-agile-eax.1). */
export const DEFAULT_WAIT_TIMEOUT_MS = 14400000;

function resolveWaitTimeoutMs(requested: number | undefined): number {
  if (requested !== undefined) {
    if (!Number.isInteger(requested) || requested < 0) throw new Error("timeoutMs must be a non-negative integer");
    return requested;
  }
  const fromEnv = process.env.PI_AGILE_WAIT_TIMEOUT_MS?.trim();
  if (fromEnv) {
    const n = Number(fromEnv);
    if (!Number.isInteger(n) || n < 0) throw new Error(`PI_AGILE_WAIT_TIMEOUT_MS must be a non-negative integer (got ${fromEnv})`);
    return n;
  }
  return DEFAULT_WAIT_TIMEOUT_MS;
}

async function waitForRun(host: TaskflowHost, runId: string, requestedTimeoutMs?: number) {
  const timeoutMs = resolveWaitTimeoutMs(requestedTimeoutMs);
  // The host's wait() takes no timeout (its second argument is a poll interval), so the cap is
  // enforced here with a status poll: expiry raises a clear error instead of blocking forever.
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const state = host.status(runId);
    if (!state || state.status !== "running") return state;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`timed out waiting for run ${runId} after ${timeoutMs} ms`);
    await sleep(Math.min(250, remaining));
  }
}

/** Default row cap for `agile_campaigns action=list` (requirements source: limit defaults to 20). */
export const DEFAULT_CAMPAIGN_LIST_LIMIT = 20;

/** One compact listing row. Fields are the ones taskflow run state actually carries:
 *  timestamps are createdAt/updatedAt - RunState has no startedAt (taskflow-core store.d.ts). */
export interface CampaignRunRow {
  runId: string;
  flowName?: string;
  status: string;
  createdAt?: number;
  updatedAt?: number;
  /** First failed-or-running phase, when the run has one. */
  phase?: { id: string; status: string };
}

function activePhase(phases: unknown): CampaignRunRow["phase"] {
  const list = Object.values((phases ?? {}) as Record<string, { id?: unknown; status?: unknown }>);
  const pick = (status: string) => list.find((phase) => phase?.status === status && typeof phase.id === "string");
  // Failed first, running second - the same precedence formatTerminalFailureNotice gives failed phases.
  const phase = pick("failed") ?? pick("running");
  return phase ? { id: phase.id as string, status: phase.status as string } : undefined;
}

function recencyOf(run: CampaignRunRow): number {
  if (typeof run.updatedAt === "number" && !Number.isNaN(run.updatedAt)) return run.updatedAt;
  if (typeof run.createdAt === "number" && !Number.isNaN(run.createdAt)) return run.createdAt;
  return 0;
}

/**
 * Scan `<runsRoot>/*.json` the way taskflow-core's store discovers runs: per-flow subdirectories
 * first, then legacy flat files; index.json and *.lock are excluded and a duplicate runId keeps
 * the per-flow copy (store order). One unreadable/malformed file is skipped with a named note,
 * never thrown - the rest of the listing still comes back.
 */
export function scanCampaignRuns(
  runsRoot: string,
  opts: { status?: string; limit?: number } = {},
): { runs: CampaignRunRow[]; skipped: Array<{ file: string; reason: string }> } {
  const rows: CampaignRunRow[] = [];
  const skipped: Array<{ file: string; reason: string }> = [];
  if (!fs.existsSync(runsRoot)) return { runs: rows, skipped };

  const seen = new Set<string>();
  const take = (file: string, relPath: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      skipped.push({ file: relPath, reason: `unreadable run state: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    const runId = typeof (parsed as { runId?: unknown })?.runId === "string" ? ((parsed as { runId: string }).runId).trim() : "";
    if (!runId) {
      skipped.push({ file: relPath, reason: "missing run id in run state" });
      return;
    }
    if (path.basename(file, ".json") !== runId) {
      skipped.push({ file: relPath, reason: `file name does not match run id ${runId}` });
      return;
    }
    if (seen.has(runId)) return; // per-flow copy already claimed this runId (store dedupe order)
    seen.add(runId);
    const state = parsed as { flowName?: unknown; status?: unknown; createdAt?: unknown; updatedAt?: unknown; phases?: unknown };
    if (typeof state.status !== "string") {
      skipped.push({ file: relPath, reason: "missing run status" });
      return;
    }
    rows.push({
      runId,
      flowName: typeof state.flowName === "string" ? state.flowName : undefined,
      status: state.status,
      createdAt: typeof state.createdAt === "number" ? state.createdAt : undefined,
      updatedAt: typeof state.updatedAt === "number" ? state.updatedAt : undefined,
      phase: activePhase(state.phases),
    });
  };

  let dirs: string[];
  try {
    dirs = fs.readdirSync(runsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    dirs = [];
  }
  for (const dirName of dirs) {
    let files: string[];
    try {
      files = fs.readdirSync(path.join(runsRoot, dirName)).filter((file) => file.endsWith(".json") && !file.includes(".lock")).sort();
    } catch {
      continue;
    }
    for (const file of files) take(path.join(runsRoot, dirName, file), `${dirName}/${file}`);
  }
  let flatFiles: string[];
  try {
    flatFiles = fs.readdirSync(runsRoot).filter((file) => file.endsWith(".json") && file !== "index.json" && !file.includes(".lock")).sort();
  } catch {
    flatFiles = [];
  }
  for (const file of flatFiles) take(path.join(runsRoot, file), file);

  const filtered = opts.status === undefined ? rows : rows.filter((run) => run.status === opts.status);
  filtered.sort((a, b) => recencyOf(b) - recencyOf(a)); // newest-first; stable keeps scan order on ties
  const limit = opts.limit === undefined ? DEFAULT_CAMPAIGN_LIST_LIMIT : Math.max(0, Math.floor(opts.limit));
  return { runs: filtered.slice(0, limit), skipped };
}

export interface CampaignsInput {
  action?: "list" | "stop";
  cwd?: string;
  status?: string;
  limit?: number;
  runId?: string;
}

/**
 * `agile_campaigns` backend: list scans the on-disk run state (no host needed); stop will delegate
 * to the same host control channel `agile_taskflow` uses. Pure of the extension closure so tests
 * stub the host factory and scan fixture directories.
 */
export function campaignsTool(
  pi: ExtensionAPI,
  ctx: { cwd: string; ui?: TaskflowUi },
  hostFactory?: (pi: ExtensionAPI, opts: { cwd: string }) => TaskflowHost,
  wake?: Parameters<typeof taskflowLaunchTool>[3],
) {
  const launch = taskflowLaunchTool(pi, { cwd: ctx.cwd, ui: ctx.ui }, hostFactory, wake);
  return async (input: CampaignsInput = {}) => {
    try {
      const action = input.action ?? "list";
      if (action === "list") {
        return { ok: true as const, result: scanCampaignRuns(resolve(ctx.cwd, ".pi", "taskflows", "runs"), { status: input.status, limit: input.limit }) };
      }
      if (action !== "stop") throw new Error(`unsupported action: ${action}`);
      // Stop rides the same host control channel as agile_taskflow stop: taskflowLaunchTool
      // validates runId before resolving the host, so a missing runId fails without host calls.
      return launch({ action: "stop", runId: input.runId });
    } catch (error) {
      return { ok: false as const, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  };
}

export function taskflowLaunchTool(
  pi: ExtensionAPI,
  ctx: { cwd: string; ui: TaskflowUi },
  hostFactory?: (pi: ExtensionAPI, opts: { cwd: string }) => TaskflowHost,
  /** Idle/wake surfaces for the fork's reservation contract (round-2 review: the agile_taskflow path must share them too). */
  wake?: { isIdle: () => boolean; sessionManager: { getSessionId(): string } },
) {
  const getHost = () => hostFactory ? hostFactory(pi, { cwd: ctx.cwd }) : getTaskflowHost(pi, ctx.cwd, wake);
  return async (input: TaskflowLaunchInput) => {
    try {
      const action = input.action ?? "start";
      if (!["start", "attach", "status", "wait", "stop"].includes(action)) throw new Error(`unsupported action: ${action}`);
      if (action === "start") {
        const flow = input.flow?.trim();
        if (!flow) throw new Error("start requires flow");
        const host = await getHost();
        if (flow.startsWith("agile-campaign-")) {
          const listRuns = host.listRuns ?? host.list;
          if (typeof listRuns !== "function") throw new Error("Cannot start campaign: Taskflow host must provide listRuns() or list() for duplicate-run protection");
          // Same identity-scoped guard as launch.ts: a different campaign name may run concurrently
          // in the same repo; only a relaunch of this exact flow is refused.
          const live = listRuns.call(host).find((run) => isLiveCampaignRun(run) && resolve(run.cwd) === resolve(ctx.cwd) && run.flowName === flow);
          if (live) throw new Error(`Cannot start campaign: live run ${live.runId} for ${flow} is already running in ${resolve(ctx.cwd)}`);
        }
        return { ok: true as const, result: await launchTaskflow(host, {
          flow, args: input.args, ownership: input.ownership, attachUi: ctx.ui,
        }) };
      }
      const runId = input.runId?.trim();
      if (!runId) throw new Error(`${action} requires runId`);
      const host = await getHost();
      if (action === "attach") {
        if (!host.status(runId)) throw new Error(`run ${runId} not found`);
        await host.attach(runId, ctx.ui);
        return { ok: true as const, result: { runId, attached: true } };
      }
      if (action === "wait") {
        const state = host.status(runId);
        if (state?.detached) {
          return {
            ok: true as const,
            result: {
              severity: "warning" as const,
              runId,
              state,
              message: "wait on a detached run starves contact_supervisor asks (idle-watchdog kills workers). Use terminal wakeup / agile_status polling between turns instead; stop is available for emergencies.",
            },
          };
        }
      }
      const result = action === "status" ? await host.status(runId)
        : action === "wait" ? await waitForRun(host, runId, input.timeoutMs)
        : await host.stop(runId);
      if (!result) throw new Error(`run ${runId} not found`);
      return { ok: true as const, result };
    } catch (error) {
      return { ok: false as const, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  };
}
