// skill-dependency-gate.test.mjs — contract tests for the br-dependency gate in
// skills/agile-solve/SKILL.md (pi-agile-bzb.4, NO LLM).
// Run: node --test tests/skill-dependency-gate.test.mjs
// Pins: a schema->use->test chain requires explicit br dependencies; the pre-start
// check names leafIds/S1..Sn and the `missing-br-dependencies` diagnostic; the
// worked example pins `br dep add` / `br show`; SKILL.md says `br`, never `bd`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "agile-solve", "SKILL.md"),
  "utf8",
);

test("br-dependency gate: a schema->use->test chain requires explicit br dependencies", () => {
  assert.match(SKILL, /явные\s+br-зависимости/);
  assert.match(SKILL, /схему или контракт/);
  assert.match(SKILL, /тестирует/);
});

test("pre-start check: leafIds order must match S1..Sn or launch is refused with missing-br-dependencies", () => {
  assert.ok(SKILL.includes('agile_run action="start"'), "the check is pinned to the agile_run start action");
  assert.match(SKILL, /leafIds/);
  assert.match(SKILL, /S1\.\.Sn/);
  assert.ok(SKILL.includes("missing-br-dependencies"), "the named diagnostic is missing-br-dependencies");
});

test("worked example pins the br dep add / br show commands", () => {
  for (const literal of [
    "br dep add <epic>.2 <epic>.1",
    "br dep add <epic>.3 <epic>.2",
    "br show <epic>.1",
    "br show <epic>.2",
    "br show <epic>.3",
  ]) {
    assert.ok(SKILL.includes(literal), "missing example command: " + literal);
  }
});

test("SKILL.md uses br, never bd (owner correction pinned)", () => {
  assert.ok(!/\bbd\b/.test(SKILL), "SKILL.md must use br, not bd");
});