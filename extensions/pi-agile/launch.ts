/**
 * launch.ts — agile_run: legacy dry-run snapshot and in-memory Taskflow launch.
 *
 * 1. read-only br check: the epic exists, has open leaves, closed leaves have no open deps;
 * 2. snapshot of the open leaves in the shape the engine reads (workflows/agile-loop.js normalizeLeaf);
 * 3. defaults + validation of the launch arguments;
 * 4. output: the engine workflow path, its args and a copyable subagent call line.
 */

import { spawn, spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { readEpic, runBr, type BrIssue, type BrRunner } from "./br.ts";
import { buildCampaignDef, resolveEpicLeafIds } from "./campaign.ts";
import { acquireLeavesForCampaign, poolEnabled, poolRoot, releaseAcquiredLeases, POOL_IDLE_HOURS_DEFAULT } from "./workspace-pool.ts";
import { codeFields } from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";
import { attachLaunchedRun, isLiveCampaignRun, ORCHESTRATOR_TARGET_ENV, launchTaskflow, resolveOrchestratorTarget, type TaskflowHost, type TaskflowUi } from "./taskflow-launch.ts";
import { packageRoot } from "./taskflow-install.ts";
import { checkModels, cliModelProbe, describeModelProblem, type ModelListProbe } from "./model-check.ts";
import { launchProgress } from "./status.ts";

/** Absolute path of the campaign engine, resolved from this file (extensions/pi-agile -> repo root). */
export const ENGINE_WORKFLOW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../workflows/agile-loop.js");
/** Default maximum campaign runtime (4 hours). Override per launch with launchTimeoutMs (input) or PI_AGILE_LAUNCH_TIMEOUT_MS (env). */
export const LAUNCH_TIMEOUT_MS = 14400000;

/** Env naming the operator's dev checkout: the code-freshness gate compares its HEAD against the
 *  HEAD of the pi-agile copy this process loaded its modules from (pi-agile-1vm.1). Unset on machines
 *  without a dev/install split: there is nothing to compare against and the gate stays a no-op. */
export const DEV_ROOT_ENV = "PI_AGILE_DEV_ROOT";

export interface CodeFreshnessCheck {
  /** Dev checkout root. Defaults to process.env.PI_AGILE_DEV_ROOT; empty/missing disables the gate. */
  devRoot?: string;
  /** Root of the loaded pi-agile package. Defaults to packageRoot() (where import.meta.url resolves). */
  loadedRoot?: string;
  /** Resolves a root's git HEAD. Defaults to `git -C <root> rev-parse HEAD`; tests inject stubs. */
  headOf?: (root: string) => string | undefined;
}

function gitHead(root: string): string | undefined {
  try {
    const result = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
    if (result.status !== 0) return undefined;
    const head = String(result.stdout ?? "").trim();
    return /^[0-9a-f]{7,64}$/i.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

/** Windows paths are case-insensitive; the two roots must compare the way the file system does. */
function sameRoot(a: string, b: string): boolean {
  return a === b || (process.platform === "win32" && a.toLowerCase() === b.toLowerCase());
}

/** Opportunistic worktree prune (owner decision 2026-12-18): leaf worktrees older than the max
 *  age (24h default) are deleted by a DETACHED background process with a wall-clock budget, so a
 *  slow scan (HDD + antivirus stat overhead measured over minutes on this machine) never sits on
 *  the launch path: the hook spawns, unrefs and returns at once; failures and a killed budget are
 *  invisible by contract. Exported for unit tests. */
export const PRUNE_BUDGET_SECONDS = 900;

export function pruneStaleWorktrees(opts: { scriptPath?: string; maxAgeHours?: number; budgetSeconds?: number } = {}): { started: boolean } {
  const script = opts.scriptPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/prune-worktrees.mjs");
  const args = [
    script,
    "--max-age-hours", String(opts.maxAgeHours ?? 24),
    "--budget-seconds", String(opts.budgetSeconds ?? PRUNE_BUDGET_SECONDS),
  ];
  try {
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => { /* background prune is best-effort by contract */ });
    child.unref();
    return { started: true };
  } catch {
    return { started: false };
  }
}

/** Pool GC (openspec shared-workspace-pool): aged idle slots of one pool root are deleted by a
 *  DETACHED background process — the same fire-and-forget contract as the worktree prune, so a slow
 *  scan never sits on the launch path. Idle threshold: TF_MVP_POOL_IDLE_HOURS, else the 7-day
 *  default (POOL_IDLE_HOURS_DEFAULT). Exported for unit tests. */
export function spawnPoolGc(opts: { scriptPath?: string; root: string; repo: string; idleHours?: number }): { started: boolean } {
  const script = opts.scriptPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/pool-gc.mjs");
  const envIdle = Number(process.env.TF_MVP_POOL_IDLE_HOURS);
  const idleHours = opts.idleHours ?? (Number.isFinite(envIdle) && envIdle >= 0 ? envIdle : POOL_IDLE_HOURS_DEFAULT);
  const args = [script, "--root", opts.root, "--repo", opts.repo, "--idle-hours", String(idleHours)];
  try {
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => { /* background GC is best-effort by contract */ });
    child.unref();
    return { started: true };
  } catch {
    return { started: false };
  }
}

/**
 * Code-freshness gate (pi-agile-1vm.1): refuses the launch when the running Pi process loaded its
 * pi-agile modules at startup and they no longer match the dev checkout. `release.ps1 -Sync` refreshes
 * disk without refreshing a live process's module graph, so the frozen def can be built from code older
 * than the committed source (pi-agile-y0x/mx9briyn: campaign-integration frozen without the TF_MVP_RUN_ID
 * pair that dev commit ac27e6a already carried). When the roots differ, the diagnostic names BOTH sides -
 * dev root/HEAD and loaded root/HEAD - and the launch stops; an unverifiable HEAD also refuses, because a
 * silent fallback to an installed module older than dev is exactly the failure this gate exists to kill.
 * Identity (the extension was loaded from the dev checkout itself) is fresh by construction.
 */
export function assertLaunchCodeFresh(check: CodeFreshnessCheck = {}): void {
  const devRoot = (check.devRoot ?? process.env[DEV_ROOT_ENV] ?? "").trim();
  if (!devRoot) return;
  const devRootPath = path.resolve(devRoot);
  const loadedRoot = path.resolve(check.loadedRoot ?? packageRoot());
  if (sameRoot(loadedRoot, devRootPath)) return;
  const headOf = check.headOf ?? gitHead;
  const devHead = headOf(devRootPath);
  const loadedHead = headOf(loadedRoot);
  if (devHead && loadedHead && devHead === loadedHead) return;
  const loadedModule = path.join(path.dirname(fileURLToPath(import.meta.url)), "campaign.ts");
  throw new Error(
    `refusing to launch: the running Pi process loaded its pi-agile modules at startup and they are not code-fresh. `
    + `dev ${devRootPath} @ ${devHead ?? "<unresolved HEAD>"}; loaded ${loadedRoot} @ ${loadedHead ?? "<unresolved HEAD>"} (module: ${loadedModule}). `
    + `A release.ps1 -Sync after startup only refreshed disk - this process still runs the old module graph. `
    + `Restart Pi so the campaign def is frozen from current source; there is no silent fallback to a stale installed module.`
  );
}

const DEFAULT_SPRINT_TASKS = 3;
const DEFAULT_MAX_SPRINTS = 3;
const DEFAULT_MAX_PARALLEL = 3;

export interface LaunchInput {
  action?: "plan" | "start";
  attachUi?: boolean;
  /** br epic id: its open leaves fan out into a campaign (exactly one of epic or tasks). */
  epic?: string;
  /** br task ids run directly as leaves, without epic orchestration (exactly one of epic or tasks).
   *  br pi-agile-c3dj: the campaign builder already had this branch; the launch input is new. */
  tasks?: string[];
  testCommand: string;
  cwd?: string;
  sprintTasks?: number;
  maxSprints?: number;
  maxParallel?: number;
  mergeApproval?: string;
  workModels?: string[];
  reviewModels?: string[];
  /** Explicit model id for the merge-agent phase of the worktree path; validated against the
   *  live registry before any launch work (agile-focus-worktree 4.5). */
  mergeModel?: string;
  bundleScript?: string;
  /** Keep reviewer/worker session transcripts for post-mortem analysis of this campaign. */
  debug?: boolean;
  /** Maximum campaign runtime in milliseconds; default LAUNCH_TIMEOUT_MS (4 h), env PI_AGILE_LAUNCH_TIMEOUT_MS may override. */
  launchTimeoutMs?: number;
  /** Session id of the live Pi session campaign children must target with supervisor questions.
   *  A fresh headless launcher would otherwise stamp its own (soon-dead) session into
   *  PI_SUBAGENT_ORCHESTRATOR_TARGET; env PI_AGILE_ORCHESTRATOR_TARGET is the equivalent channel for
   *  launches where tool arguments cannot carry it (pi-agile-1vm.1 acceptance 2). */
  orchestratorTarget?: string;
  /** Campaign-end blocking gate: off by default; true bakes --end-gate into the phase so the
   *  full gate file set runs once on the merged tree and fails the campaign on red (owner
   *  decision 2026-12-18 option d; enabling conditions in docs/CAMPAIGN.md). */
  endGate?: boolean;
  /** Authoritative owner/prior-review corrections fed to plan-author for every leaf (default: empty). */
  planSeed?: string;
}

/** Leaf in the engine's brTasks shape (normalizeLeaf fields). */
export interface EngineLeaf {
  id: string;
  title: string;
  rationale: string;
  acceptance: string;
  files_hint: string;
  measure: string;
  deps: string[];
  open: boolean;
  review: string;
}

export interface LaunchPlan {
  workflow: string;
  args: Record<string, unknown>;
  cwd: string;
  timeoutMs: number;
  warnings: string[];
  call: string;
}

export interface LaunchOptions {
  cwd: string;
  run?: BrRunner;
  modelProbe?: ModelListProbe;
  /** Overrides how the code-freshness gate resolves a root's git HEAD (tests inject deterministic stubs). */
  headOf?: (root: string) => string | undefined;
  /** Overrides the prune script path (tests inject a stub; the hook is fire-and-forget). */
  pruneScript?: string;
}

// No caps anywhere: the leaf text is trusted br data and workers read it verbatim
// (прецедент pi-agile-ocd: a 300-char cap silently dropped multi-part acceptance items and cut
// rationales mid-sentence). files_hint is the literal CSV from the shared parser and is NEVER cut
// either: a mid-path truncation points gates at a file that does not exist (pi-agile-7c6.1 item 5).
const REVIEW_RE = /\breview\s*:\s*(full|lite|none)\b/i;

function positiveInt(value: unknown, fallback: number, name: string): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer (got ${String(value)})`);
  return n;
}

/** Trimmed, de-duplicated br task ids from the optional `tasks` launch input. */
function selectTaskIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("tasks must be an array of br task ids");
  return [...new Set(value.map((id) => String(id).trim()).filter((id) => id !== ""))];
}

function modelList(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${name} must be an array of model ids`);
  return value.map((v) => String(v).trim()).filter((v) => v !== "");
}

/**
 * Maps a br leaf to the engine snapshot. Deps on closed leaves are dropped: already satisfied.
 * The field forms are read by the SAME parser the campaign uses (inline-leaf.mjs codeFields):
 * identical filesHint/acceptance for the same description on every path. Near-miss markers, two
 * different field lines and unparseable Files tokens fail the launch HERE, naming the leaf.
 * Files is optional; when present it is a planning hint rather than a hard gate fence.
 */
function toEngineLeaf(issue: BrIssue, closedIds: Set<string>): EngineLeaf {
  const desc = issue.description;
  const parsed = codeFields(desc);
  if (parsed.fieldProblems?.length) throw new Error(`leaf ${issue.id}: ${parsed.fieldProblems.join("; ")}`);
  // pi-agile-ex4o: unparseable Files tokens no longer fail launch — the hint is informational.
  const tier = REVIEW_RE.exec(desc);
  return {
    id: issue.id,
    title: issue.title,
    rationale: desc,
    acceptance: parsed.acceptance,
    files_hint: parsed.filesHint,
    measure: parsed.measure,
    deps: issue.dependencies
      .filter((d) => d.dependency_type === "blocks" && !closedIds.has(d.id))
      .map((d) => d.id),
    open: issue.status !== "closed",
    review: tier ? tier[1].toLowerCase() : "full",
  };
}

/**
 * Plans an agile_run launch. Throws an Error with a readable message on any invalid input
 * or br inconsistency. Only read-only br commands are issued (via opts.run, default `br`).
 */
export async function planLaunch(input: LaunchInput, opts: LaunchOptions): Promise<LaunchPlan> {
  // The dry-run snapshot describes the legacy epic engine only; a tasks-mode start is a Taskflow
  // worktree def, so simulate it would be a lie. Refuse explicitly instead of returning epic args.
  if (selectTaskIds(input.tasks).length) {
    throw new Error("action=plan is a read-only snapshot of the legacy epic engine; tasks mode launches through the Taskflow worktree def, so plan is not supported for tasks — use action=start (it validates the task before creating any run)");
  }
  const epicId = String(input.epic ?? "").trim();
  const testCommand = String(input.testCommand ?? "").trim();
  if (!epicId) throw new Error("epic is required (br epic id)");
  if (!testCommand) throw new Error("testCommand is required (the host gate: no gate -> no launch)");
  if (/(^|\s)[A-Za-z_][A-Za-z0-9_]*=\S*\s/.test(testCommand) && !/^"/.test(testCommand)) {
    throw new Error(
      'testCommand looks like it carries a shell env-prefix ("VAR=... cmd"). The gate spawns through'
      + ' spawnSync without a shell, where an env prefix is executed as the program name (live failure:'
      + ' PI_TASKFLOW_BUILTIN_AGENTS_DIR= ... -> spawnSync ENOENT, one campaign lost). Export the'
      + ' variable in the environment or wrap the whole command in a shell script instead.',
    );
  }

  const mergeApproval = input.mergeApproval === undefined ? "auto" : String(input.mergeApproval).trim().toLowerCase();
  if (mergeApproval !== "auto" && mergeApproval !== "confirm") {
    throw new Error(`mergeApproval must be 'auto' or 'confirm' (got ${String(input.mergeApproval)})`);
  }
  const sprintTasks = positiveInt(input.sprintTasks, DEFAULT_SPRINT_TASKS, "sprintTasks");
  const maxSprints = positiveInt(input.maxSprints, DEFAULT_MAX_SPRINTS, "maxSprints");
  const maxParallel = positiveInt(input.maxParallel, DEFAULT_MAX_PARALLEL, "maxParallel");
  const workModels = modelList(input.workModels, "workModels");
  const reviewModels = modelList(input.reviewModels, "reviewModels");
  const mergeModel = input.mergeModel === undefined || input.mergeModel === null ? "" : String(input.mergeModel).trim();
  // Reviewer independence comes from a fresh session and prompt, not from a different model id
  // (br pi-agile-y8f.1). The same cheap model may author and review as long as the phases differ.
  const bundleScript = typeof input.bundleScript === "string" ? input.bundleScript.trim() : "";
  // A campaign running longer than the launch timeout is killed unconditionally; operators with >4h
  // campaigns raise it here (or via PI_AGILE_LAUNCH_TIMEOUT_MS) instead of editing source (br pi-agile-eax.1).
  const launchTimeoutEnv = process.env.PI_AGILE_LAUNCH_TIMEOUT_MS?.trim();
  const launchTimeoutMs = positiveInt(input.launchTimeoutMs ?? (launchTimeoutEnv || undefined), LAUNCH_TIMEOUT_MS, "launchTimeoutMs");
  const cwd = input.cwd && String(input.cwd).trim() ? String(input.cwd).trim() : opts.cwd;

  const { epic, leaves, nonLeaves } = await readEpic(opts.run ?? runBr, epicId, cwd);
  if (leaves.length === 0) throw new Error(`epic ${epicId} has no leaves (no children without children)`);

  const closedIds = new Set(leaves.filter((l) => l.status === "closed").map((l) => l.id));
  const openIds = new Set(leaves.filter((l) => l.status !== "closed").map((l) => l.id));
  for (const leaf of leaves) {
    if (leaf.status !== "closed") continue;
    const openDep = leaf.dependencies.find((d) => d.dependency_type === "blocks" && openIds.has(d.id));
    if (openDep) throw new Error(`br inconsistency: closed leaf ${leaf.id} depends on open leaf ${openDep.id}`);
  }
  const open = leaves.filter((l) => l.status !== "closed");
  if (open.length === 0) throw new Error(`epic ${epicId} has no open leaves (nothing to launch)`);

  const warnings: string[] = [];
  if (nonLeaves.length) {
    warnings.push(`epic ${epicId}: children with their own children are NOT campaign leaves (closed placeholders do this): ${nonLeaves.join(", ")}. If one of them is real work, clean up its children and relaunch.`);
  }
  const brTasks = open.map((l) => toEngineLeaf(l, closedIds));
  const args: Record<string, unknown> = {
    description: `Close br epic ${epicId} (${epic.title}): every open leaf merged and closed in br`,
    testCommand,
    taskSource: "br-epic",
    brEpic: epicId,
    brTasks,
    doneWhen: "br-epic-closed",
    mergeApproval,
    sprintTasks,
    maxSprints,
    maxParallel,
  };
  if (workModels.length) args.workModels = workModels;
  if (reviewModels.length) args.reviewModels = reviewModels;
  // Forwarded when set so the dry-run snapshot never silently drops it.
  if (mergeModel) args.mergeModel = mergeModel;
  if (bundleScript) args.bundleScript = bundleScript;

  if (!bundleScript) {
    warnings.push("bundleScript not set: the campaign runs without the STEP 0 context bundle (children discover context themselves)");
  }
  for (const t of brTasks) {
    if (!t.files_hint) warnings.push(`leaf ${t.id}: no "Files:/Файлы:" line - files_hint left empty (paths in the prose are not used)`);
  }

  const call = `subagent({ workflow: ${JSON.stringify(ENGINE_WORKFLOW)}, args: ${JSON.stringify(args)}, async: true, options: { timeoutMs: ${launchTimeoutMs} } })`;
  return { workflow: ENGINE_WORKFLOW, args, cwd, timeoutMs: launchTimeoutMs, warnings, call };
}

/** Lease the epic's leaves into the workspace pool BEFORE the def is built (openspec
 *  shared-workspace-pool): the slot paths are baked into every leaf phase as worktreeCwd, and a
 *  leaf is never given a non-pool path. Returns undefined when the pool is disabled
 *  (TF_MVP_WORKTREE_POOL=0 — today's behavior). Epic-campaign launches only: tasks-mode and
 *  direct launches never reach here. Exported for unit tests. */
export async function prepareEpicPoolLeases(input: {
  repo: string;
  epic: string;
  run: BrRunner;
  campaign?: string;
  /** Test seam: an explicit pool root (default poolRoot(repo), the campaign worktree-root ladder). */
  root?: string;
  isProcessAlive?: (pid: number) => boolean;
  log?: (message: string) => void;
  env?: Record<string, string | undefined>;
}): Promise<{ root: string; leafWorktrees: Record<string, string> } | undefined> {
  const env = input.env ?? process.env;
  if (!poolEnabled(env)) return undefined;
  const root = path.resolve(input.root ?? poolRoot(input.repo));
  const leafIds = await resolveEpicLeafIds(input.run, input.epic, input.repo);
  // Staleness threshold (spec req 5): an aged lease whose owner is alive is quarantined, never
  // handed to another leaf. Operator override in hours; default 8h (POOL_LEASE_STALE_MS_DEFAULT).
  const envStaleHours = Number(env.TF_MVP_POOL_LEASE_STALE_HOURS);
  const staleMs = Number.isFinite(envStaleHours) && envStaleHours > 0 ? envStaleHours * 3_600_000 : undefined;
  return {
    root,
    leafWorktrees: acquireLeavesForCampaign({
      repo: input.repo, leafIds, root,
      campaign: input.campaign ?? null,
      ...(input.isProcessAlive ? { isProcessAlive: input.isProcessAlive } : {}),
      ...(input.log ? { log: input.log } : {}),
      ...(staleMs !== undefined ? { staleMs } : {}),
    }),
  };
}

/** Post-build reconciliation: every built leaf must carry the lease minted for it — a missing
 *  lease releases every acquired lease and fails the launch (no silent fallback to a convention
 *  path); leases for leaves the builder skipped are released back to the pool. Returns the map
 *  keyed by the built leaves. Exported for unit tests. */
export function reconcilePoolLeases(input: { root: string; leafWorktrees: Record<string, string>; builtLeafIds: string[] }): Record<string, string> {
  const missing = input.builtLeafIds.filter((id) => !(id in input.leafWorktrees));
  if (missing.length) {
    releaseAcquiredLeases(input.root, Object.keys(input.leafWorktrees));
    throw new Error(
      `pool lease reconciliation: leaf/leaves ${missing.join(', ')} have no pool lease; `
      + 'refusing to fall back to a non-pool worktree path',
    );
  }
  const extra = Object.keys(input.leafWorktrees).filter((id) => !input.builtLeafIds.includes(id));
  if (extra.length) releaseAcquiredLeases(input.root, extra);
  const kept: Record<string, string> = {};
  for (const id of input.builtLeafIds) kept[id] = input.leafWorktrees[id];
  return kept;
}

export async function runLaunch(
  input: LaunchInput,
  opts: LaunchOptions & { ui?: TaskflowUi; getHost: (cwd: string) => TaskflowHost | Promise<TaskflowHost> },
) {
  const action = input.action ?? "start";
  if (action === "plan") {
    const { call: _legacyCall, ...plan } = await planLaunch(input, opts);
    return { action: "plan" as const, ...plan };
  }
  if (action !== "start") throw new Error(`unsupported action: ${action}`);
  const wantsAttach = input.attachUi !== false;
  if (wantsAttach && !opts.ui) throw new Error("Cannot start campaign: no live UI is available to attach progress");
  if (input.mergeApproval !== undefined && input.mergeApproval !== "auto") {
    throw new Error("Taskflow campaign start requires mergeApproval=auto; confirmation is not supported");
  }

  const epic = input.epic?.trim();
  const tasks = selectTaskIds(input.tasks);
  // Same contract the campaign builder enforces, checked before any br read or host launch.
  if (Boolean(epic) === Boolean(tasks.length)) {
    throw new Error("provide exactly one of epic or tasks: epic fans out its leaves into a campaign, tasks runs each listed br task directly as a leaf");
  }
  const launchTimeoutEnv = process.env.PI_AGILE_LAUNCH_TIMEOUT_MS?.trim();
  const launchTimeoutMs = positiveInt(input.launchTimeoutMs ?? (launchTimeoutEnv || undefined), LAUNCH_TIMEOUT_MS, "launchTimeoutMs");
  const cwd = path.resolve(opts.cwd, input.cwd?.trim() || ".");
  const workModels = modelList(input.workModels, "workModels");
  const [reviewerModel] = modelList(input.reviewModels, "reviewModels");
  const mergeModel = input.mergeModel === undefined || input.mergeModel === null ? "" : String(input.mergeModel).trim();
  // Same-model overlap is allowed; see the plan-phase comment above (br pi-agile-y8f.1).
  // Gate BEFORE any launch work: a stale module graph must fail here, not after br reads and a
  // frozen def the host would run (pi-agile-1vm.1 acceptance 1).
  assertLaunchCodeFresh({ headOf: opts.headOf });
  // Resolved eagerly so a malformed target fails before br reads; launchTaskflow applies it as a
  // scoped override around host.launch (the runner snapshots process.env when it spawns).
  const orchestratorTarget = resolveOrchestratorTarget(input.orchestratorTarget ?? process.env[ORCHESTRATOR_TARGET_ENV]);
  // A model that no longer resolves must stop the launch, not every leaf's review phase hours later
  // (br pi-agile-djc). Fallback lists degrade in order; only a fully unusable list blocks.
  const probe = opts.modelProbe ?? cliModelProbe();
  if (workModels.length) {
    const check = checkModels(workModels, probe);
    const problem = describeModelProblem(check, "work");
    if (problem) throw new Error(problem);
  }
  if (reviewerModel) {
    const check = checkModels([reviewerModel], probe);
    const problem = describeModelProblem(check, "reviewer");
    if (problem) throw new Error(problem);
  }
  // The merge agent's model must resolve before any launch work (agile-focus-worktree 4.5):
  // checked beside the work/review models, before buildCampaignDef (no br reads) and before
  // getHost/launchTaskflow (no run, hence no worktree creation). Unknown registry behavior is
  // unchanged: checkModels treats an unreadable registry as unavailable, exactly like work/review.
  if (mergeModel) {
    const check = checkModels([mergeModel], probe);
    const problem = describeModelProblem(check, "merge");
    if (problem) throw new Error(`mergeModel: ${problem}`);
  }
  const debug = input.debug === true;
  const previousDebug = process.env.TASKFLOW_DEBUG;
  // Worktree prune before any worktree is created (owner decision 2026-12-18): detached
  // fire-and-forget with a scan budget — a slow scan never sits on the launch path.
  pruneStaleWorktrees({ scriptPath: opts.pruneScript });
  // Workspace pool (openspec shared-workspace-pool): epic-campaign leaves lease prepared slots
  // BEFORE the def is built — the slot path is baked into every leaf phase as worktreeCwd, and a
  // leaf is never given a non-pool path. tasks-mode and direct launches are untouched;
  // TF_MVP_WORKTREE_POOL=0 disables the pool (today's behavior).
  let poolLeases: { root: string; leafWorktrees: Record<string, string> } | undefined;
  if (epic && poolEnabled()) {
    // Pool GC the way the worktree prune runs: detached, best-effort, never blocking the launch,
    // and BEFORE the lease — aged idle slots die first, so acquisition grows fresh slots instead
    // of reusing aged ones (a deleted slot's path is unregistered: the next acquisition recreates).
    spawnPoolGc({ root: path.resolve(poolRoot(cwd)), repo: cwd });
    poolLeases = await prepareEpicPoolLeases({ repo: cwd, epic, run: opts.run ?? runBr, campaign: `agile-campaign-${epic}` });
  }
  // The detached host snapshots process.env when it spawns the runner. Setting the
  // flag only around launch keeps diagnostics scoped to this campaign; normal runs
  // still delete their sessions at terminal state.
  if (debug) process.env.TASKFLOW_DEBUG = "1";
  try {
    let built: Awaited<ReturnType<typeof buildCampaignDef>>;
    try {
      built = await buildCampaignDef({
        ...(epic ? { epic } : { tasks }),
        repo: cwd, testCommand: input.testCommand?.trim(), workModels, reviewerModel,
        // A tasks-mode launch is one leaf per id: a single leaf never claims parallelism, and the
        // builder only accepts a leaf without a Files: hint at concurrency 1.
        concurrency: input.maxParallel ?? (epic ? DEFAULT_MAX_PARALLEL : 1),
        ...(mergeModel ? { mergeModel } : {}),
        ...(input.endGate === true ? { endGate: true } : {}),
        ...(input.planSeed?.trim() ? { planSeed: input.planSeed } : {}),
        ...(poolLeases ? { leafWorktrees: poolLeases.leafWorktrees } : {}),
      }, { run: opts.run });
    } catch (error) {
      // A build failure must not strand the launch's leases: every slot goes back to the pool.
      if (poolLeases) releaseAcquiredLeases(poolLeases.root, Object.keys(poolLeases.leafWorktrees));
      throw error;
    }
    const { def, leafIds, notes } = built;
    // Reconcile after the build: a built leaf without a lease fails the launch (no fallback to a
    // convention path); leases for leaves the builder skipped go back to the pool.
    if (poolLeases) {
      reconcilePoolLeases({ root: poolLeases.root, leafWorktrees: poolLeases.leafWorktrees, builtLeafIds: leafIds });
    }
    const host = await opts.getHost(cwd);
    const listRuns = host.listRuns ?? host.list;
    if (typeof listRuns !== "function") throw new Error("Cannot start campaign: Taskflow host must provide listRuns() or list() for duplicate-run protection");
    // Duplicate guard is scoped to the campaign identity, not just the repo: a different epic/task
    // (different `agile-campaign-*` name) may run concurrently in the same repo — each has its own
    // leaves, epic branch and lock. Only a relaunch of the SAME target is refused.
    const live = listRuns.call(host).find((run) => isLiveCampaignRun(run) && path.resolve(run.cwd) === cwd && run.flowName === def.name);
    if (live) throw new Error(`Cannot start campaign: live run ${live.runId} for ${def.name} is already running in ${cwd}`);
    const { runId, state } = await launchTaskflow(host, {
      define: def, ownership: "detached", attachUi: undefined,
      timeoutMs: launchTimeoutMs,
    }, { orchestratorTarget });
    if (wantsAttach) {
      try {
        await attachLaunchedRun(host, runId, opts.ui);
      } catch (error) {
        let stopped = false;
        try { stopped = Boolean(host.stop?.(runId)); } catch { /* keep the original attach failure authoritative */ }
        const lifecycle = stopped
          ? `; launched run ${runId} was stopped`
          : `; launched run ${runId} remains detached, stop it before retrying`;
        throw new Error(`Cannot attach campaign ${runId} to the live UI${lifecycle}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }
    return { action: "start" as const, cwd, runId, ...launchProgress(state, leafIds), leafIds, notes, ...(wantsAttach ? { attached: true } : {}) };
  } finally {
    if (debug) {
      if (previousDebug === undefined) delete process.env.TASKFLOW_DEBUG;
      else process.env.TASKFLOW_DEBUG = previousDebug;
    }
  }
}
