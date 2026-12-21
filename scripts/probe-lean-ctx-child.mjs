#!/usr/bin/env node
// S3.1 probe (epic pi-agile-4hm4): spawn pi exactly the way the taskflow runner
// spawns a child, load the fork dist + pi-fff + pi-lean-ctx extensions together
// with the context-tree env, and prove:
//   1. child-start   — child exits 0 and emits a terminal json event
//   2. no-conflict   — no tool-name conflict diagnostic, and board_read,
//                      ctx_read, ctx_grep each execute at least once
//   3. board-read    — board_read(<key>) result contains the seeded finding
//   4. ctx-read      — ctx_read(<fixture path>) result contains the marker
//   5. ctx-grep      — ctx_grep(<needle>) result references the fixture file
// Verification-only: no product code, not wired into the leaf gate (spawn-pi
// probes belong to tests/pi-rpc-* integration per AGENTS.md). The S4.1
// enablement decision consumes the result record this script writes.
//
// Spawn contract mirrors taskflow fork packages/pi-taskflow/src/runner.ts
// (runSubagentProcess invocation): flag order --mode json -p / --no-session /
// --no-extensions / --model / --thinking / --tools / --exclude-tools /
// --extension... with the positional prompt LAST, env PI_TASKFLOW_CTX_DIR +
// PI_TASKFLOW_NODE_ID (both required — the fork's dual-identity branch in
// src/index.ts registers board_* only when both are present), and the same
// intercom-env deletions. Pi resolution and stream parsing follow the proven
// D:/tmp/toolchoice-proto/eval.mjs pattern (issue pi-agile-zzjd.1).
//
// Modes:
//   node scripts/probe-lean-ctx-child.mjs            full probe (spawn + record)
//   node scripts/probe-lean-ctx-child.mjs --selftest pure-logic assertions, no spawn
//   node scripts/probe-lean-ctx-child.mjs --dry-run  setup + preflight + argv, no spawn
//
// Exit: 0 when all five checks PASS, non-zero on any FAIL (record still written).
// Env overrides: PROBE_FORK_DIST, PROBE_FFF_DIST, PROBE_LEAN_CTX_DIST,
// PROBE_PI_ENTRY, PROBE_MODEL, PROBE_THINKING, PROBE_TIMEOUT_MS, PROBE_RECORD,
// PROBE_RAW_LOG, PROBE_NODE_ID, PROBE_BOARD_KEY.

import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ---------------------------------------------------------------------------
// Configuration (env-overridable; defaults are the campaign's live paths)
// ---------------------------------------------------------------------------

const HOME = process.env.USERPROFILE || os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");

const CFG = {
	forkDist: process.env.PROBE_FORK_DIST ||
		"D:/Documents/Repositories/taskflow/packages/pi-taskflow/dist/index.js",
	fffDist: process.env.PROBE_FFF_DIST ||
		path.join(HOME, ".pi", "agent", "npm", "node_modules", "@ff-labs", "pi-fff", "src", "index.ts"),
	leanCtxDist: process.env.PROBE_LEAN_CTX_DIST ||
		path.join(HOME, ".pi", "agent", "npm", "node_modules", "pi-lean-ctx", "extensions", "index.ts"),
	piEntry: process.env.PROBE_PI_ENTRY ||
		path.join(APPDATA, "npm", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js"),
	model: process.env.PROBE_MODEL || "vllm-router/qwen4-35b-a3b",
	thinking: process.env.PROBE_THINKING || "xhigh",
	timeoutMs: parseInt(process.env.PROBE_TIMEOUT_MS || "540000", 10),
	record: process.env.PROBE_RECORD || "D:/tmp/probe-lean-ctx-child-result.json",
	rawLog: process.env.PROBE_RAW_LOG || "",
	nodeId: process.env.PROBE_NODE_ID || "s31-probe",
	boardKey: process.env.PROBE_BOARD_KEY || "s31.probe-seed",
	// Runner-contract tool allowlist: the three probe tools plus the pi-fff
	// pair that must coexist with them (plan open question, resolved here).
	tools: "board_read,ctx_read,ctx_grep,ffgrep,fffind",
	// Runner pattern (runner.ts): Pi retains MCP tools behind codemode even
	// when --tools omits them; keep the ambient MCP surface out of the child.
	excludeTools: "mcp__*,list_mcp_resources,list_mcp_resource_templates,read_mcp_resource",
};

function hexTag() {
	return Math.random().toString(16).slice(2, 10);
}

function mkSeed(hex) {
	return { probeSeed: `S31-SEED-${hex}` };
}

// ---------------------------------------------------------------------------
// Pi invocation resolution (runner getPiInvocation shape; eval.mjs precedent)
// ---------------------------------------------------------------------------

function resolvePiInvocation(cfg) {
	// Explicit probe override wins (used by the failure-visibility counter-run).
	if (process.env.PROBE_PI_ENTRY) return { cmd: process.execPath, prefix: [process.env.PROBE_PI_ENTRY] };
	// Runner honors PI_TASKFLOW_PI_ENTRY for the installed cli.js entry.
	const entry = (process.env.PI_TASKFLOW_PI_ENTRY || "").trim();
	if (entry && fs.existsSync(entry)) return { cmd: process.execPath, prefix: [entry] };
	if (fs.existsSync(cfg.piEntry)) return { cmd: process.execPath, prefix: [cfg.piEntry] };
	return { cmd: "pi", prefix: [] };
}

// ---------------------------------------------------------------------------
// Child environment (runner.ts childEnv block, mirrored)
// ---------------------------------------------------------------------------

function childEnvFor(ctxDir, nodeId) {
	const env = { ...process.env };
	// The owning run wins over inherited markers; a probe child must never
	// contact a parent it was not assigned. Mirror of runner.ts deletions.
	delete env.PI_SUBAGENT_ORCHESTRATOR_TARGET;
	delete env.PI_SUBAGENT_ORCHESTRATOR_SESSION_ID;
	delete env.PI_SUBAGENT_CHILD_AGENT;
	delete env.PI_SUBAGENT_CHILD_INDEX;
	delete env.PI_INTERCOM_ASK_TIMEOUT_MS;
	// Dual-identity gate (fork src/index.ts ~L599-610): board_* registers only
	// when BOTH vars are present. This probe runs inside a taskflow session, so
	// inherited values MUST be overwritten, not merged.
	env.PI_TASKFLOW_CTX_DIR = ctxDir;
	env.PI_TASKFLOW_NODE_ID = nodeId;
	return env;
}

// ---------------------------------------------------------------------------
// Child task prompt — directs exactly the three probe calls
// ---------------------------------------------------------------------------

function taskPrompt(cfg, fixturePath, workspace) {
	return [
		"Run exactly three tool calls, in this order, and then stop.",
		"Do not use any other tools; do not read, list, or search anything else.",
		`1. board_read with key "${cfg.boardKey}"`,
		`2. ctx_read with path "${fixturePath}"`,
		`3. ctx_grep with pattern "${cfg.needle}" and path "${workspace}"`,
		"After the third call completes, reply with exactly: PROBE_DONE",
	].join("\n");
}

// ---------------------------------------------------------------------------
// Argv builder — mirrors runner.ts flag order; positional prompt LAST
// ---------------------------------------------------------------------------

function buildArgv(cfg, invocation, prompt) {
	const args = [
		"--mode", "json", "-p",
		"--no-session",
		"--no-extensions",
		"--no-skills", "--no-context-files",
		"--model", cfg.model,
		"--thinking", cfg.thinking,
		"--tools", cfg.tools,
		"--exclude-tools", cfg.excludeTools,
	];
	for (const extensionPath of [...new Set([cfg.forkDist, cfg.fffDist, cfg.leanCtxDist])]) {
		args.push("--extension", extensionPath);
	}
	// Pi treats the prompt as a positional argument; all flags must precede it.
	args.push(`Task: ${prompt}`);
	return { cmd: invocation.cmd, args: [...invocation.prefix, ...args] };
}

// ---------------------------------------------------------------------------
// --mode json stream parsing (eval.mjs collectCalls/collectText pattern,
// extended with toolResult message capture for result verification)
// ---------------------------------------------------------------------------

function extractContentText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b) => b && b.type === "text" && typeof b.text === "string")
		.map((b) => b.text)
		.join("\n");
}

function collectCalls(node, out, seen) {
	if (!node || typeof node !== "object") return;
	if (node.type === "toolCall" && typeof node.name === "string") {
		if (!node.id || !seen.has(node.id)) {
			seen.add(node.id || `anon:${out.length}`);
			out.push({ name: node.name, args: node.arguments || {}, via: "toolCall" });
		}
	} else if (node.type === "tool_execution_start" && typeof node.toolName === "string") {
		out.push({ name: node.toolName, args: node.args || {}, via: "tool_execution_start" });
	}
	if (Array.isArray(node)) { for (const v of node) collectCalls(v, out, seen); }
	else { for (const v of Object.values(node)) collectCalls(v, out, seen); }
}

function collectToolResults(node, out) {
	if (!node || typeof node !== "object") return;
	const toolName = node.toolName ?? node.tool_name;
	if (node.role === "toolResult" && typeof toolName === "string") {
		out.push({ toolName, toolCallId: node.toolCallId ?? node.tool_call_id ?? null, text: extractContentText(node.content) });
	} else if (typeof node.type === "string" && node.type.startsWith("tool_execution_") && typeof toolName === "string") {
		const payload = node.result ?? node.output ?? node.text;
		if (payload !== undefined) out.push({ toolName, toolCallId: null, text: extractContentText(payload) });
	}
	if (Array.isArray(node)) { for (const v of node) collectToolResults(v, out); }
	else { for (const v of Object.values(node)) collectToolResults(v, out); }
}

function collectText(node, out) {
	if (!node || typeof node !== "object") return;
	if (node.type === "text" && typeof node.text === "string") out.push(node.text);
	if (Array.isArray(node)) { for (const v of node) collectText(v, out); }
	else { for (const v of Object.values(node)) collectText(v, out); }
}

function parseStream(stdout) {
	const calls = [];
	const results = [];
	const texts = [];
	const eventTypes = [];
	const seen = new Set();
	let parseErrors = 0;
	for (const line of String(stdout || "").split("\n")) {
		if (!line.trim()) continue;
		let ev;
		try { ev = JSON.parse(line); } catch { parseErrors++; continue; }
		if (ev && typeof ev.type === "string") eventTypes.push(ev.type);
		collectCalls(ev, calls, seen);
		collectToolResults(ev, results);
		collectText(ev, texts);
	}
	const terminalSeen = eventTypes.some((t) => t === "agent_end" || t === "agent_settled");
	return { calls, results, finalText: texts.join("\n"), eventTypes, terminalSeen, parseErrors };
}

function resultTextFor(results, toolName) {
	return results.filter((r) => r.toolName === toolName).map((r) => r.text).join("\n");
}

// ---------------------------------------------------------------------------
// Check evaluation — pure; the selftest drives it with synthetic fixtures
// ---------------------------------------------------------------------------

const CHECK_NAMES = ["child-start", "no-conflict", "board-read", "ctx-read", "ctx-grep"];

function norm(s) {
	return String(s ?? "").replace(/\s+/g, "");
}

function evaluate(parsed, spawnRes, ctx, rawOut) {
	const checks = {};
	const conflictHit = /conflict/i.test(`${rawOut.stdout}\n${rawOut.stderr}`);
	const executed = new Set(parsed.calls.map((c) => c.name));

	checks["child-start"] = {
		status: spawnRes.status === 0 && parsed.terminalSeen ? "PASS" : "FAIL",
		reason: spawnRes.status === 0 && parsed.terminalSeen
			? `exit 0, terminal event seen (${parsed.eventTypes.filter((t) => t === "agent_end" || t === "agent_settled").join(",")})`
			: `exit ${spawnRes.status ?? "null"}${spawnRes.signal ? ` signal ${spawnRes.signal}` : ""}${spawnRes.error ? ` error ${spawnRes.error}` : ""}, terminalSeen=${parsed.terminalSeen}`,
	};
	const missingExec = ["board_read", "ctx_read", "ctx_grep"].filter((t) => !executed.has(t));
	checks["no-conflict"] = {
		status: !conflictHit && missingExec.length === 0 ? "PASS" : "FAIL",
		reason: conflictHit ? "conflict diagnostic found in child output"
			: missingExec.length ? `no execution event for: ${missingExec.join(",")}` : "no conflict diagnostic; all three tools executed",
	};

	const boardText = resultTextFor(parsed.results, "board_read");
	const boardSource = boardText || parsed.finalText;
	const seedNeedle = norm(JSON.stringify(ctx.seedValue));
	checks["board-read"] = {
		status: norm(boardSource).includes(seedNeedle) ? "PASS" : "FAIL",
		reason: norm(boardSource).includes(seedNeedle)
			? (boardText ? "board_read result contains seeded value" : "final text contains seeded value (no toolResult captured)")
			: `seeded value ${JSON.stringify(ctx.seedValue)} not found in board_read output`,
		evidence: boardSource.slice(0, 2000),
	};

	const readText = resultTextFor(parsed.results, "ctx_read");
	const readSource = readText || parsed.finalText;
	checks["ctx-read"] = {
		status: norm(readSource).includes(norm(ctx.marker)) ? "PASS" : "FAIL",
		reason: norm(readSource).includes(norm(ctx.marker))
			? (readText ? "ctx_read result contains fixture marker" : "final text contains fixture marker (no toolResult captured)")
			: `marker ${ctx.marker} not found in ctx_read output`,
		evidence: readSource.slice(0, 2000),
	};

	const grepText = resultTextFor(parsed.results, "ctx_grep");
	const grepSource = grepText || parsed.finalText;
	const grepOk = norm(grepSource).includes(norm(path.basename(ctx.fixturePath)));
	checks["ctx-grep"] = {
		status: grepOk ? "PASS" : "FAIL",
		reason: grepOk
			? (grepText ? "ctx_grep result references the fixture file" : "final text references the fixture file (no toolResult captured)")
			: `fixture basename ${path.basename(ctx.fixturePath)} not found in ctx_grep output`,
		evidence: grepSource.slice(0, 2000),
	};

	return checks;
}

function allPass(checks) {
	return CHECK_NAMES.every((name) => checks[name]?.status === "PASS");
}

// ---------------------------------------------------------------------------
// Record contract: JSON with the five checks, child exit status, extension
// paths, timestamp; written on every run (success and failure alike).
// ---------------------------------------------------------------------------

function buildRecord(ctx, spawnRes, parsed, checks) {
	return {
		probe: "s3-1-probe-lean-ctx-in-child",
		timestamp: new Date().toISOString(),
		model: ctx.model,
		thinking: ctx.thinking,
		nodeId: ctx.nodeId,
		boardKey: ctx.boardKey,
		seedValue: ctx.seedValue,
		seedCrossCheck: ctx.seedCrossCheck,
		fixture: { path: ctx.fixturePath, marker: ctx.marker, needle: ctx.needle },
		extensionPaths: [ctx.forkDist, ctx.fffDist, ctx.leanCtxDist],
		piInvocation: { cmd: ctx.cmd, prefix: ctx.prefix },
		child: {
			exitStatus: spawnRes.status ?? null,
			signal: spawnRes.signal ?? null,
			error: spawnRes.error ? String(spawnRes.error.message || spawnRes.error.code || spawnRes.error) : null,
			terminalSeen: parsed.terminalSeen,
			eventTypes: [...new Set(parsed.eventTypes)],
			parseErrors: parsed.parseErrors,
		},
		checks,
		allPass: allPass(checks),
	};
}

function writeRecord(record) {
	fs.mkdirSync(path.dirname(CFG.record), { recursive: true });
	fs.writeFileSync(CFG.record, JSON.stringify(record, null, 2));
}

// ---------------------------------------------------------------------------
// Setup: fresh ctx dir, seed, fixture workspace
// ---------------------------------------------------------------------------

function setup() {
	const hex = hexTag();
	const ctxDir = fs.mkdtempSync(path.join(os.tmpdir(), "s31-probe-ctx-"));
	const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "s31-probe-ws-"));
	const fixturePath = path.join(workspace, "fixture.txt");
	const marker = `S31-FIXTURE-MARKER-${hex}`;
	const needle = `S31-NEEDLE-${hex}`;
	const seedValue = mkSeed(hex);
	fs.writeFileSync(fixturePath,
		`s3.1 probe fixture\nline: ${marker}\nline: ${needle}\n`, "utf-8");
	return { ctxDir, workspace, fixturePath, marker, needle, seedValue };
}

// Invariant 4 (seed shape): seed via the vendored taskflow-core store and read
// it back through the same store the fork bundles — CROSS_OK proves the child's
// board_read will see exactly what we seeded.
async function seedAndCrossCheck(setupRes) {
	const core = await import("taskflow-core");
	core.writeFinding(setupRes.ctxDir, CFG.nodeId, CFG.boardKey, setupRes.seedValue);
	const back = core.readVisibleFindings(setupRes.ctxDir, CFG.nodeId, CFG.boardKey);
	const crossOk = norm(JSON.stringify(back)).includes(norm(JSON.stringify(setupRes.seedValue)));
	return { crossOk, readBack: back };
}

function preflight(setupRes, crossCheck) {
	const problems = [];
	for (const [label, p] of [["fork dist", CFG.forkDist], ["pi-fff", CFG.fffDist], ["pi-lean-ctx", CFG.leanCtxDist]]) {
		if (!fs.existsSync(p)) problems.push(`${label} missing: ${p}`);
	}
	// Invariant 3: the fork dist carries board_read and NOT ctx_read (post-rename
	// 5ea2e0e). node indexOf — dist is gitignored, so ffgrep cannot read it.
	if (fs.existsSync(CFG.forkDist)) {
		const dist = fs.readFileSync(CFG.forkDist, "utf-8");
		if (!dist.includes("board_read")) problems.push("fork dist lacks board_read");
		if (dist.includes("ctx_read")) problems.push("fork dist still contains ctx_read (rename incomplete)");
	}
	if (fs.existsSync(CFG.leanCtxDist)) {
		const src = fs.readFileSync(CFG.leanCtxDist, "utf-8");
		if (!src.includes('name: "ctx_grep"')) problems.push("pi-lean-ctx does not register ctx_grep");
	}
	if (!crossCheck.crossOk) problems.push(`seed cross-check failed (readback: ${JSON.stringify(crossCheck.readBack)})`);
	return problems;
}

// ---------------------------------------------------------------------------
// Selftest — pure-logic assertions (no spawn, no store I/O)
// ---------------------------------------------------------------------------

function selftest() {
	const cfg = {
		...CFG,
		forkDist: "F/fork.js", fffDist: "F/fff.ts", leanCtxDist: "F/lean.ts",
		model: "m", thinking: "t", boardKey: "k.key", needle: "N",
	};
	const prompt = "PROMPT-BODY";
	const inv = { cmd: "node", prefix: ["cli.js"] };
	const built = buildArgv(cfg, inv, prompt);
	// Runner shape: invocation prefix (entry cli.js) precedes flags; flags first.
	assert.equal(built.cmd, "node");
	assert.equal(built.args[0], "cli.js");
	const args = built.args.slice(inv.prefix.length);
	assert.equal(args[0], "--mode"); assert.equal(args[1], "json"); assert.equal(args[2], "-p");
	assert.ok(args.includes("--no-session") && args.includes("--no-extensions"));
	assert.deepEqual(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2),
		["--tools", "board_read,ctx_read,ctx_grep,ffgrep,fffind"]);
	assert.equal(args.filter((a) => a === "--extension").length, 3);
	assert.equal(args.at(-1), `Task: ${prompt}`);
	assert.ok(args.indexOf(`Task: ${prompt}`) === args.length - 1, "positional prompt must be last");
	assert.ok(args.indexOf("--extension") > args.indexOf("--exclude-tools"), "extensions come after tool filters");

	// Synthetic stream: one assistant toolCall block, one tool_execution_start,
	// toolResult messages, agent_end terminal, final assistant text.
	const nd = [
		JSON.stringify({ type: "agent_start" }),
		JSON.stringify({ type: "message_start", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "board_read", arguments: { key: "k.key" } }] } }),
		JSON.stringify({ type: "tool_execution_start", toolName: "board_read", args: { key: "k.key" } }),
		JSON.stringify({ type: "message_end", message: { role: "toolResult", toolCallId: "c1", toolName: "board_read", content: [{ type: "text", text: '{"probeSeed":"S31-SEED-aa"}' }] } }),
		JSON.stringify({ type: "tool_execution_start", toolName: "ctx_read", args: { path: "f" } }),
		JSON.stringify({ type: "message_end", message: { role: "toolResult", toolCallId: "c2", toolName: "ctx_read", content: [{ type: "text", text: "file body S31-FIXTURE-MARKER-aa" }] } }),
		JSON.stringify({ type: "tool_execution_start", toolName: "ctx_grep", args: { pattern: "N", path: "." } }),
		JSON.stringify({ type: "message_end", message: { role: "toolResult", toolCallId: "c3", toolName: "ctx_grep", content: [{ type: "text", text: "fixture.txt:2:line: S31-NEEDLE-aa" }] } }),
		JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "PROBE_DONE" }] } }),
		JSON.stringify({ type: "agent_end", willRetry: false }),
	].join("\n");
	const parsed = parseStream(nd);
	assert.deepEqual(parsed.calls.map((c) => c.name), ["board_read", "board_read", "ctx_read", "ctx_grep"]);
	assert.equal(parsed.terminalSeen, true);
	assert.equal(parsed.parseErrors, 0);
	assert.equal(resultTextFor(parsed.results, "board_read"), '{"probeSeed":"S31-SEED-aa"}');

	const ctx = {
		seedValue: { probeSeed: "S31-SEED-aa" },
		marker: "S31-FIXTURE-MARKER-aa",
		fixturePath: "x/fixture.txt",
	};
	const okSpawns = { status: 0, signal: null, error: null };
	const okOut = { stdout: nd, stderr: "" };
	const good = evaluate(parsed, okSpawns, ctx, okOut);
	for (const name of CHECK_NAMES) assert.equal(good[name].status, "PASS", `${name} should PASS: ${JSON.stringify(good[name])}`);

	// Negative 1: no terminal event -> child-start FAIL.
	const noTerminal = parseStream(nd.replace(/"agent_end"/, '"turn_end"'));
	assert.equal(evaluate(noTerminal, okSpawns, ctx, okOut)["child-start"].status, "FAIL");
	// Negative 2: non-zero exit -> child-start FAIL.
	assert.equal(evaluate(parsed, { status: 1, signal: null, error: null }, ctx, okOut)["child-start"].status, "FAIL");
	// Negative 3: conflict diagnostic in stderr -> no-conflict FAIL.
	assert.equal(evaluate(parsed, okSpawns, ctx, { stdout: nd, stderr: 'Tool "taskflow" conflicts with another tool' })["no-conflict"].status, "FAIL");
	// Negative 4: a tool never executed -> no-conflict FAIL.
	const partial = parseStream(nd.replace(/ctx_grep/g, "ctx_ls"));
	assert.equal(evaluate(partial, okSpawns, ctx, okOut)["no-conflict"].status, "FAIL");
	// Negative 5: board result without the seed -> board-read FAIL (spec: missing seed fails the check).
	const noSeed = parseStream(nd.replace("S31-SEED-aa", "OTHER"));
	assert.equal(evaluate(noSeed, okSpawns, ctx, okOut)["board-read"].status, "FAIL");
	// Negative 6: ctx_read result without marker -> ctx-read FAIL.
	const noMarker = parseStream(nd.replace("S31-FIXTURE-MARKER-aa", "X"));
	assert.equal(evaluate(noMarker, okSpawns, ctx, okOut)["ctx-read"].status, "FAIL");
	// Negative 7: grep result without fixture basename -> ctx-grep FAIL.
	const noFile = parseStream(nd.replace("fixture.txt:2", "other.txt:2"));
	assert.equal(evaluate(noFile, okSpawns, ctx, okOut)["ctx-grep"].status, "FAIL");

	// Env contract: both ctx vars set; intercom bridge vars stripped.
	process.env.PI_TASKFLOW_CTX_DIR = "inherited";
	process.env.PI_SUBAGENT_CHILD_AGENT = "stale";
	const env = childEnvFor("/new/ctx", "node-1");
	assert.equal(env.PI_TASKFLOW_CTX_DIR, "/new/ctx");
	assert.equal(env.PI_TASKFLOW_NODE_ID, "node-1");
	assert.equal(env.PI_SUBAGENT_CHILD_AGENT, undefined);
	delete process.env.PI_TASKFLOW_CTX_DIR;
	delete process.env.PI_SUBAGENT_CHILD_AGENT;

	// Record shape: five checks, exit-status decision.
	const rec = buildRecord({ ...ctx, model: "m", thinking: "t", nodeId: "n", boardKey: "k", seedCrossCheck: true, forkDist: "a", fffDist: "b", leanCtxDist: "c", cmd: "node", prefix: [] }, okSpawns, parsed, good);
	assert.deepEqual(Object.keys(rec.checks).sort(), [...CHECK_NAMES].sort());
	assert.equal(rec.allPass, true);
	assert.equal(rec.child.exitStatus, 0);
	const failedRec = buildRecord({ ...ctx, model: "m", thinking: "t", nodeId: "n", boardKey: "k", seedCrossCheck: true, forkDist: "a", fffDist: "b", leanCtxDist: "c", cmd: "node", prefix: [] }, okSpawns, noSeed, evaluate(noSeed, okSpawns, ctx, okOut));
	assert.equal(failedRec.allPass, false);

	console.log("SELFTEST: all assertions passed (argv, parser, 5 evaluators, 7 negatives, env contract, record shape)");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function failRecord(problems, setupRes, crossCheck) {
	const checks = {};
	for (const name of CHECK_NAMES) checks[name] = { status: "FAIL", reason: `preflight failed, child not spawned: ${problems.join("; ")}` };
	const record = {
		probe: "s3-1-probe-lean-ctx-in-child",
		timestamp: new Date().toISOString(),
		nodeId: CFG.nodeId,
		boardKey: CFG.boardKey,
		seedCrossCheck: crossCheck,
		fixture: setupRes ? { path: setupRes.fixturePath, marker: setupRes.marker, needle: setupRes.needle } : null,
		extensionPaths: [CFG.forkDist, CFG.fffDist, CFG.leanCtxDist],
		preflightProblems: problems,
		checks,
		allPass: false,
	};
	writeRecord(record);
	return record;
}

async function main() {
	const mode = process.argv.includes("--selftest") ? "selftest"
		: process.argv.includes("--dry-run") ? "dry-run" : "full";

	if (mode === "selftest") {
		selftest();
		return 0;
	}

	const setupRes = setup();
	const crossCheck = await seedAndCrossCheck(setupRes);
	const problems = preflight(setupRes, crossCheck);
	console.log(`[preflight] ctxDir=${setupRes.ctxDir}`);
	console.log(`[preflight] workspace=${setupRes.workspace}`);
	console.log(`[preflight] seed ${CFG.boardKey}=${JSON.stringify(setupRes.seedValue)} crossCheck=${crossCheck.crossOk ? "CROSS_OK" : "CROSS_FAIL"}`);
	if (problems.length) {
		console.error(`[preflight] PROBLEMS:\n  ${problems.join("\n  ")}`);
		failRecord(problems, setupRes, crossCheck.crossOk);
		console.error(`[record] ${CFG.record}`);
		return 1;
	}

	const cfg = { ...CFG, ...setupRes };
	const prompt = taskPrompt(cfg, setupRes.fixturePath, setupRes.workspace);
	const invocation = resolvePiInvocation(cfg);
	const { cmd, args } = buildArgv(cfg, invocation, prompt);
	const env = childEnvFor(setupRes.ctxDir, CFG.nodeId);

	if (mode === "dry-run") {
		console.log(`[dry-run] pi invocation: ${cmd} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
		console.log(`[dry-run] env: PI_TASKFLOW_CTX_DIR=${env.PI_TASKFLOW_CTX_DIR} PI_TASKFLOW_NODE_ID=${env.PI_TASKFLOW_NODE_ID}`);
		console.log("[dry-run] preflight OK; spawn skipped (no record written)");
		return 0;
	}

	console.log(`[spawn] ${cmd} ${args.length} args (model=${cfg.model} thinking=${cfg.thinking} timeout=${cfg.timeoutMs}ms)`);
	const started = Date.now();
	const res = spawnSync(cmd, args, {
		cwd: setupRes.workspace,
		env,
		encoding: "utf-8",
		timeout: cfg.timeoutMs,
		maxBuffer: 64 * 1024 * 1024,
		windowsHide: true,
	});
	const elapsedMs = Date.now() - started;
	console.log(`[spawn] exit=${res.status ?? "null"} signal=${res.signal ?? "-"} elapsed=${elapsedMs}ms${res.error ? ` error=${res.error.message || res.error.code}` : ""}`);
	if (cfg.rawLog) {
		fs.writeFileSync(cfg.rawLog, `=== STDOUT ===\n${res.stdout || ""}\n=== STDERR ===\n${res.stderr || ""}\n`);
		console.log(`[raw] ${cfg.rawLog}`);
	}

	const parsed = parseStream(res.stdout);
	const checks = evaluate(parsed, res, { ...cfg, seedValue: setupRes.seedValue, marker: setupRes.marker, fixturePath: setupRes.fixturePath }, res);
	const record = buildRecord({ ...cfg, seedCrossCheck: crossCheck.crossOk }, res, parsed, checks);
	record.spawn = { elapsedMs, cwd: setupRes.workspace };
	writeRecord(record);

	for (const name of CHECK_NAMES) {
		console.log(`[${checks[name].status}] ${name}: ${checks[name].reason}`);
	}
	console.log(`[record] ${CFG.record}`);
	console.log(record.allPass ? "RESULT: 5/5 PASS" : "RESULT: FAIL (see record)");
	return record.allPass ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }, (err) => {
	console.error(`probe crashed: ${err?.stack || err}`);
	process.exitCode = 1;
});