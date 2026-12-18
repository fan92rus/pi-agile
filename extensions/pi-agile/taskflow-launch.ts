import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
import * as path from "node:path";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { createTaskflowHost } from "pi-taskflow/host";
import { ensurePiEntryForDetached } from "./pi-entry.ts";
import { campaignWorktreeRoot } from "./campaign.ts";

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

/** signal-0 liveness probe with `process.kill(pid, 0)` semantics: resolves when the pid is
 *  alive, throws when it is not. Injectable so listing and resume are testable deterministically
 *  without spawning real processes (campaign-control-upgrade testing contract). */
export type LivenessProbe = (pid: number) => void;
export const defaultLivenessProbe: LivenessProbe = (pid) => {
  process.kill(pid, 0);
};

/** The signal-0 check shared by the duplicate-run guard and the stale overlay: EPERM (pid owned
 *  by another user) counts as alive; every other throw means the pid is dead. */
function signal0SaysAlive(pid: number, probe: LivenessProbe): boolean {
  try {
    probe(pid);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Liveness of a run by its own state: non-running is dead; a non-detached run is owned by the host
 *  process and is live while running; a detached run is live only while its runner pid answers
 *  signal 0 (EPERM = pid owned by another user = alive). Shared by the campaign duplicate guard
 *  (via isLiveCampaignRun) and the session_start detached-run restore. */
export function isLiveDetachedRun(
  run: { status: string; detached?: boolean; pid?: unknown },
  probe: LivenessProbe = defaultLivenessProbe,
): boolean {
  if (run.status !== "running") return false;
  if (!run.detached) return true;
  if (!Number.isInteger(run.pid) || (run.pid as number) < 1) return false;
  return signal0SaysAlive(run.pid as number, probe);
}

/** Dead-host staleness (campaign-control-upgrade): the explicit conjunction running + detached +
 *  integer pid >= 1 + signal-0 dead. Deliberately NOT `!isLiveDetachedRun`: a pid-less or
 *  non-detached run is never stale - missing owner identity is not proof that execution stopped
 *  (fork rule, store.ts RunState.foregroundOwner). EPERM counts as alive, exactly like the
 *  duplicate-run guard, so the listing never disagrees with the guard about duplicates. */
export function isStaleRun(
  run: { status: string; detached?: boolean; pid?: unknown },
  probe: LivenessProbe = defaultLivenessProbe,
): boolean {
  return run.status === "running" && run.detached === true
    && Number.isInteger(run.pid) && (run.pid as number) >= 1
    && !signal0SaysAlive(run.pid as number, probe);
}

/** Signal-0 alone cannot see "pid alive but NOT the runner" (pid reuse, lingering teardown):
 *  the Relampa zombie ...mxt0n66l carried detached:true with a dead pid, yet resume called it
 *  live because the pid answered signal-0 at probe time. Second evidence channel: a detached
 *  run that never started any phase (phases empty) and has not touched its state for the
 *  freeze window is dead by definition - a live runner fills phases within seconds of start
 *  and keeps touching state at phase transitions, so an old frozen empty-phases state is not
 *  a live run. Independent of the probe on purpose. */
export const FREEZE_ZOMBIE_MS = 10 * 60 * 1000;

export function isFreezeZombieRun(
  run: { status: string; detached?: boolean; phases?: unknown; updatedAt?: unknown },
  now: number = Date.now(),
): boolean {
  if (run.status !== "running" || run.detached !== true) return false;
  if (!run.phases || typeof run.phases !== "object" || Array.isArray(run.phases)) return false;
  if (Object.keys(run.phases as Record<string, unknown>).length !== 0) return false;
  return typeof run.updatedAt === "number" && now - run.updatedAt > FREEZE_ZOMBIE_MS;
}

/** Detached campaign state can outlive its process; only such runs need a pid liveness check. */
export function isLiveCampaignRun(run: { status: string; flowName: string; detached?: boolean; pid?: unknown }): boolean {
  return run.flowName.startsWith("agile-campaign-") && isLiveDetachedRun(run);
}

/** Flow-name prefix of the isolated worktree launches: the eight-phase `agile-focus-worktree` def
 *  and its `agile-focus-worktree-focus-only` variant both carry it; the base `agile-focus` flow
 *  never does, so a direct base launch stays distinguishable from a worktree launch. */
export const FOCUS_WORKTREE_FLOW_PREFIX = "agile-focus-worktree";

/** True for the saved worktree flows (both the eight-phase def and the focus-only variant). */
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
  /** Recorded runner identity of a detached run; the stale overlay reads both to decide whether
   *  a `running` row is actually a dead host (campaign-control-upgrade invariant 2: read-only
   *  overlay, the engine keeps owning the file). */
  pid?: number;
  detached?: boolean;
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
  opts: { status?: string; limit?: number; probe?: LivenessProbe } = {},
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
    const state = parsed as { flowName?: unknown; status?: unknown; createdAt?: unknown; updatedAt?: unknown; phases?: unknown; pid?: unknown; detached?: unknown };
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
      // Freeze-zombie evidence (empty phases + frozen state) is computed on the full state here:
      // the row projection below carries no phases, and the overlay needs the flag.
      frozen: isFreezeZombieRun(state as { status: string; detached?: boolean; phases?: unknown; updatedAt?: unknown }),
      phase: activePhase(state.phases),
      pid: typeof state.pid === "number" ? state.pid : undefined,
      detached: typeof state.detached === "boolean" ? state.detached : undefined,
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

  // The status filter matches the ON-DISK status (invariant: no new filter values; a dead-host
  // run stays discoverable under status=running). The stale overlay is applied afterwards as a
  // read-only reporting layer: the row's reported status becomes failed-stale, the file is untouched.
  const filtered = opts.status === undefined ? rows : rows.filter((run) => run.status === opts.status);
  const probe = opts.probe ?? defaultLivenessProbe;
  const displayed = filtered.map((run) => (isStaleRun(run, probe) || run.frozen === true ? { ...run, status: "failed-stale" } : run));
  displayed.sort((a, b) => recencyOf(b) - recencyOf(a)); // newest-first; stable keeps scan order on ties
  const limit = opts.limit === undefined ? DEFAULT_CAMPAIGN_LIST_LIMIT : Math.max(0, Math.floor(opts.limit));
  return { runs: displayed.slice(0, limit), skipped };
}

export interface CampaignsInput {
  action?: "list" | "stop" | "resume" | "logs";
  cwd?: string;
  status?: string;
  limit?: number;
  runId?: string;
  taskId?: string;
  lines?: number;
}

/** Default tail size for `agile_campaigns action=logs` (requirements source: default 200 lines). */
export const DEFAULT_LOG_TAIL_LINES = 200;

/** Read the last `count` lines of a text file. The file's trailing newline is not a line;
 *  an empty file has zero lines. Read-only: the file is never modified. */
function tailLines(file: string, count: number): { lines: string[]; totalLines: number } {
  const raw = fs.readFileSync(file, "utf8");
  if (raw === "") return { lines: [], totalLines: 0 };
  let all = raw.split(/\r?\n/);
  if (all[all.length - 1] === "") all = all.slice(0, -1);
  return { lines: all.slice(-count), totalLines: all.length };
}

/** Run-suffixed evidence variants (`<prefix>.<runId>.json`, report.mjs binds leaf results and
 *  campaign summaries to the campaign's tail run id): newest first, name order on ties. */
function runSuffixedResults(resultsDir: string, prefix: string): string[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(resultsDir).filter((name) => name.startsWith(`${prefix}.`) && name.endsWith(".json"));
  } catch {
    return [];
  }
  const mtimeOf = (file: string): number => {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  };
  return names
    .map((name) => path.join(resultsDir, name))
    .sort((a, b) => mtimeOf(b) - mtimeOf(a) || a.localeCompare(b));
}

/** Run ids are engine-generated (uuid/hex slugs); the pattern doubles as a path-traversal guard
 *  for the runId-driven file lookups of resume and logs. */
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Locate a run's state file the way the store discovers runs: per-flow subdirectories first
 *  (sorted, store dedupe order), then the legacy flat copy. Undefined when no run carries the id. */
function findRunStateFile(runsRoot: string, runId: string): string | undefined {
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(runsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    dirs = [];
  }
  for (const dirName of dirs) {
    const file = path.join(runsRoot, dirName, `${runId}.json`);
    if (fs.existsSync(file)) return file;
  }
  const flat = path.join(runsRoot, `${runId}.json`);
  return fs.existsSync(flat) ? flat : undefined;
}

/** One leaf phase of the persisted campaign def: its br task id (leaf-<taskId>) and the baked
 *  arg defaults buildCampaignDef embedded (issue, repoCwd, worktreeCwd, gateCommand, mergeModel). */
interface PersistedLeafPhase {
  taskId: string;
  args: Record<string, { default?: unknown }>;
}

function persistedLeafPhases(def: unknown): PersistedLeafPhase[] {
  const phases = Array.isArray((def as { phases?: unknown } | undefined)?.phases) ? ((def as { phases: unknown[] }).phases) : [];
  const leaves: PersistedLeafPhase[] = [];
  for (const phase of phases) {
    const id = (phase as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string" || !id.startsWith("leaf-")) continue;
    const taskId = id.slice("leaf-".length);
    if (!taskId) continue;
    const args = (phase as { def?: { args?: unknown } } | undefined)?.def?.args;
    leaves.push({ taskId, args: args && typeof args === "object" ? (args as Record<string, { default?: unknown }>) : {} });
  }
  return leaves;
}

function bakedArg(leaf: PersistedLeafPhase | undefined, key: string): unknown {
  return leaf?.args?.[key]?.default;
}

/** Launch parameters resume recovers from a run's persisted def: the br task ids derived from the
 *  leaf-* phase ids plus the baked gateCommand (testCommand), mergeModel and, when the persisted
 *  campaign-end-gate phase carries it, the endGate option (review 2026-12-18 minor 1: resume must
 *  not silently drop the blocking gate). */
export interface CampaignResumeInput {
  tasks: string[];
  testCommand: string;
  mergeModel?: string;
  endGate?: boolean;
}

export interface CampaignResumeOptions {
  /** The run's repo: run-state cwd when present, else the first leaf's baked repoCwd. */
  cwd: string;
  ui?: TaskflowUi;
  getHost: (cwd: string) => TaskflowHost | Promise<TaskflowHost>;
}

/** The launch entry resume delegates to: in production runLaunch itself (the exact agile_run
 *  entry), injected through campaignsTool's ctx because launch.ts already imports
 *  taskflow-launch.ts and a direct import here would close a module cycle. */
export type CampaignResumeLaunch = (input: CampaignResumeInput, opts: CampaignResumeOptions) => Promise<Record<string, unknown>>;

/**
 * `agile_campaigns` backend: list scans the on-disk run state (no host needed); stop delegates
 * to the same host control channel `agile_taskflow` uses; resume recovers a stale-or-failed
 * campaign's launch parameters from its persisted def and relaunches through the injected
 * launch entry (runLaunch). Pure of the extension closure so tests stub the host factory, the
 * launch entry and the liveness probe, and scan fixture directories. `ctx.probe` injects the
 * signal-0 liveness probe (tests); production leaves it undefined and uses process.kill.
 */
export function campaignsTool(
  pi: ExtensionAPI,
  ctx: { cwd: string; ui?: TaskflowUi; probe?: LivenessProbe; resumeLaunch?: CampaignResumeLaunch },
  hostFactory?: (pi: ExtensionAPI, opts: { cwd: string }) => TaskflowHost,
  wake?: Parameters<typeof taskflowLaunchTool>[3],
) {
  const launch = taskflowLaunchTool(pi, { cwd: ctx.cwd, ui: ctx.ui }, hostFactory, wake);
  return async (input: CampaignsInput = {}) => {
    try {
      const action = input.action ?? "list";
      if (action === "list") {
        return { ok: true as const, result: scanCampaignRuns(resolve(ctx.cwd, ".pi", "taskflows", "runs"), { status: input.status, limit: input.limit, probe: ctx.probe }) };
      }
      if (action === "resume") {
        const runId = input.runId?.trim();
        if (!runId) throw new Error("resume requires runId");
        if (!RUN_ID_PATTERN.test(runId)) throw new Error(`unsafe run id: ${runId}`);
        if (!ctx.resumeLaunch) throw new Error("resume is not wired in this host");
        const runsRoot = resolve(ctx.cwd, ".pi", "taskflows", "runs");
        const file = findRunStateFile(runsRoot, runId);
        if (!file) throw new Error(`run ${runId} not found under ${runsRoot}`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (error) {
          throw new Error(`run ${runId} state is unreadable: ${error instanceof Error ? error.message : String(error)}`);
        }
        const state = parsed as { runId?: unknown; flowName?: unknown; status?: unknown; cwd?: unknown; detached?: unknown; pid?: unknown; def?: unknown };
        if (state.runId !== runId) throw new Error(`run state file ${file} does not carry run id ${runId}`);
        const flowName = typeof state.flowName === "string" ? state.flowName : "";
        if (!flowName.startsWith("agile-campaign-")) throw new Error(`run ${runId} is not a campaign run (flow: ${flowName || "unknown"})`);
        const probe = ctx.probe ?? defaultLivenessProbe;
        const liveness = { status: typeof state.status === "string" ? state.status : "", detached: state.detached, pid: state.pid };
        // A freeze-zombie outranks the signal-0 verdict: its pid may answer signal-0 (reuse /
        // lingering teardown) while the run itself never started - the ...mxt0n66l failure mode.
        const zombie = isFreezeZombieRun(state as { status: string; detached?: boolean; phases?: unknown; updatedAt?: unknown });
        if (!zombie && isLiveDetachedRun(liveness, probe)) throw new Error(`run ${runId} is still live; stop it before resuming`);
        if (!zombie && !isStaleRun(liveness, probe) && liveness.status !== "failed") {
          throw new Error(`run ${runId} is ${liveness.status || "unknown"}; only stale (dead-host) or failed campaign runs can be resumed`);
        }
        const leaves = persistedLeafPhases(state.def);
        if (leaves.length === 0) throw new Error(`cannot resume run ${runId}: its persisted def carries no leaf-* phases to derive task ids from`);
        const gateCommand = bakedArg(leaves[0], "gateCommand");
        if (typeof gateCommand !== "string" || !gateCommand.trim()) {
          throw new Error(`cannot resume run ${runId}: launch parameter gateCommand (testCommand) is missing from the persisted def`);
        }
        const repoCwd = bakedArg(leaves[0], "repoCwd");
        const repo = typeof state.cwd === "string" && state.cwd.trim() ? state.cwd : typeof repoCwd === "string" ? repoCwd : "";
        if (!repo.trim()) throw new Error(`cannot resume run ${runId}: launch parameter repo is missing from the run state and the persisted def`);
        const mergeModel = bakedArg(leaves[0], "mergeModel");
        // The endGate option is not a baked leaf arg: recover it from the persisted
        // campaign-end-gate phase's --end-gate argv flag (review 2026-12-18 minor 1).
        const persistedPhases = Array.isArray((state.def as { phases?: unknown } | undefined)?.phases)
          ? (state.def as { phases: Array<Record<string, unknown>> }).phases
          : [];
        const endGateRun = persistedPhases.find((phase) => phase.id === "campaign-end-gate")?.run;
        const endGate = Array.isArray(endGateRun) && endGateRun.includes("--end-gate");
        const resumeInput: CampaignResumeInput = {
          tasks: leaves.map((leaf) => leaf.taskId),
          testCommand: gateCommand.trim(),
          ...(typeof mergeModel === "string" && mergeModel.trim() ? { mergeModel: mergeModel.trim() } : {}),
          ...(endGate ? { endGate: true } : {}),
        };
        const outcome = await ctx.resumeLaunch(resumeInput, {
          cwd: repo,
          ui: ctx.ui,
          getHost: (cwd) => hostFactory ? hostFactory(pi, { cwd }) : getTaskflowHost(pi, cwd, wake),
        });
        return { ok: true as const, result: outcome };
      }
      if (action === "logs") {
        const runId = input.runId?.trim();
        if (!runId) throw new Error("logs requires runId");
        if (!RUN_ID_PATTERN.test(runId)) throw new Error(`unsafe run id: ${runId}`);
        const taskId = input.taskId?.trim();
        if (taskId && !RUN_ID_PATTERN.test(taskId)) throw new Error(`unsafe task id: ${taskId}`);
        const lines = input.lines === undefined ? DEFAULT_LOG_TAIL_LINES : input.lines;
        if (!Number.isInteger(lines) || lines < 1) throw new Error(`lines must be a positive integer (got ${JSON.stringify(input.lines)})`);
        const runsRoot = resolve(ctx.cwd, ".pi", "taskflows", "runs");
        const file = findRunStateFile(runsRoot, runId);
        if (!file) throw new Error(`run ${runId} not found under ${runsRoot}`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (error) {
          throw new Error(`run ${runId} state is unreadable: ${error instanceof Error ? error.message : String(error)}`);
        }
        const state = parsed as { runId?: unknown; flowName?: unknown; cwd?: unknown; def?: unknown };
        if (state.runId !== runId) throw new Error(`run state file ${file} does not carry run id ${runId}`);
        // Evidence search (read-only, campaign-control-upgrade invariant 5): the leaf worktree's
        // merge-gate artifacts first (baked worktreeCwd, else the launcher's worktree-root
        // convention), then the per-task result JSON under the repo's .pi/taskflows/results;
        // without a taskId, campaign-level result JSON only. The first existing candidate wins.
        const repo = typeof state.cwd === "string" ? state.cwd : "";
        const resultsDir = repo.trim() ? path.join(repo, ".pi", "taskflows", "results") : "";
        const candidates: string[] = [];
        if (taskId) {
          const leaf = persistedLeafPhases(state.def).find((phase) => phase.taskId === taskId);
          const bakedWorktree = bakedArg(leaf, "worktreeCwd");
          const worktree = typeof bakedWorktree === "string" && bakedWorktree.trim()
            ? bakedWorktree
            : repo.trim() ? path.join(campaignWorktreeRoot(repo), taskId) : "";
          if (worktree) {
            candidates.push(path.join(worktree, ".taskflow-mvp", "post-merge-gate.log"));
            candidates.push(path.join(worktree, ".taskflow-mvp", "post-merge-gate.json"));
          }
          if (resultsDir) {
            candidates.push(path.join(resultsDir, `${taskId}.json`));
            candidates.push(...runSuffixedResults(resultsDir, taskId));
          }
        } else if (resultsDir) {
          candidates.push(path.join(resultsDir, "campaign-integration.json"));
          const flowName = typeof state.flowName === "string" ? state.flowName : "";
          if (flowName) {
            candidates.push(path.join(resultsDir, `campaign-${flowName}.json`));
            candidates.push(...runSuffixedResults(resultsDir, `campaign-${flowName}`));
          }
        }
        const found = candidates.find((candidate) => {
          try {
            return fs.statSync(candidate).isFile();
          } catch {
            return false;
          }
        });
        if (!found) {
          const searched = candidates.length ? candidates.join(", ") : "nothing (the run state carries no worktree or repo path)";
          throw new Error(`no evidence for run ${runId}${taskId ? ` (task ${taskId})` : ""}: searched ${searched}`);
        }
        const { lines: tail, totalLines } = tailLines(found, lines);
        return { ok: true as const, result: { runId, ...(taskId ? { taskId } : {}), source: found, lineCount: tail.length, totalLines, lines: tail } };
      }
      if (action !== "stop") throw new Error(`unsupported action: ${action}`);
      const runId = input.runId?.trim() ?? "";
      if (!runId) throw new Error("stop requires runId");
      if (!RUN_ID_PATTERN.test(runId)) throw new Error(`unsafe run id: ${runId}`);
      // A dead or frozen runner cannot answer the host control channel, so the state file would
      // stay "running" forever (Relampa zombie ...mxt0n66l: manual file deletion was the only
      // cure). Terminalize it here - best-effort control stop first, then the state flip.
      const probe = ctx.probe ?? defaultLivenessProbe;
      const runsRoot = resolve(ctx.cwd, ".pi", "taskflows", "runs");
      const file = findRunStateFile(runsRoot, runId);
      let state: Record<string, unknown> | undefined;
      if (file) {
        try { state = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>; } catch { state = undefined; }
      }
      const unreachable = !!state
        && (isStaleRun({ status: String(state.status ?? ""), detached: state.detached, pid: state.pid }, probe)
          || isFreezeZombieRun(state as { status: string; detached?: boolean; phases?: unknown; updatedAt?: unknown }));
      if (!unreachable || !file) return launch({ action: "stop", runId });
      try { await launch({ action: "stop", runId }); } catch { /* runner unreachable: the expected case */ }
      const fresh = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      if (fresh.status === "running") {
        fresh.status = "failed";
        const phases = fresh.phases && typeof fresh.phases === "object" && !Array.isArray(fresh.phases)
          ? (fresh.phases as Record<string, unknown>) : {};
        phases.__detach__ = { id: "__detach__", status: "failed", endedAt: Date.now(), error: "stop: runner unreachable (dead pid or frozen before the first phase); terminalized by pi-agile stop" };
        fresh.phases = phases;
        fs.writeFileSync(file, JSON.stringify(fresh, null, 2));
      }
      return { ok: true as const, result: { runId, status: fresh.status, terminalized: true } };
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
