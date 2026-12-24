#!/usr/bin/env node
// session-gc.mjs — age-based GC for orphaned Taskflow child session transcripts (openspec change
// session-gc-by-age-accurate-agile-run-debug-description). Pi session transcripts live under
// <agentDir>/sessions/--<encoded-cwd>--/<ISO-timestamp with :/. replaced by ->_<sessionId>.jsonl
// (pi-coding-agent session-manager.js). Taskflow children carry synthesized 'tf-' ids; interactive
// sessions carry uuid ids and are NEVER touched. The fork deletes child transcripts only in its
// in-process run-lifecycle cleanup (cleanupRunSessions in the runFlow terminal path), so a detached
// runner that dies early orphans its transcripts — this script is the operator-run backstop.
//
// Dry-run by default; deletion happens only under --apply. Per-file safety re-check before any
// deletion: the filename must match the transcript pattern AND the first JSONL line must be a
// session header whose id equals the filename id (mirrors the fork's session-cleanup headerId).
// Symlinks are skipped, never followed. Age source: the filename timestamp (not mtime).
//
// Usage: node scripts/session-gc.mjs [--apply] [--days N] [--dir PATH]
//   --days N   age threshold in days (default 7)
//   --dir PATH scan root (default <agentDir>/sessions; PI_CODING_AGENT_DIR overrides agentDir)
// Exit 0 on success (including "nothing to do"); 1 on a real error; 2 on bad arguments.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SESSION_GC_DAYS_DEFAULT = 7;
const DAY_MS = 86_400_000;
const JSONL_SUFFIX = ".jsonl";
// Contract: ISO timestamp with ':' and '.' replaced by '-' (session-manager.js writer), e.g.
// 2026-12-24T15-12-34-567Z. Date.parse cannot read the converted form, so parse it structurally.
const CONVERTED_TS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;

/** Default scan root: <agentDir>/sessions with agentDir = PI_CODING_AGENT_DIR ?? ~/.pi/agent. */
export function defaultSessionRoot() {
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
  return path.join(agentDir, "sessions");
}

/** True only for Taskflow child session ids (synthesizeChildSessionId 'tf-' prefix). */
export function isTaskflowChild(sessionId) {
  return typeof sessionId === "string" && sessionId.startsWith("tf-");
}

function parseTimestamp(part) {
  const m = CONVERTED_TS.exec(part);
  if (m) {
    const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
    return Number.isFinite(utc) ? utc : NaN;
  }
  return Date.parse(part); // tolerate an unconverted ISO form if the writer ever drifts
}

/**
 * Parse `<ISO-timestamp>_<sessionId>.jsonl`. The split is at the FIRST underscore: session ids
 * may contain '_' (SAFE_ID), the timestamp never does. Returns null when the name is not a
 * transcript filename or the timestamp does not parse — callers must skip, never delete.
 */
export function parseTranscriptFilename(name) {
  if (typeof name !== "string" || !name.endsWith(JSONL_SUFFIX)) return null;
  const stem = name.slice(0, -JSONL_SUFFIX.length);
  const sep = stem.indexOf("_");
  if (sep <= 0 || sep === stem.length - 1) return null;
  const timestamp = parseTimestamp(stem.slice(0, sep));
  if (!Number.isFinite(timestamp)) return null;
  return { timestamp, sessionId: stem.slice(sep + 1) };
}

/** First JSONL line must be a session header whose id equals the filename id (fail-safe: any doubt skips). */
function headerMatches(filePath, sessionId) {
  let handle;
  try {
    handle = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(1024 * 1024);
    const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, read).toString("utf8").split("\n", 1)[0]?.trim();
    if (!line) return false;
    const header = JSON.parse(line);
    return !!header && typeof header === "object" && header.type === "session" && header.id === sessionId;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

/**
 * Walk root, deleting aged tf- child transcripts. Returns { scanned, deleted, kept, skipped }.
 * `deleted` counts applied deletions or — in dry-run — the would-be deletions the run reports.
 */
export function gcSessions({ root, days = SESSION_GC_DAYS_DEFAULT, apply = false, now = Date.now(), log = () => {} } = {}) {
  if (!root) throw new Error("gcSessions: root is required");
  if (!Number.isFinite(days) || days < 0) throw new Error("gcSessions: days must be a non-negative number");
  const counts = { scanned: 0, deleted: 0, kept: 0, skipped: 0 };
  if (!fs.existsSync(root)) return counts;
  const cutoff = now - days * DAY_MS;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      counts.skipped += 1; // unreadable directory: skip, never fail the whole run
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        counts.skipped += 1; // never delete through, never descend into a symlink
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(JSONL_SUFFIX)) continue; // non-transcript files untouched
      counts.scanned += 1;
      const parsed = parseTranscriptFilename(entry.name);
      if (!parsed) {
        counts.skipped += 1; // cannot attribute the file: skip, never delete
        continue;
      }
      if (!isTaskflowChild(parsed.sessionId)) {
        counts.kept += 1; // interactive uuid (or any non-tf-) session: untouched regardless of age
        continue;
      }
      if (parsed.timestamp > cutoff) {
        counts.kept += 1; // younger than the threshold
        continue;
      }
      if (!headerMatches(full, parsed.sessionId)) {
        counts.skipped += 1; // content re-check failed: skip, never delete
        continue;
      }
      if (apply) {
        fs.unlinkSync(full); // unlink never follows a symlink; a link's target is not touched
        counts.deleted += 1;
        log(`session-gc: deleted ${entry.name}`);
      } else {
        counts.deleted += 1; // dry-run: report the would-be deletion
        log(`session-gc: would delete ${entry.name}`);
      }
    }
  }
  return counts;
}

function parseArgs(argv) {
  const opts = { apply: false, days: SESSION_GC_DAYS_DEFAULT, dir: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--apply") opts.apply = true;
    else if (argv[i] === "--days") { opts.days = Number(argv[i + 1]); i += 1; }
    else if (argv[i] === "--dir") { opts.dir = String(argv[i + 1] ?? ""); i += 1; }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(opts.days) || opts.days < 0) {
    console.error("session-gc: --days requires a non-negative number");
    process.exit(2);
  }
  if (opts.dir !== undefined && !opts.dir) {
    console.error("session-gc: --dir requires a path");
    process.exit(2);
  }
  try {
    const root = opts.dir ?? defaultSessionRoot();
    const counts = gcSessions({ root, days: opts.days, apply: opts.apply });
    const mode = opts.apply ? "apply" : "dry-run";
    const verb = opts.apply ? "" : " (would-be)";
    console.log(`session-gc ${mode}: root ${root}, scanned ${counts.scanned}, deleted ${counts.deleted}${verb}, kept ${counts.kept}, skipped ${counts.skipped}`);
  } catch (error) {
    console.error(`session-gc: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}