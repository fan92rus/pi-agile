/** pi-agile — plan, launch and manage campaigns through Pi tools. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type } from "@sinclair/typebox";

import { runLaunch } from "./launch.ts";
import { statusReport } from "./status.ts";
import { installTaskflowAssets, packageRoot, readVersion } from "./taskflow-install.ts";
import { getTaskflowHost, taskflowLaunchTool } from "./taskflow-launch.ts";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

export default function piAgileExtension(pi: ExtensionAPI): void {
  const root = packageRoot();
  const version = readVersion(root);
  const campaignCwds = new Map<string, string>();
  const runCwd = (cwd: string | undefined, runId: string | undefined, fallback: string) =>
    resolve(fallback, cwd?.trim() || (runId && campaignCwds.get(runId.trim())) || ".");
  pi.on("session_start", (_event, ctx) => {
    try {
      installTaskflowAssets({ sourceRoot: root, projectRoot: ctx.cwd, version });
    } catch (e) {
      console.warn(`pi-agile: taskflow asset install skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  pi.registerTool({
    name: "agile_run",
    label: "agile_run",
    description: "Start a bd epic campaign as a detached Taskflow run and return its runId and state. Pass action:\"plan\" for a read-only dry-run snapshot.",
    parameters: Type.Object({
      action: Type.Optional(Type.Union([Type.Literal("start"), Type.Literal("plan")], { description: "start (default) launches the campaign; plan is a read-only dry-run snapshot" })),
      attachUi: Type.Optional(Type.Boolean({ description: "Attach progress to the current UI on start (default true)" })),
      epic: Type.String({ description: "bd epic id whose open leaves form the campaign" }),
      testCommand: Type.String({ description: "Host gate command (the full suite) the campaign must keep green" }),
      cwd: Type.Optional(Type.String({ description: "Repository root (defaults to session cwd)" })),
      sprintTasks: Type.Optional(Type.Integer({ description: "Dry-run snapshot only: tasks per sprint (default 3)" })),
      maxSprints: Type.Optional(Type.Integer({ description: "Dry-run snapshot only: sprint budget (default 3)" })),
      maxParallel: Type.Optional(Type.Integer({ description: "Max concurrently running tasks (default 3, start supports 1–4)" })),
      mergeApproval: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("confirm")], { description: "Dry-run snapshot only: who authorizes merges (default auto)" })),
      workModels: Type.Optional(Type.Array(Type.String(), { description: "Rotation of work models" })),
      reviewModels: Type.Optional(Type.Array(Type.String(), { description: "Review models; start uses only the first" })),
      bdBin: Type.Optional(Type.String({ description: "bd command line for leaf phases (e.g. 'bd --db <path>' when the campaign repo has no .beads database)" })),
      bundleScript: Type.Optional(Type.String({ description: "Dry-run snapshot only: STEP 0 context bundle script" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const result = await runLaunch(params, { cwd: ctx.cwd, ui: ctx.ui, getHost: (cwd) => getTaskflowHost(pi, cwd) });
      if (result.action === "start") campaignCwds.set(result.runId, result.cwd);
      return textResult(JSON.stringify(result, null, 2));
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
      const run = taskflowLaunchTool(pi, { cwd: runCwd(params.cwd, params.runId, ctx.cwd), ui: ctx.ui });
      const result = await run(params);
      if (!result.ok) throw new Error(result.error.message);
      return textResult(JSON.stringify(result, null, 2));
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
      const host = await getTaskflowHost(pi, runCwd(params.cwd, runId, ctx.cwd));
      const state = host.status(runId);
      if (!state) throw new Error(`run ${runId} not found`);
      return textResult(JSON.stringify({ runId, state }, null, 2));
    },
  });
}
