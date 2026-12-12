// The Pi CLI entry lookup (br pi-agile-tn2) and the live model registry check (br pi-agile-djc).
//
// Both modules exist because a campaign used to discover these conditions too late: leaves died with
// "Unable to resolve the Pi CLI JavaScript entry on Windows" and reviews died with "Model ... not
// found" after every work phase. The rules are pure, so they are tested with injected probes instead
// of a real CLI.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolvePiEntry } from "../extensions/pi-agile/pi-entry.ts";
import { checkModels, describeModelProblem, parseModelIds, selectAvailableModels } from "../extensions/pi-agile/model-check.ts";

const entryPath = "C:/npm/node_modules/@earendil-works/pi-coding-agent/dist/cli.js";
const alwaysExists = () => true;
const nothingExists = () => false;

test("an entry the operator already set is respected, never overridden", () => {
  for (const key of ["PI_TASKFLOW_PI_ENTRY", "PI_TASKFLOW_PI_BIN"]) {
    const result = resolvePiEntry({ env: { [key]: "C:/custom/pi.js" }, exists: alwaysExists, platform: "win32" });
    assert.equal(result.source, "already-set");
    assert.equal(result.entry, undefined, "nothing to publish");
  }
});

test("the running Pi process is its own best answer", () => {
  const result = resolvePiEntry({
    env: {}, argv: ["node.exe", entryPath, "--flag"], exists: alwaysExists, platform: "win32",
  });
  assert.equal(result.source, "argv");
  assert.equal(result.entry, path.resolve(entryPath), "the entry is published as an absolute path");
});

test("a bare test runner file is not mistaken for the Pi entry", () => {
  const result = resolvePiEntry({
    env: {}, argv: ["node.exe", "D:/repo/tests/launch-via-host.test.mjs"], execPath: "C:/node/node.exe",
    platform: "linux", exists: (file) => file.endsWith(".test.mjs"),
  });
  assert.equal(result.source, "unresolved");
  assert.equal(result.entry, undefined);
});

test("the installed package next to node is used when argv cannot answer", () => {
  const execPath = "C:/Program Files/nodejs/node.exe";
  const expected = "C:\\Program Files\\nodejs\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js";
  const result = resolvePiEntry({
    env: {}, argv: ["node.exe", "some-bundle.mjs"], execPath, platform: "win32",
    exists: (file) => file === expected,
  });
  assert.equal(result.source, "installed-package");
  assert.equal(result.entry, expected);
});

test("an unresolved entry on win32 is a launch problem with the exact fix in the message", () => {
  const result = resolvePiEntry({ env: {}, argv: ["node.exe", "x.mjs"], execPath: "C:/node/node.exe", exists: nothingExists, platform: "win32" });
  assert.equal(result.source, "unresolved");
  assert.equal(result.required, true);
  assert.match(result.problem ?? "", /PI_TASKFLOW_PI_ENTRY/);
  assert.match(result.problem ?? "", /pi-coding-agent\/dist\/cli\.js/);
});

test("on a platform where the shim works, a missing entry is not fatal", () => {
  const result = resolvePiEntry({ env: {}, argv: ["node", "x.mjs"], exists: nothingExists, platform: "linux" });
  assert.equal(result.required, false, "POSIX detached runs can still spawn pi");
});

test("model ids are read from a listing whatever its column layout", () => {
  const listed = `
Model                     Context   Cost
openai-codex/gpt-6-luna   400k      $$$
zcode/glm-5.4             200k      $
opencode-go/deepseek-v4.1-flash:xhigh  128k  $
  `;
  assert.deepEqual(parseModelIds(listed), ["openai-codex/gpt-6-luna", "opencode-go/deepseek-v4.1-flash:xhigh", "zcode/glm-5.4"]);
  // The CLI's real table puts provider and model in separate columns.
  const table = [
    "provider     model              context  max_out  reasoning",
    "openai-codex  gpt-6-luna        272K     128K     yes",
    "zcode         glm-5.4           200K     64K      yes",
  ].join("\n");
  assert.deepEqual(parseModelIds(table), ["openai-codex/gpt-6-luna", "zcode/glm-5.4"]);
  assert.deepEqual(parseModelIds(""), []);
  assert.deepEqual(parseModelIds("--flag  not-a-model"), [], "flags and bare words are not ids");
});

test("a fallback list degrades in order and names what is gone", () => {
  const available = ["openai-codex/gpt-6-luna", "openai-codex/gpt-5.6-luna"];
  const picked = selectAvailableModels(["zcode/glm-5.3-flash", "openai-codex/gpt-6-luna"], available);
  assert.deepEqual(picked.usable, ["openai-codex/gpt-6-luna"]);
  assert.deepEqual(picked.missing, ["zcode/glm-5.3-flash"]);

  const onlyBare = selectAvailableModels(["gpt-6-luna"], ["openai-codex/gpt-6-luna"]);
  assert.deepEqual(onlyBare.usable, ["gpt-6-luna"], "a bare name matches when the listing is single-provider");
});

test("a thinking suffix on a known model resolves and is passed through unchanged", () => {
  const picked = selectAvailableModels(["vllm-router/qwen4-35b-a3b:xhigh"], ["vllm-router/qwen4-35b-a3b"]);
  assert.deepEqual(picked.usable, ["vllm-router/qwen4-35b-a3b:xhigh"],
    "the :thinking suffix is stripped for the registry match but kept in the result so pi --model still gets it");
  assert.deepEqual(picked.missing, []);
});

test("an unknown model fails the check with the offending id and suggestions", () => {
  const result = checkModels(["zcode/glm-5.3-flash"], { list: () => "openai-codex/gpt-6-luna\nzcode/glm-5.4" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["zcode/glm-5.3-flash"]);
  const problem = describeModelProblem(result, "reviewer");
  assert.match(problem ?? "", /reviewer model not in the live registry: zcode\/glm-5\.3-flash/);
  assert.match(problem ?? "", /openai-codex\/gpt-6-luna/, "the message shows what does resolve");
});

test("an unreadable registry never blocks a launch on its own", () => {
  for (const probe of [{ list: () => { throw new Error("cannot spawn"); } }, { list: () => "" }]) {
    const result = checkModels(["zcode/glm-5.4"], probe);
    assert.equal(result.ok, true, "the check is a guard, not a gate we cannot satisfy");
    assert.equal(result.unavailable, true);
    assert.ok(result.reason);
  }
  assert.equal(checkModels([], { list: () => { throw new Error("never called"); } }).ok, true);
});
