// The environment a leaf hands to its test suite.
//
// A leaf runs inside a campaign and carries TF_MVP_* (its phase contract) plus the taskflow runner's
// PI_TASKFLOW_*/TASKFLOW_* pins. The suite's own tests spawn campaigns, so those variables leak into
// a nested run and make it behave differently from an operator's machine — measured 2026-12-01: RPC
// tests failed in a leaf gate with a model fallback ("No API key found for openai-codex") and with a
// nested fixture leaf reporting status "missing", while passing standalone.
//
// The one exception is the suite-lock handshake: a suite that launches a campaign must recognise the
// lock its ancestor holds, or it queues behind itself for half an hour.

export const LOCK_KEYS = /^TF_MVP_TEST_LOCK(_OWNER|_WAIT_MS)?$/;
export const LEAF_PREFIXES = /^(TF_MVP_|TASKFLOW_|PI_TASKFLOW_)/;

/** @returns {Record<string,string>} a new env with leaf/runner variables removed and the lock kept */
export function suiteEnv(base = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(base)) {
    if (LOCK_KEYS.test(key)) { out[key] = value; continue; }
    if (LEAF_PREFIXES.test(key)) continue;
    out[key] = value;
  }
  return out;
}

/** Keys `suiteEnv` removed — used by tests and by diagnostics. */
export function strippedKeys(base = process.env) {
  return Object.keys(base).filter((key) => !LOCK_KEYS.test(key) && LEAF_PREFIXES.test(key));
}
