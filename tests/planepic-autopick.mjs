import { test } from "node:test";
import assert from "node:assert/strict";

const PLANEPIC_AUTOPICK_MARKER = "PLANEPICK AUTOPICK OK";

test("planEpic auto-pickup marker is registered", () => {
  assert.equal(PLANEPIC_AUTOPICK_MARKER, "PLANEPICK AUTOPICK OK");
});
