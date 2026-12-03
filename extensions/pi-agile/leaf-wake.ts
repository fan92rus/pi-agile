// Leaf-failure wakeups for detached campaigns, shared with pi-intercom / pi-subagents.
//
// Pi marks a run active only after the prompt's async preflight, so a second wake sent in that
// gap throws "Agent is already processing a prompt" from agent.prompt() — the one-wake-per-idle-
// session guard (Symbol.for("pi.idle-wake.v1"), { sessionId, sentAt } + a 10s expiry) is the
// cross-extension contract; the key and the reservation shape must not change on our own.
//
// Campaign failures are not turn-triggering deliveries like the others: they are observe-only
// notices. The lease-latched campaign report already surfaces the terminal state on the next
// turn, so an arrival during a busy turn needs no wake at all. What this module adds is the
// immediate case: the session is idle (doing nothing useful with the failure) and no other
// extension has already reserved the wake window.

/**
 * Read-only view of one wake reservation shared across extensions.
 * The key and the { sessionId, sentAt } shape are the cross-extension contract; change them
 * in pi-intercom and pi-subagents together, never here alone.
 */
export interface WakeReservation {
  sessionId: string;
  sentAt?: number;
}

/** Structural pi surface — enough for the extension API and for tests. */
export interface WakePi {
  /** Custom message: never starts a turn, never races a pending preflight. */
  sendMessage(message: unknown, options?: unknown): unknown;
  /** A real user message starts/queues an agent turn; unlike sendMessage(). */
  sendUserMessage?(content: string, options?: unknown): unknown;
}

export interface WakeContext {
  isIdle(): boolean;
  sessionManager: { getSessionId(): string };
}

export interface WakeOptions {
  /** Reserved for a preflight race window override; the default matches the shared 10s TTL. */
  pendingMs?: number;
  now?: () => number;
}

const PENDING_MS = 10_000;
const reservationsKey = Symbol.for("pi.idle-wake.v1");
const wakeGlobal = globalThis as typeof globalThis & {
  [reservationsKey]?: WeakMap<object, WakeReservation>;
};
const reservations = wakeGlobal[reservationsKey] ?? (wakeGlobal[reservationsKey] = new WeakMap<object, WakeReservation>());

function reservationFor(sessionManager: { getSessionId(): string }): WakeReservation {
  const sessionId = sessionManager.getSessionId();
  const current = reservations.get(sessionManager);
  if (current?.sessionId === sessionId) return current;
  const next: WakeReservation = { sessionId };
  reservations.set(sessionManager, next);
  return next;
}

function reserved(sessionManager: { getSessionId(): string }, now: () => number, pendingMs: number): boolean {
  const { sentAt } = reservationFor(sessionManager);
  return sentAt !== undefined && now() - sentAt < pendingMs;
}

/**
 * Decide whether a leaf-failure notice should wake the idle owner session right now.
 * Pure decision: never mutates the reservation and never sends anything.
 */
export function shouldWakeForLeafFailure(
  ctx: WakeContext,
  opts: WakeOptions = {},
): boolean {
  const now = opts.now ?? Date.now;
  const pendingMs = opts.pendingMs ?? PENDING_MS;
  if (!ctx.isIdle()) return false;
  return !reserved(ctx.sessionManager, now, pendingMs);
}

/**
 * Deliver a leaf-failure notice. Idle session with a free wake window: reserve the shared
 * reservation and send a waking user prompt (immediate turn). Anything else — busy session,
 * or another extension's preflight already holds the window: append a custom message without
 * a turn (sendUserMessage would race the pending preflight with "already processing a prompt";
 * a busy session reads the notice at its next boundary, and the campaign report is
 * lease-latched and resurfaces the terminal state regardless).
 * Returns what was done so the caller can log and test it. `woke: true` means a waking prompt
 * was actually sent: a pi surface without sendUserMessage reports `sent: false` instead of
 * reserving the window for a wake that never happens.
 */
export function deliverLeafFailure(
  pi: WakePi,
  ctx: WakeContext,
  content: string,
  opts: WakeOptions = {},
): { action: "wake" | "append"; woke: boolean; sent: boolean } {
  const now = opts.now ?? Date.now;
  if (shouldWakeForLeafFailure(ctx, { ...opts, now }) && typeof pi.sendUserMessage === "function") {
    try {
      pi.sendUserMessage(content, { deliverAs: "steer" });
      // Latch only after a successful send (review R1-b1): a failed wake must not
      // suppress the next legitimate wake within the shared TTL.
      reservationFor(ctx.sessionManager).sentAt = now();
      return { action: "wake", woke: true, sent: true };
    } catch {
      // The wake raced a pending preflight and threw: fall through to the append path
      // with the window still free for this or another extension's next attempt.
    }
  }
  pi.sendMessage(
    { customType: "pi-agile-leaf-failure", content: [{ type: "text", text: content }], display: true },
    { deliverAs: "steer" },
  );
  return { action: "append", woke: false, sent: true };
}
