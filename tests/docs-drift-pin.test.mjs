// docs-drift-pin.test.mjs — r9-A1 docs-drift pin: every tool-schema argument name registered in
// extensions/pi-agile/index.ts must be mentioned, whole-word and case-sensitive, in
// docs/CAMPAIGN.md and in skills/agile-solve/SKILL.md (whole file, rule block included — the
// rule-block slice alone misses 22 of 26 names, measured at plan time). Extraction is
// source-text parsing: a runtime import is infeasible because @sinclair/typebox does not
// resolve from this repo's node_modules. Source-text schema-pin precedents:
// tests/agile-campaigns.test.mjs:116 and tests/single-task-run.test.mjs:123.
// Run: node --test tests/docs-drift-pin.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const sourcePath = path.join(repoRoot, "extensions", "pi-agile", "index.ts");
const docTargets = [
  { label: "docs/CAMPAIGN.md", text: readFileSync(path.join(repoRoot, "docs", "CAMPAIGN.md"), "utf8") },
  { label: "skills/agile-solve/SKILL.md", text: readFileSync(path.join(repoRoot, "skills", "agile-solve", "SKILL.md"), "utf8") },
];

// maskLiterals blanks the contents of comments, string literals and template literals, keeping
// length and newlines so offsets stay aligned with the raw source. Template interpolations keep
// brace balance: `${` and its matching `}` are blanked together with the interpolation body, so
// the brace matcher never sees a template-internal brace pair.
function maskLiterals(src) {
  const out = src.split("");
  const blank = (i) => { if (i >= 0 && i < src.length && out[i] !== "\n") out[i] = " "; };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") { blank(i); i++; }
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      for (; i < stop; i++) blank(i);
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      blank(i); i++;
      while (i < n && src[i] !== c) {
        if (src[i] === "\\") { blank(i); blank(i + 1); i += 2; continue; }
        blank(i); i++;
      }
      if (i < n) { blank(i); i++; }
      continue;
    }
    if (c === "`") {
      blank(i); i++;
      let interpDepth = 0; // > 0 while inside a ${...} interpolation
      while (i < n) {
        if (src[i] === "\\") { blank(i); blank(i + 1); i += 2; continue; }
        if (interpDepth === 0 && src[i] === "`") { blank(i); i++; break; }
        if (src[i] === "$" && src[i + 1] === "{") { blank(i); blank(i + 1); i += 2; interpDepth++; continue; }
        if (interpDepth > 0 && src[i] === "{") { interpDepth++; blank(i); i++; continue; }
        if (interpDepth > 0 && src[i] === "}") {
          interpDepth--;
          blank(i); i++;
          continue;
        }
        blank(i); i++;
      }
      continue;
    }
    i++;
  }
  return out.join("");
}

// objectKeys walks the masked text from an object literal's opening brace and collects the
// depth-0 keys (identifier followed by a colon). Limitation: a ternary or an inline object
// literal inside a depth-0 value would read as a key; the registered schemas are flat
// Type.Object shapes whose values are Type.* constructor calls, so the flat rule is exact here.
function objectKeys(masked, openIndex) {
  let depth = 0;
  let end = masked.length;
  for (let i = openIndex; i < masked.length; i++) {
    if (masked[i] === "{") depth++;
    else if (masked[i] === "}") { depth--; if (depth === 0) { end = i; break; } }
  }
  const keys = [];
  let inner = 0;
  for (let i = openIndex + 1; i < end; i++) {
    const ch = masked[i];
    if (ch === "{") { inner++; continue; }
    if (ch === "}") { inner--; continue; }
    if (inner !== 0 || !/[A-Za-z_$]/.test(ch)) continue;
    let j = i;
    while (j < end && /[A-Za-z0-9_$]/.test(masked[j])) j++;
    let k = j;
    while (k < end && /\s/.test(masked[k])) k++;
    if (masked[k] === ":" && masked[k + 1] !== ":") keys.push(masked.slice(i, j));
    i = j - 1;
  }
  return keys;
}

// extractToolArgs finds every pi.registerTool registration, reads its tool name and parses the
// depth-0 keys of its `parameters: Type.Object({...})` block. Registrations without that exact
// shape are skipped; the non-vacuity guard catches a wholly empty extraction.
export function extractToolArgs(src) {
  const masked = maskLiterals(src);
  const tools = [];
  const starts = [];
  const re = /registerTool\s*\(/g;
  let match;
  while ((match = re.exec(src)) !== null) starts.push(match.index);
  for (let r = 0; r < starts.length; r++) {
    const from = starts[r];
    const to = r + 1 < starts.length ? starts[r + 1] : src.length;
    const chunk = src.slice(from, to);
    const paramsMatch = /parameters\s*:\s*Type\.Object\s*\(\s*\{/.exec(chunk);
    if (!paramsMatch) continue;
    const nameMatch = /(?:^|[^A-Za-z0-9_$])name\s*:\s*"([^"]+)"/.exec(chunk.slice(0, paramsMatch.index));
    if (!nameMatch) continue;
    const openIndex = from + paramsMatch.index + paramsMatch[0].length - 1;
    tools.push({ tool: nameMatch[1], args: objectKeys(masked, openIndex) });
  }
  return tools;
}

const tools = extractToolArgs(readFileSync(sourcePath, "utf8"));
const argNames = [...new Set(tools.flatMap((entry) => entry.args))];

// Whole-word, case-sensitive mention: identifier-character boundaries on both sides, so
// `cwds` does not satisfy `cwd`, `workModelsX` does not satisfy `workModels`, and
// `repoCwd` does not satisfy `cwd` (spec Requirement 2).
const wholeWord = (name) =>
  new RegExp("(?<![A-Za-z0-9_$])" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z0-9_$])");

// Non-vacuity guard (spec Requirement 3): an empty extraction must fail the pin with an
// extraction-failure message instead of passing vacuously.
function assertNonVacuous(extracted) {
  assert.ok(extracted.length > 0,
    "extraction failure: no pi.registerTool schemas with Type.Object parameters found in extensions/pi-agile/index.ts");
  for (const entry of extracted) {
    assert.ok(entry.args.length > 0, `extraction failure: tool ${entry.tool} yielded zero argument names`);
  }
  const union = new Set(extracted.flatMap((entry) => entry.args));
  assert.ok(union.size > 0, "extraction failure: zero argument names extracted");
}

test("extraction is non-vacuous: tool schemas and argument names are found", () => {
  assertNonVacuous(tools);
});

test("empty extraction fails the pin instead of passing vacuously", () => {
  // The extractor reports an empty result for a source that registers no tools, and the same
  // guard the coverage tests use rejects that result — so a broken extraction reddens the pin.
  const empty = extractToolArgs("// no registrations here\n");
  assert.deepEqual(empty, []);
  assert.throws(() => assertNonVacuous(empty), /extraction failure/);
});

test("matcher semantics: whole-word and case-sensitive, substrings do not count", () => {
  assert.equal(wholeWord("cwd").test("the cwds directory"), false, "cwds must not satisfy cwd");
  assert.equal(wholeWord("cwd").test("use repoCwd as the base"), false, "repoCwd must not satisfy cwd");
  assert.equal(wholeWord("workModels").test("workModelsX"), false, "workModelsX must not satisfy workModels");
  assert.equal(wholeWord("action").test("Action"), false, "matching is case-sensitive");
  assert.equal(wholeWord("cwd").test("`cwd` and session cwd)"), true);
  assert.equal(wholeWord("timeoutMs").test("{ timeoutMs: 60000 }"), true);
});

for (const target of docTargets) {
  test(`${target.label} mentions every tool-schema argument name`, () => {
    assertNonVacuous(tools);
    const missing = argNames.filter((name) => !wholeWord(name).test(target.text));
    assert.deepEqual(
      missing,
      [],
      `${target.label}: ${missing.length} of ${argNames.length} schema argument names missing `
        + `(whole-word, case-sensitive): ${missing.join(", ")}`,
    );
  });
}