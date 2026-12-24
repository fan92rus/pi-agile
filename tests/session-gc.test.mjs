// Tests for scripts/session-gc.mjs — age-based GC for orphaned Taskflow child session transcripts
// (openspec change session-gc-by-age-accurate-agile-run-debug-description).
//
// Age source is the FILENAME timestamp (INV-1): <ISO ts with :/. replaced by ->_<sessionId>.jsonl,
// split at the FIRST underscore (ids may contain '_'). Only 'tf-' ids are deletable; uuid ids are
// never touched. Every deletion is re-verified against the file's first JSONL line.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  gcSessions, parseTranscriptFilename, isTaskflowChild, SESSION_GC_DAYS_DEFAULT,
} from "../scripts/session-gc.mjs";

// ---- fixture helpers ------------------------------------------------------
const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-24T12:00:00.000Z"); // fixed reference clock for the tests
const AGED = 10 * DAY_MS; // older than the 7-day default
const FRESH = 12 * 3_600_000; // 12 hours

function transcriptName(msAgo, sessionId) {
  const ts = new Date(NOW - msAgo).toISOString().replaceAll(":", "-").replaceAll(".", "-");
  return `${ts}_${sessionId}.jsonl`;
}

function writeTranscript(dir, name, sessionId) {
  const header = { type: "session", version: 3, id: sessionId, timestamp: new Date(NOW).toISOString(), cwd: "fixture" };
  const file = path.join(dir, name);
  fs.writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify({ type: "message", role: "user" })}\n`);
  return file;
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-gc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- defaults -------------------------------------------------------------
test("the age threshold defaults to 7 days", () => {
  assert.equal(SESSION_GC_DAYS_DEFAULT, 7);
});

// ---- filename contract (INV-1) --------------------------------------------
test("parseTranscriptFilename splits at the first underscore and parses the converted ISO timestamp", () => {
  const parsed = parseTranscriptFilename(transcriptName(AGED, "tf-run1-phase-a-lz4-9f3a2c"));
  assert.ok(parsed, "a well-formed transcript name must parse");
  assert.equal(parsed.sessionId, "tf-run1-phase-a-lz4-9f3a2c");
  assert.equal(parsed.timestamp, NOW - AGED);
});

test("parseTranscriptFilename keeps underscores inside the session id (split at the FIRST underscore)", () => {
  const parsed = parseTranscriptFilename(transcriptName(AGED, "tf-run_1_phase_a"));
  assert.ok(parsed);
  assert.equal(parsed.sessionId, "tf-run_1_phase_a");
});

test("parseTranscriptFilename rejects names that are not transcript filenames", () => {
  assert.equal(parseTranscriptFilename("notes.txt"), null, "non-jsonl");
  assert.equal(parseTranscriptFilename("no-separator.jsonl"), null, "no underscore at all");
  assert.equal(parseTranscriptFilename("_tf-x.jsonl"), null, "empty timestamp");
  assert.equal(parseTranscriptFilename("2026-12-14T12-00-00-000Z_.jsonl"), null, "empty id");
  assert.equal(parseTranscriptFilename("not-a-timestamp_tf-x.jsonl"), null, "unparseable timestamp");
});

// ---- discriminator (INV-2) --------------------------------------------------
test("isTaskflowChild accepts only the tf- prefix", () => {
  assert.equal(isTaskflowChild("tf-run1-phase-a-lz4-9f3a2c"), true);
  assert.equal(isTaskflowChild("019c3a2c-7b4d-7f2a-9c1e-001122334455"), false, "uuid interactive id");
  assert.equal(isTaskflowChild("TF-uppercase"), false, "prefix match is case-sensitive");
  assert.equal(isTaskflowChild(""), false);
});

// ---- dry-run default + apply (INV-4, requirement 1) -------------------------
test("dry-run is the default: an aged tf- candidate is reported but the file survives", (t) => {
  const dir = fixture(t);
  const id = "tf-run1-phase-a-lz4-9f3a2c";
  const file = writeTranscript(dir, transcriptName(AGED, id), id);
  const counts = gcSessions({ root: dir, now: NOW }); // no apply -> dry-run
  assert.deepEqual(counts, { scanned: 1, deleted: 1, kept: 0, skipped: 0 });
  assert.ok(fs.existsSync(file), "dry-run must not delete");
});

test("apply removes an aged tf- child whose header matches", (t) => {
  const dir = fixture(t);
  const id = "tf-run1-phase-a-lz4-9f3a2c";
  const file = writeTranscript(dir, transcriptName(AGED, id), id);
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 1, kept: 0, skipped: 0 });
  assert.ok(!fs.existsSync(file), "aged tf- child must be deleted under apply");
});

// ---- uuid and fresh files are untouched (INV-2) -----------------------------
test("an aged uuid session is untouched regardless of age", (t) => {
  const dir = fixture(t);
  const id = "019c3a2c-7b4d-7f2a-9c1e-001122334455";
  const file = writeTranscript(dir, transcriptName(AGED, id), id);
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 1, skipped: 0 });
  assert.ok(fs.existsSync(file), "uuid sessions must never be deleted");
});

test("a fresh tf- child is untouched", (t) => {
  const dir = fixture(t);
  const id = "tf-run2-phase-b-mno-1a2b3c";
  const file = writeTranscript(dir, transcriptName(FRESH, id), id);
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 1, skipped: 0 });
  assert.ok(fs.existsSync(file), "a transcript newer than the threshold must survive");
});

test("the days threshold moves the cutoff", (t) => {
  const dir = fixture(t);
  const old = writeTranscript(dir, transcriptName(3 * DAY_MS, "tf-run3-old"), "tf-run3-old");
  const young = writeTranscript(dir, transcriptName(FRESH, "tf-run3-young"), "tf-run3-young");
  const counts = gcSessions({ root: dir, apply: true, days: 1, now: NOW });
  assert.deepEqual(counts, { scanned: 2, deleted: 1, kept: 1, skipped: 0 });
  assert.ok(!fs.existsSync(old), "the 3-day transcript is a candidate with --days 1");
  assert.ok(fs.existsSync(young), "the 12-hour transcript is not");
});

// ---- per-file re-check (INV-3, requirement 3) -------------------------------
test("a malformed first line is skipped, never deleted", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, transcriptName(AGED, "tf-run4-bad"));
  fs.writeFileSync(file, "this is not json\n");
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 0, skipped: 1 });
  assert.ok(fs.existsSync(file), "a file that fails the content re-check must survive");
});

test("a first line that is valid JSON but not a session header is skipped", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, transcriptName(AGED, "tf-run5-wrongtype"));
  fs.writeFileSync(file, `${JSON.stringify({ type: "message", role: "user" })}\n`);
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 0, skipped: 1 });
  assert.ok(fs.existsSync(file));
});

test("a header id that does not match the filename id is skipped", (t) => {
  const dir = fixture(t);
  const file = writeTranscript(dir, transcriptName(AGED, "tf-run6-name"), "tf-run6-DIFFERENT");
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 0, skipped: 1 });
  assert.ok(fs.existsSync(file));
});

// ---- counts and scan coverage (requirement 5) -------------------------------
test("every run reports scanned/deleted/kept/skipped counts in both modes", (t) => {
  const dir = fixture(t);
  const delId = "tf-run7-del";
  const keepId = "019c3a2c-7b4d-7f2a-9c1e-0011223344aa";
  const delFile = writeTranscript(dir, transcriptName(AGED, delId), delId);
  writeTranscript(dir, transcriptName(AGED, keepId), keepId);
  const skipFile = path.join(dir, transcriptName(AGED, "tf-run7-skip"));
  fs.writeFileSync(skipFile, "{ broken\n");

  const dry = gcSessions({ root: dir, now: NOW });
  assert.deepEqual(dry, { scanned: 3, deleted: 1, kept: 1, skipped: 1 }, "dry-run reports the would-be deletion");
  assert.ok(fs.existsSync(delFile), "dry-run deletes nothing");

  const applied = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(applied, { scanned: 3, deleted: 1, kept: 1, skipped: 1 });
  assert.ok(!fs.existsSync(delFile), "apply removes the deletable file");
  assert.ok(fs.existsSync(path.join(dir, transcriptName(AGED, keepId))));
  assert.ok(fs.existsSync(skipFile));
});

test("non-jsonl files are ignored and unparseable jsonl names are skipped", (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  fs.writeFileSync(path.join(dir, "no-separator.jsonl"), "{}\n");
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 0, kept: 0, skipped: 1 });
  assert.ok(fs.existsSync(path.join(dir, "notes.txt")));
  assert.ok(fs.existsSync(path.join(dir, "no-separator.jsonl")));
});

test("a missing root is nothing to do, not an error", () => {
  const counts = gcSessions({ root: path.join(os.tmpdir(), "session-gc-missing-root-xyz"), now: NOW });
  assert.deepEqual(counts, { scanned: 0, deleted: 0, kept: 0, skipped: 0 });
});

test("the scan recurses into subdirectories", (t) => {
  const dir = fixture(t);
  const nested = path.join(dir, "--c--Users-x--proj--");
  fs.mkdirSync(nested);
  const id = "tf-run8-nested";
  const file = writeTranscript(nested, transcriptName(AGED, id), id);
  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.deepEqual(counts, { scanned: 1, deleted: 1, kept: 0, skipped: 0 });
  assert.ok(!fs.existsSync(file));
});

// ---- symlink safety (INV-5, requirement 4) ----------------------------------
test("symlinked entries are skipped: neither deleted through nor descended into", (t) => {
  const dir = fixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "session-gc-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const targetId = "tf-run9-target";
  const target = writeTranscript(outside, transcriptName(AGED, targetId), targetId);

  // A symlinked file named like a transcript: the target must survive, the link is skipped.
  fs.symlinkSync(target, path.join(dir, transcriptName(AGED, targetId)));
  // A symlinked directory: the walker must not descend into it.
  fs.symlinkSync(outside, path.join(dir, "linkdir"), process.platform === "win32" ? "junction" : "dir");

  const counts = gcSessions({ root: dir, apply: true, now: NOW });
  assert.equal(counts.skipped, 2, "both symlinks are counted as skipped");
  assert.equal(counts.deleted, 0);
  assert.ok(fs.existsSync(target), "the symlink target must be untouched");
});

// ---- CLI contract (INV-4, requirement 5 exit codes) -------------------------
const GC_CLI = fileURLToPath(new URL("../scripts/session-gc.mjs", import.meta.url));

function runCli(args) {
  return spawnSync(process.execPath, [GC_CLI, ...args], { encoding: "utf8", timeout: 30_000 });
}

test("the CLI dry-runs by default: candidates are reported, nothing is deleted, exit 0", (t) => {
  const dir = fixture(t);
  const id = "tf-cli-1";
  const file = writeTranscript(dir, transcriptName(AGED, id), id);
  const r = runCli(["--dir", dir]);
  assert.equal(r.status, 0, `exit 0 expected, got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /scanned 1/);
  assert.match(r.stdout, /deleted 1/);
  assert.ok(fs.existsSync(file), "no --apply: nothing may be deleted");
});

test("the CLI --apply deletes and reports counts, exit 0", (t) => {
  const dir = fixture(t);
  const id = "tf-cli-2";
  const file = writeTranscript(dir, transcriptName(AGED, id), id);
  const r = runCli(["--dir", dir, "--apply"]);
  assert.equal(r.status, 0, `exit 0 expected, got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /scanned 1/);
  assert.match(r.stdout, /deleted 1/);
  assert.ok(!fs.existsSync(file), "--apply removes the aged candidate");
});

test("the CLI --days moves the cutoff", (t) => {
  const dir = fixture(t);
  const old = writeTranscript(dir, transcriptName(3 * DAY_MS, "tf-cli-3-old"), "tf-cli-3-old");
  const young = writeTranscript(dir, transcriptName(FRESH, "tf-cli-3-young"), "tf-cli-3-young");
  const r = runCli(["--dir", dir, "--apply", "--days", "1"]);
  assert.equal(r.status, 0);
  assert.ok(!fs.existsSync(old), "the 3-day transcript is deleted with --days 1 --apply");
  assert.ok(fs.existsSync(young), "the 12-hour transcript survives");
});

test("a missing scan root is nothing to do: exit 0 with zero counts", (t) => {
  const dir = fixture(t);
  fs.rmSync(dir, { recursive: true, force: true });
  const r = runCli(["--dir", dir]);
  assert.equal(r.status, 0, "a missing root is not an error");
  assert.match(r.stdout, /scanned 0/);
});

test("bad arguments exit 2", (t) => {
  const dir = fixture(t);
  const badDays = runCli(["--dir", dir, "--days", "week"]);
  assert.equal(badDays.status, 2, "a non-numeric --days is a usage error");
  const noDaysValue = runCli(["--dir", dir, "--days"]);
  assert.equal(noDaysValue.status, 2, "a value-less --days is a usage error");
  const noDirValue = runCli(["--dir"]);
  assert.equal(noDirValue.status, 2, "a value-less --dir is a usage error");
});

// ---- agile_run debug description (INV-6, agile-run-orchestration delta) -----
// Source-text pin, same pattern as tests/agile-campaigns.test.mjs: the description lives in the
// TypeBox schema of extensions/pi-agile/index.ts and its runtime consumer is the model via
// registerTool — no repo code branches on it, so the source text is the contract.
test("the agile_run debug description states the cleanup contract accurately", () => {
  const source = fs.readFileSync(new URL("../extensions/pi-agile/index.ts", import.meta.url), "utf8");
  const match = /debug: Type\.Optional\(Type\.Boolean\(\{ description: "([^"]*)"/.exec(source);
  assert.ok(match, "index.ts must keep a debug description on the agile_run schema");
  const description = match[1];
  assert.doesNotMatch(description, /normal runs delete/, "the unconditional-deletion claim must be gone");
  assert.match(description, /fork/, "cleanup dependence on the Taskflow fork must be named");
  assert.match(description, /run-lifecycle/, "the fork wiring must be named as run-lifecycle cleanup");
  assert.match(description, /backstop/);
  assert.match(description, /scripts\/session-gc\.mjs/, "the GC backstop script must be named");
});