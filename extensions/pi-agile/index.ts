/** pi-agile — plan, launch and manage campaigns through Pi tools. */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type } from "typebox";

import { runLaunch } from "./launch.ts";
import { deliverLeafFailure, type WakeContext, type WakePi } from "./leaf-wake.ts";
import { statusReport } from "./status.ts";
import { installTaskflowAssets, packageRoot, readVersion } from "./taskflow-install.ts";
import { formatRunStateDiagnostic } from "./run-state-diagnostic.ts";
import { campaignsTool, detachedViewKey, formatTerminalFailureNotice, getTaskflowHost, isFocusWorktreeFlow, restoreDetachedRuns, taskflowLaunchTool } from "./taskflow-launch.ts";
import { focusLaunch, FAST_FLOW_NAME } from "./focus-launch.ts";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

export default function piAgileExtension(pi: ExtensionAPI): void {
  const root = packageRoot();
  const version = readVersion(root);
  const campaignCwds = new Map<string, string>();
  // One detached view per (session, run): runs this session already attached (launch or restore)
  // are skipped on session_start restore, so a Pi restart never stacks a second view on a run.
  const attachedViews = new Set<string>();
  const runCwd = (cwd: string | undefined, runId: string | undefined, fallback: string) =>
    resolve(fallback, cwd?.trim() || (runId && campaignCwds.get(runId.trim())) || ".");

  // Immediate leaf-failure wakeups for detached campaigns (owner request): a leaf failing mid-campaign
  // used to stay invisible until the whole run reached its terminal state. The host emits a
  // run_terminal wait event when a leaf sub-flow ends non-completed; each notice is delivered through
  // the shared one-wake-per-idle-session guard (Symbol pi.idle-wake.v1, see leaf-wake.ts), so a
  // notice racing pi-intercom/pi-subagents joins the turn they already started instead of throwing
  // "Agent is already processing a prompt".
  let unsubscribeFailureWatcher: (() => boolean) | undefined;
  let boundHostCwd: string | undefined;
  let boundHost: Awaited<ReturnType<typeof getTaskflowHost>> | undefined;
  async function bindFailureWatcher(cwd: string): Promise<void> {
    const host = await getTaskflowHost(pi, cwd, wakeSurfaces());
    if (boundHostCwd === cwd && boundHost === host) return;
    // Only one bound cwd at a time: rebinding to another repo unsubscribes the previous
    // listener (registerWaitListener returns an unsubscribe), so campaigns run in cwd A,
    // then B, then A again never register the A listener twice.
    unsubscribeFailureWatcher?.();
    unsubscribeFailureWatcher = host.registerWaitListener((event) => {
      try {
      if (event.type !== "run_terminal" || event.status === "completed") return;
      const state = host.status(event.runId);
      // Campaign runs keep the legacy leaf-failure notice byte-for-byte; direct runs (the
      // worktree flows) name their own failed phase instead of an unknown leaf phase.
      const notice = formatTerminalFailureNotice({
        runId: event.runId, error: event.error, diagnostics: event.diagnostics, state,
      });
      // Also publish through the host process log: unlike Pi session messages, this is visible
      // to the operator supervising a detached campaign without the launching session attached.
      console.error(`[pi-agile] ${notice}`);
      if (!liveCtx) return; // the report remains lease-latched on disk
      deliverLeafFailure(pi as unknown as WakePi, liveCtx as unknown as WakeContext, notice);
      } catch (e) {
        console.warn(`[pi-agile] leaf-failure listener degraded: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    boundHostCwd = cwd;
    boundHost = host;
  }

  /** Post-launch bookkeeping shared by agile_run start and campaign resume: the cwd map feeds
   *  runCwd, the attached-view record stops session_start restore from stacking a second view,
   *  and the leaf-failure watcher binds the launch repo. */
  async function trackLaunchedCampaign(result: { runId: string; cwd: string; attached?: boolean }, ctx: ExtensionContext): Promise<void> {
    campaignCwds.set(result.runId, result.cwd);
    // attachLaunchedRun succeeded: the view exists, so restore must not stack a second one.
    if (result.attached === true) attachedViews.add(detachedViewKey(ctx.sessionManager.getSessionId(), result.runId));
    await bindFailureWatcher(result.cwd);
  }

  // Live extension context: wait events fire outside any turn, and the wake guard needs
  // ctx.isIdle()/ctx.sessionManager. Pi's ctx throws once stale (session replaced), so the
  // freshest session_start wins.
  let liveCtx: ExtensionContext | undefined;
  /**
   * Idle/wake surfaces handed to the fork host so its detached-view joins the SAME
   * pi.idle-wake.v1 reservation namespace as the leaf-failure watcher (key drift fix,
   * contract-consistency review 2026-12-03). Undefined while no session is live: the
   * fork host then has no coordination surfaces and its detached view falls back to
   * the fork's unconditional-wake path — this path is only reachable before the first
   * session_start (no live session to wake), so it is not a double-wake risk.
   */
  function wakeSurfaces(): { isIdle: () => boolean; sessionManager: { getSessionId(): string } } | undefined {
    if (!liveCtx) return undefined;
    const ctx = liveCtx;
    return { isIdle: () => ctx.isIdle(), sessionManager: ctx.sessionManager };
  }
  pi.on("session_start", (_event, ctx) => {
    liveCtx = ctx;
    const diagnose = (message: string) => {
      console.error(message);
      ctx.ui.notify(message, "error");
    };
    const restoreAssets = () => {
      const result = installTaskflowAssets({ sourceRoot: root, projectRoot: ctx.cwd, version });
      if (result.reason === "source-missing") throw new Error(`taskflow asset source missing: ${(result.missing ?? []).join(", ")}`);
    };
    try {
      try { restoreAssets(); }
      catch { restoreAssets(); }
    } catch (e) {
      diagnose(`pi-agile: session_start asset restore failed after retry: ${e instanceof Error ? e.message : String(e)}`);
    }
    void (async () => {
      try {
        const cwd = resolve(ctx.cwd);
        const host = await getTaskflowHost(pi, cwd, wakeSurfaces());
        const runs = host.listRuns?.() ?? host.list?.() ?? [];
        // Restore detached runs BEFORE the watcher block: a watcher-bind failure must not skip
        // restore, and each run degrades independently inside restoreDetachedRuns (failed list).
        const restored = await restoreDetachedRuns(host, runs, {
          cwd, sessionId: ctx.sessionManager.getSessionId(), ui: ctx.ui, seen: attachedViews, options: { emitResult: false },
        });
        for (const failure of restored.failed) {
          diagnose(`pi-agile: detached run ${failure.runId} was not restored to the UI after restart: ${failure.message}`);
        }
        const active = runs.filter((run) => run.status === "running"
          && run.flowName.startsWith("agile-campaign-")
          && resolve(run.cwd) === cwd);
        for (const run of active) campaignCwds.set(run.runId, cwd);
        if (active.length > 0) await bindFailureWatcher(cwd);
      } catch (firstError) {
        try {
          const cwd = resolve(ctx.cwd);
          const host = await getTaskflowHost(pi, cwd, wakeSurfaces());
          const runs = host.listRuns?.() ?? host.list?.() ?? [];
          if (runs.some((run) => run.status === "running" && run.flowName.startsWith("agile-campaign-") && resolve(run.cwd) === cwd)) {
            await bindFailureWatcher(cwd);
          }
        } catch (e) {
          diagnose(`pi-agile: session_start watcher restore failed after retry (initial: ${firstError instanceof Error ? firstError.message : String(firstError)}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    })();
  });

  pi.registerTool({
    name: "agile_run",
    label: "agile_run",
    description: "Start a br epic campaign, or run br tasks directly as leaves, as a detached Taskflow run and return its runId and state. Pass action:\"plan\" for a read-only epic dry-run snapshot.",
    parameters: Type.Object({
      action: Type.Optional(Type.Union([Type.Literal("start"), Type.Literal("plan")], { description: "start (default) launches the campaign; plan is a read-only dry-run snapshot" })),
      attachUi: Type.Optional(Type.Boolean({ description: "Attach progress to the current UI on start (default true)" })),
      epic: Type.Optional(Type.String({ description: "br epic id whose open leaves form the campaign (exactly one of epic or tasks)" })),
      // pi-agile-c3dj: one br task id runs straight through the leaf flow with no epic branch,
      // no sprints and no epic close; the leaf's own merge and br close is the completion criterion.
      tasks: Type.Optional(Type.Array(Type.String(), { description: "br task ids to run directly as leaves, without epic orchestration (exactly one of epic or tasks)" })),
      testCommand: Type.String({ description: "Host gate command (the full suite) the campaign must keep green" }),
      cwd: Type.Optional(Type.String({ description: "Repository root (defaults to session cwd)" })),
      sprintTasks: Type.Optional(Type.Integer({ description: "Dry-run snapshot only: tasks per sprint (default 3)" })),
      maxSprints: Type.Optional(Type.Integer({ description: "Dry-run snapshot only: sprint budget (default 3)" })),
      maxParallel: Type.Optional(Type.Integer({ description: "Max concurrently running tasks (default 3 for an epic campaign, 1 for tasks mode; start supports 1–4)" })),
      mergeApproval: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("confirm")], { description: "Dry-run snapshot only: who authorizes merges (default auto)" })),
      workModels: Type.Optional(Type.Array(Type.String(), { description: "Work models; must match the flow-source pins or the build refuses them (F1 guard)" })), 
      reviewModels: Type.Optional(Type.Array(Type.String(), { description: "Review models; must match the flow-source pins (F1 guard)" })), 
      mergeModel: Type.Optional(Type.String({ description: "Model id for the merge-agent phase of the worktree path; validated against the live registry before launch" })),
      bundleScript: Type.Optional(Type.String({ description: "Dry-run snapshot only: STEP 0 context bundle script" })),
      debug: Type.Optional(Type.Boolean({ description: "Diagnostic run: keep Pi session transcripts for analysis (default false; the Taskflow fork's run-lifecycle cleanup reaps child transcripts on every terminal run state — in-process, and in the detached runner since fork 652af44 — so a finished run deletes its children while a runner that dies before reaching a terminal state orphans them; scripts/session-gc.mjs (npm run session:gc) is the age-based backstop for those orphans)" })),
      launchTimeoutMs: Type.Optional(Type.Integer({ description: "Maximum campaign runtime in milliseconds (default 4 hours; PI_AGILE_LAUNCH_TIMEOUT_MS may override)" })),
      endGate: Type.Optional(Type.Boolean({ description: "Run the blocking campaign-end full gate once on the merged tree (default false; enable when the leaf gate is change-based or leaves are not sequentially full-gated — docs/CAMPAIGN.md)" })),
      orchestratorTarget: Type.Optional(Type.String({ description: "Session id campaign children should bridge to" })),
      planSeed: Type.Optional(Type.String({ description: "Authoritative owner/prior-review corrections fed to plan-author for every leaf (default: empty)" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await runLaunch(params, { cwd: ctx.cwd, ui: ctx.ui, getHost: (cwd) => getTaskflowHost(pi, cwd, wakeSurfaces()) });
      if (result.action === "start") await trackLaunchedCampaign(result, ctx);
      return textResult(JSON.stringify(result, null, 2));
    },
  });

  pi.registerTool({
    name: "agile_focus",
    label: "agile_focus",
    description: "Launch the saved agile-focus flow for ONE task (no campaign, no worktree): hosts the run in the target repository so phases resolve to its checkout, assembles the flow args, returns the runId. Single-writer per repo: refuses while a live focus/campaign run exists for the same repo.",
    parameters: Type.Object({
      taskText: Type.String({ description: "The single task: what to build or fix, with acceptance criteria" }),
      cwd: Type.Optional(Type.String({ description: "Target repository root (defaults to session cwd)" })),
      gateCommand: Type.Optional(Type.String({ description: "In-round gate command (default npm run test:unit)" })),
      planSeed: Type.Optional(Type.String({ description: "Authoritative owner/prior-review corrections fed to plan-author" })),
      openspecSlug: Type.Optional(Type.String({ description: "OpenSpec change slug the plan should extend or create" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await focusLaunch(pi, { cwd: ctx.cwd, ui: ctx.ui, installRoot: root, getHost: (cwd) => getTaskflowHost(pi, cwd, wakeSurfaces()) }, params);
      if (!result.ok) throw new Error(result.error.message);
      return textResult(JSON.stringify(result.result, null, 2));
    },
  });

  pi.registerTool({
    name: "agile_fast",
    label: "agile_fast",
    description: "Launch the saved agile-fast flow for ONE task with the plan stage SKIPPED (no plan-author/plan-review phases): the work proceeds straight from taskText. For tasks whose acceptance criteria are already written into taskText (mechanical fixes, renames, doc edits); use agile_focus when the design still needs a plan. Single-writer per repo: refuses while a live focus/campaign run exists for the same repo.",
    parameters: Type.Object({
      taskText: Type.String({ description: "The single task: what to build or fix, with the acceptance criteria already written into the text" }),
      cwd: Type.Optional(Type.String({ description: "Target repository root (defaults to session cwd)" })),
      gateCommand: Type.Optional(Type.String({ description: "In-round gate command (default npm run test:unit)" })),
      openspecSlug: Type.Optional(Type.String({ description: "OpenSpec change slug the work should extend or create" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await focusLaunch(pi, { cwd: ctx.cwd, ui: ctx.ui, installRoot: root, getHost: (cwd) => getTaskflowHost(pi, cwd, wakeSurfaces()) }, params, FAST_FLOW_NAME);
      if (!result.ok) throw new Error(result.error.message);
      return textResult(JSON.stringify(result.result, null, 2));
    },
  });

  pi.registerTool({
    name: "agile_taskflow",
    label: "agile_taskflow",
    description: "Launch a saved Taskflow flow or attach, check status, wait or stop a Taskflow run by runId. wait works for session-owned runs; detached runs return a warning instead of blocking because this starves contact_supervisor asks.",
    parameters: Type.Object({
      flow: Type.Optional(Type.String({ description: "Saved flow name (required for start)" })),
      cwd: Type.Optional(Type.String({ description: "Run repository root (defaults to campaign launch cwd or session cwd)" })),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      ownership: Type.Optional(Type.Union([Type.Literal("session"), Type.Literal("detached")])),
      action: Type.Optional(Type.Union([Type.Literal("start"), Type.Literal("attach"), Type.Literal("status"), Type.Literal("wait"), Type.Literal("stop")])),
      runId: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Integer({ description: "Maximum time to wait for the run; does not stop it" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const run = taskflowLaunchTool(pi, { cwd: runCwd(params.cwd, params.runId, ctx.cwd), ui: ctx.ui }, undefined, wakeSurfaces());
      const result = await run(params);
      if (!result.ok) throw new Error(result.error.message);
      if ((params.action ?? "start") === "start" && params.ownership === "detached") {
        // A direct worktree start gets the same terminal failure notice a campaign leaf gets:
        // bind the watcher for the launch cwd before the dedupe record below (which stays
        // byte-identical), so a failed phase of a direct run is noticed while restart restore
        // still never stacks a second view.
        if (isFocusWorktreeFlow(params.flow?.trim())) await bindFailureWatcher(runCwd(params.cwd, params.runId, ctx.cwd));
        // host.launch attaches the view itself when attachUi is set, so a detached start is
        // already attached: record it so session_start restore does not stack a second view.
        attachedViews.add(detachedViewKey(ctx.sessionManager.getSessionId(), result.result.runId));
      }
      return textResult(JSON.stringify(result, null, 2));
    },
  });

  pi.registerTool({
    name: "agile_campaigns",
    label: "agile_campaigns",
    description: "List Taskflow/campaign runs newest-first from .pi/taskflows/runs (dead-host runs reported failed-stale), stop one by runId, resume a stale or failed campaign through the agile_run launch entry, or tail the run's merge-gate/result evidence.",
    parameters: Type.Object({
      action: Type.Optional(Type.Union([Type.Literal("list"), Type.Literal("stop"), Type.Literal("resume"), Type.Literal("logs")], { description: "list (default) scans run-state files; stop halts a run; resume relaunches a dead-host or failed campaign; logs tails the run's evidence" })),
      cwd: Type.Optional(Type.String({ description: "Repository root to scan or stop in (defaults to session cwd)" })),
      status: Type.Optional(Type.Union([Type.Literal("running"), Type.Literal("failed"), Type.Literal("completed"), Type.Literal("paused")], { description: "list only: keep only runs with this status" })),
      limit: Type.Optional(Type.Integer({ description: "list only: maximum rows (default 20)" })),
      taskId: Type.Optional(Type.String({ description: "logs only: scope to one leaf task id (omit for campaign-level evidence)" })),
      lines: Type.Optional(Type.Integer({ description: "logs only: number of tail lines to return (default 200)" })),
      runId: Type.Optional(Type.String({ description: "Run to stop, resume or read (required for action=stop/resume/logs)" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await campaignsTool(pi, {
        cwd: runCwd(params.cwd, undefined, ctx.cwd),
        ui: ctx.ui,
        // resume rides the exact launch entry agile_run uses (single launch path); injected here
        // because launch.ts imports taskflow-launch.ts and a direct import would close a cycle.
        resumeLaunch: async (resumeInput, resumeOpts) => {
          const launched = await runLaunch(resumeInput, { cwd: resumeOpts.cwd, ui: resumeOpts.ui, getHost: resumeOpts.getHost });
          if (launched.action === "start") await trackLaunchedCampaign(launched, ctx);
          return launched;
        },
      }, undefined, wakeSurfaces())(params);
      if (!result.ok) throw new Error(result.error.message);
      return textResult(JSON.stringify(result.result, null, 2));
    },
  });

  pi.registerTool({
    name: "agile_status",
    label: "agile_status",
    description: "Read-only Taskflow campaign progress by runId. Without runId, report the freshest legacy subagent campaign.",
    parameters: Type.Object({
      runId: Type.Optional(Type.String({ description: "Taskflow run id returned by agile_run" })),
      cwd: Type.Optional(Type.String({ description: "Run repository root (defaults to campaign launch cwd or session cwd)" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const runId = params.runId?.trim();
      if (!runId) return textResult(statusReport({ cwd: params.cwd }));
      const cwd = runCwd(params.cwd, runId, ctx.cwd);
      const host = await getTaskflowHost(pi, cwd, wakeSurfaces());
      const state = host.status(runId);
      if (!state) throw new Error(formatRunStateDiagnostic(cwd, runId) ?? `run ${runId} not found`);
      return textResult(JSON.stringify({ runId, state }, null, 2));
    },
  });
}
