// Contract tests for the leaf-failure wakeup guard (leaf-wake.ts): the cross-extension
// one-wake-per-idle-session contract (Symbol pi.idle-wake.v1), the idle/busy/preflight-race
// decision, and the wake-vs-append delivery choice.
//
import { test } from "node:test";
import assert from "node:assert/strict";

import { deliverLeafFailure, shouldWakeForLeafFailure } from "../extensions/pi-agile/leaf-wake.ts";

const KEY = Symbol.for("pi.idle-wake.v1");

function mkCtx({ idle = true, sessionId = "s1" } = {}) {
  return {
    isIdle: () => idle,
    sessionManager: { getSessionId: () => sessionId },
  };
}

function mkPi() {
  const calls = [];
  return {
    calls,
    sendMessage: (...args) => calls.push({ method: "sendMessage", args }),
    sendUserMessage: (...args) => calls.push({ method: "sendUserMessage", args }),
  };
}

/** Read the shared reservation through the same contract key other extensions use. */
function reservation(sessionManager) {
  const map = (globalThis)[KEY];
  return map?.get(sessionManager);
}

test("idle session with a free window: wake via sendUserMessage and reserve the shared reservation", () => {
  const ctx = mkCtx();
  const pi = mkPi();
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "wake");
  assert.equal(pi.calls[0].method, "sendUserMessage");
  const res = reservation(ctx.sessionManager);
  assert.ok(res?.sentAt, "sentAt latched on the shared key");
  assert.equal(res?.sessionId, "s1");
});

test("busy session: append via sendMessage, no reservation, no turn", () => observe());

test("throwing isIdle/getSessionId degrade to append without escaping", () => {
  const ctxIdle = { isIdle() { throw new Error("stale context"); }, sessionManager: { getSessionId: () => "s" } };
  const pi = mkPi();
  assert.doesNotThrow(() => deliverLeafFailure(pi, ctxIdle, "failure"));
  assert.equal(pi.calls[0].method, "sendMessage");

  const ctxSession = { isIdle: () => true, sessionManager: { getSessionId() { throw new Error("stale session"); } } };
  assert.doesNotThrow(() => deliverLeafFailure(pi, ctxSession, "failure"));
});

test("getSessionId throwing on a second read cannot produce wake-plus-append", () => {
  let reads = 0;
  const ctx = { isIdle: () => true, sessionManager: { getSessionId() {
    reads += 1;
    if (reads > 1) throw new Error("session replaced after wake");
    return "single-read-session";
  } } };
  const pi = mkPi();
  const result = deliverLeafFailure(pi, ctx, "failure");
  assert.deepEqual(result, { action: "wake", woke: true, sent: true });
  assert.equal(reads, 1, "delivery reuses the captured reservation without rereading sessionId");
  assert.deepEqual(pi.calls.map((call) => call.method), ["sendUserMessage"], "never append after a successful wake");
});

test("throwing sendMessage degrades to sent:false without escaping", () => {
  const pi = { sendMessage() { throw new Error("unavailable"); } };
  assert.deepEqual(deliverLeafFailure(pi, mkCtx({ idle: false }), "failure"),
    { action: "append", woke: false, sent: false });
});

test("throwing sendUserMessage: append fallback, window stays free for the next attempt (R1-b1)", () => {
  const ctx = mkCtx();
  const pi = mkPi();
  pi.sendUserMessage = () => { throw new Error("racing preflight"); };
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "append", "a failed wake falls through to the append path");
  assert.equal(r.sent, true, "the notice is still delivered via sendMessage");
  assert.equal(reservation(ctx.sessionManager)?.sentAt, undefined, "a failed wake latches nothing");
  // The window is free: a subsequent delivery wakes.
  const pi2 = mkPi();
  const r2 = deliverLeafFailure(pi2, ctx, "leaf failed again");
  assert.equal(r2.action, "wake", "the next delivery wakes despite the earlier failure");
});

function observe() {
  const ctx = mkCtx({ idle: false });
  const pi = mkPi();
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "append");
  assert.equal(pi.calls[0].method, "sendMessage");
  assert.equal(reservation(ctx.sessionManager)?.sentAt, undefined);
}

test("preflight race: another extension reserved the window -> append without a second wake", () => {
  const ctx = mkCtx();
  const pi = mkPi();
  globalThis[KEY]?.set(ctx.sessionManager, { sessionId: "s1", sentAt: Date.now() - 1_000 });
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "append");
  // the other extension's reservation is not clobbered
  assert.ok((reservation(ctx.sessionManager)?.sentAt ?? 0) < Date.now() - 900, "foreign reservation untouched");
  assert.equal(pi.calls[0].method, "sendMessage");
});

test("expired reservation (past the 10s TTL): wake again", () => {
  const ctx = mkCtx();
  const pi = mkPi();
  globalThis[KEY]?.set(ctx.sessionManager, { sessionId: "s1", sentAt: Date.now() - 11_000 });
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "wake");
});

test("shouldWakeForLeafFailure: pure decision, never latches sentAt, no sends", () => {
  const ctx = mkCtx({ idle: true });
  assert.equal(shouldWakeForLeafFailure(ctx), true);
  // Reading may lazily create the entry (same as pi-intercom's isIdleWakePending),
  // but a decision must never latch sentAt — that is reserveIdleWake's job.
  assert.equal(reservation(ctx.sessionManager)?.sentAt, undefined);
});

test("no sendUserMessage on pi: append instead of wake, reservation never latched", () => {
  const ctx = mkCtx();
  const calls = [];
  const pi = { sendMessage: (...args) => calls.push({ method: "sendMessage", args }) };
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "append");
  assert.equal(r.woke, false);
  assert.equal(r.sent, true);
  assert.equal(pi.calls?.[0], undefined);
  assert.equal(calls[0].method, "sendMessage");
  assert.equal(reservation(ctx.sessionManager)?.sentAt, undefined, "no wake was sent, so no window is held");
});

test("new session id invalidates a stale reservation entry", () => {
  const ctx = mkCtx({ sessionId: "s2" });
  const pi = mkPi();
  globalThis[KEY]?.set(ctx.sessionManager, { sessionId: "old", sentAt: Date.now() });
  const r = deliverLeafFailure(pi, ctx, "leaf failed");
  assert.equal(r.action, "wake");
  assert.equal(reservation(ctx.sessionManager)?.sessionId, "s2");
});
