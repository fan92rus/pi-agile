// br CLI serialization flake (Relampa 2026-12-18, br pi-agile-xvbs): the launch-path br reads
// retry a bounded number of times on serialization errors and fail loudly on anything else.
import test from "node:test";
import assert from "node:assert/strict";

import { runBrWithRetry } from "../extensions/pi-agile/br.ts";

test("runBrWithRetry retries a serialization flake and then succeeds", async () => {
  let attempts = 0;
  const out = await runBrWithRetry(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error("br list --all --json failed: Error: failed to serialize JSON output");
    return "rows";
  }, ["list", "--all", "--json"], "/repo");
  assert.equal(out, "rows");
  assert.equal(attempts, 3, "two retries are enough for the observed flake");
});

test("runBrWithRetry fails loudly on the first attempt for a non-serialization error", async () => {
  let attempts = 0;
  await assert.rejects(
    runBrWithRetry(async () => {
      attempts += 1;
      throw new Error("br show X-1 failed: command not found");
    }, ["show", "X-1"], "/repo"),
    /command not found/,
  );
  assert.equal(attempts, 1, "an unrelated failure is not retried");
});

test("runBrWithRetry gives up after the retry budget", async () => {
  let attempts = 0;
  await assert.rejects(
    runBrWithRetry(async () => {
      attempts += 1;
      throw new Error("br list --all --json failed: Error: failed to serialize JSON output");
    }, ["list", "--all", "--json"], "/repo", 2),
    /serialize/,
  );
  assert.equal(attempts, 3);
});
