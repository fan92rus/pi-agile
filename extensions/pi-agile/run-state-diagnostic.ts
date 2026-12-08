/**
 * Read-only diagnosis for a missing Taskflow run. `agile_status` used to collapse a corrupted
 * run-state file into the same `run <id> not found` message as an absent run (pi-agile-bzb.2).
 * This helper only reads candidates; it never writes, renames or deletes state.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type RunStateDiagnostic = {
  kind: "corrupt";
  path: string;
  reason: "nul-bytes" | "empty" | "invalid-json" | "unreadable";
  detail: string;
};

function readIndexCandidates(runsRoot: string, runId: string): string[] {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(runsRoot, "index.json"), "utf8"));
    if (!Array.isArray(index)) return [];
    return index
      .filter((entry) => entry && entry.runId === runId && typeof entry.relPath === "string")
      .map((entry) => path.resolve(runsRoot, ...String(entry.relPath).split("/")));
  } catch {
    return [];
  }
}

function stateCandidates(cwd: string, runId: string): string[] {
  const runsRoot = path.join(cwd, ".pi", "taskflows", "runs");
  const candidates = readIndexCandidates(runsRoot, runId);
  try {
    for (const entry of fs.readdirSync(runsRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(runsRoot, entry.name, `${runId}.json`));
    }
  } catch {
    // No runs root at all: the caller's "not found" is correct.
  }
  candidates.push(path.join(runsRoot, `${runId}.json`));
  return [...new Set(candidates)];
}

export function diagnoseRunState(cwd: string, runId: string): RunStateDiagnostic | null {
  for (const file of stateCandidates(cwd, runId)) {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (raw.includes("\0")) {
      return { kind: "corrupt", path: file, reason: "nul-bytes", detail: "run state contains NUL bytes" };
    }
    if (!raw.trim()) {
      return { kind: "corrupt", path: file, reason: "empty", detail: "run state is empty" };
    }
    try {
      const state = JSON.parse(raw);
      if (state && state.runId === runId) return null;
    } catch (error) {
      return { kind: "corrupt", path: file, reason: "invalid-json", detail: error instanceof Error ? error.message : String(error) };
    }
  }
  return null;
}

export function formatRunStateDiagnostic(cwd: string, runId: string): string | null {
  const found = diagnoseRunState(cwd, runId);
  if (!found) return null;
  return `Cannot read campaign state for run ${runId}: ${found.reason} at ${found.path} (${found.detail})`;
}
