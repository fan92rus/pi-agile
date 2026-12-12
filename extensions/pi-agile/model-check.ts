// Live registry check for campaign models.
//
// Why: a campaign used to accept "zcode/glm-5.3-flash" blindly and then lose every leaf at its review
// phase hours later, because that id stopped resolving inside spawned children while the operator's
// CLI still listed it minutes before (br pi-agile-djc, campaign mx4pa4vh). A model outage is a launch
// condition, not a leaf failure: check it once, before spending work.
//
// The source of truth is the CLI's own `--list-models`, not a cached models store — the cache was
// stale exactly when this mattered.

import { spawnSync } from "node:child_process";
import process from "node:process";
import { resolvePiEntry } from "./pi-entry.ts";

export interface ModelListProbe {
  /** Raw `--list-models` output; throwing is treated as "registry unavailable". */
  list: () => string;
}

export interface ModelCheckResult {
  ok: boolean;
  /** Requested ids that the registry does not know, in request order. */
  missing: string[];
  /** Ids the registry does know, for a helpful error message. */
  known: string[];
  /** True when the registry could not be read at all — the caller decides whether to block. */
  unavailable: boolean;
  reason?: string;
}

/** Model ids appear as `provider/model` tokens anywhere in the listing output. */
export function parseModelIds(output: string): string[] {
  const ids = new Set<string>();
  const HEADER = /^(provider|model|name|context|cost)$/i;
  // The CLI prints a table: `openai-codex  gpt-6-luna   272K   128K   yes`, and some listings print
  // `provider/model` inline. Both shapes must yield ids, otherwise the check lies about what exists.
  const providerCell = /^[a-z0-9][a-z0-9._-]*$/i;
  const modelCell = /^[a-z0-9][a-z0-9._:-]*$/i;
  for (const line of output.split(/\r?\n/)) {
    const cells = line.trim().split(/\s{2,}/).filter(Boolean);
    if (cells.length >= 2 && providerCell.test(cells[0]) && modelCell.test(cells[1])
      && !HEADER.test(cells[0]) && !HEADER.test(cells[1])) {
      ids.add(`${cells[0]}/${cells[1]}`);
    }
    for (const token of line.split(/[\s,;()[\]{}|<>"'`]+/)) {
      const id = token.trim();
      if (!id || id.startsWith("-")) continue;
      if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i.test(id)) continue;
      ids.add(id);
    }
  }
  return [...ids].sort();
}

/**
 * Keep the requested ids the registry knows, in request order, so a fallback list degrades instead of
 * failing the whole launch. Ids are compared by their full `provider/model` string first and by bare
 * model name second, because listings differ in how they print a single-provider install.
 */
export function selectAvailableModels(requested: string[], available: string[]): { usable: string[]; missing: string[] } {
  const exact = new Set(available);
  const bare = new Set(available.map((id) => id.split("/").pop() as string));
  const usable: string[] = [];
  const missing: string[] = [];
  for (const id of requested) {
    // A thinking suffix (`provider/model:thinking`) is a runtime option, not part of the registry id:
    // `pi --list-models` prints bare `provider/model`. Match on the base id, but keep the original
    // (with suffix) in `usable` so the launch still passes the reasoning level to `pi --model`.
    const base = id.includes(":") ? id.slice(0, id.indexOf(":")) : id;
    if (exact.has(base) || (!base.includes("/") && bare.has(base))) usable.push(id);
    else missing.push(id);
  }
  return { usable, missing };
}

export function checkModels(requested: string[], probe: ModelListProbe): ModelCheckResult {
  const wanted = requested.filter(Boolean);
  if (!wanted.length) return { ok: true, missing: [], known: [], unavailable: false };
  let output: string;
  try {
    output = probe.list();
  } catch (error) {
    return { ok: true, missing: [], known: [], unavailable: true, reason: error instanceof Error ? error.message : String(error) };
  }
  const available = parseModelIds(output);
  if (!available.length) {
    return { ok: true, missing: [], known: [], unavailable: true, reason: "the model registry returned no ids" };
  }
  const { usable, missing } = selectAvailableModels(wanted, available);
  // `known` is a sample of the registry, not the accepted ids: when everything requested is gone the
  // message still has to show what does resolve.
  return { ok: missing.length === 0, missing, known: available.slice(0, 8), unavailable: false };
}

/** Default probe: run the same CLI the operator would run, through the resolved entry. */
export function cliModelProbe(): ModelListProbe {
  return {
    list: () => {
      const entry = resolvePiEntry();
      if (!entry.entry && !process.env.PI_TASKFLOW_PI_ENTRY && !process.env.PI_TASKFLOW_PI_BIN) {
        throw new Error(entry.problem ?? "cannot resolve the Pi CLI entry to list models");
      }
      const args = entry.entry ? [entry.entry, "--list-models"] : ["--list-models"];
      const result = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000, windowsHide: true });
      if (result.error) throw result.error;
      const text = `${result.stdout || ""}${result.stderr || ""}`;
      if (result.status !== 0) throw new Error(`--list-models exited ${result.status}: ${text.slice(-300)}`);
      return text;
    },
  };
}

export function describeModelProblem(result: ModelCheckResult, role: string): string | undefined {
  if (result.ok) return undefined;
  const shown = result.known.slice(0, 8).join(", ");
  return `${role} model${result.missing.length > 1 ? "s" : ""} not in the live registry: ${result.missing.join(", ")}.`
    + (shown ? ` Known ids include: ${shown}.` : "")
    + " Pass a fallback list — the first id that resolves is used.";
}
