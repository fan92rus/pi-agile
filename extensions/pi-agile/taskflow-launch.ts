import { createTaskflowHost } from "pi-taskflow/host";

export interface TaskflowLaunchInput {
  flow: string;
  args?: Record<string, unknown>;
  ownership?: "session" | "detached";
  action?: "start" | "attach" | "status" | "wait" | "stop";
  runId?: string;
  timeoutMs?: number;
}

export function taskflowLaunchTool(pi: unknown, ctx: { cwd: string; ui: unknown }, hostFactory = createTaskflowHost) {
  const host = hostFactory(pi as never, { cwd: ctx.cwd, ui: ctx.ui } as never);
  return async (input: TaskflowLaunchInput) => {
    try {
      const action = input.action ?? "start";
      if (!["start", "attach", "status", "wait", "stop"].includes(action)) throw new Error(`unsupported action: ${action}`);
      if (action === "start") return { ok: true, result: await host.start({ flow: input.flow, args: input.args, ownership: input.ownership }) };
      if (!input.runId) throw new Error(`${action} requires runId`);
      if (action === "attach") return { ok: true, result: await host.attach({ runId: input.runId }) };
      if (action === "status") return { ok: true, result: await host.status({ runId: input.runId }) };
      if (action === "wait") return { ok: true, result: await host.wait({ runId: input.runId, timeoutMs: input.timeoutMs }) };
      return { ok: true, result: await host.stop({ runId: input.runId }) };
    } catch (error) {
      return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  };
}
