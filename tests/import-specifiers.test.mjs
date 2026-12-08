// The import scanner behind the merge guard (br pi-agile-ic2.1).
//
// Two reviewers rejected the first two versions of this guard, both times correctly: one version
// ignored the merge result entirely, the next misread `/` and either invented a dangling import or
// swallowed a real one. A guard that is wrong in either direction is worse than none, so the rule is
// pinned by examples (each one was a real failure) and by a property that outlives the examples.

import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { relativeImportSpecifiers, tokenize } from "../docs/plans/taskflow-pilot/mvp/scripts/lib/import-specifiers.mjs";

test("static, re-exported, required and dynamically imported relative specifiers are all found", () => {
  const source = [
    'import a from "./a.mjs";',
    'import { b } from "../up/b.mjs";',
    'import "./side-effect.mjs";',
    'export * from "./re-export.mjs";',
    'export { c } from "./reexport-named.mjs";',
    'const d = require("./required.cjs");',
    'const e = await import("./dynamic.mjs");',
    'import fs from "node:fs";',
    'import pkg from "@scope/pkg";',
  ].join("\n");
  assert.deepEqual(relativeImportSpecifiers(source), [
    "./a.mjs", "../up/b.mjs", "./side-effect.mjs", "./re-export.mjs", "./reexport-named.mjs",
    "./required.cjs", "./dynamic.mjs",
  ]);
});

test("import-like text in comments, strings and templates is not code", () => {
  const source = [
    '// import a from "./comment.mjs"',
    '/* require("./block.mjs") */',
    'const s = "import b from \\"./string.mjs\\"";',
    'const t = `import c from "./template.mjs"`;',
    'const u = `${1 + 2}`;',
  ].join("\n");
  assert.deepEqual(relativeImportSpecifiers(source), []);
});

test("a real import inside a template expression is code, and is found", () => {
  const source = 'const value = `${await import("./in-expression.mjs")}`;';
  assert.deepEqual(relativeImportSpecifiers(source), ["./in-expression.mjs"]);
});

test("division and regex literals are told apart — the case two reviews blocked on", () => {
  // `/` after a value is division; after an operator, `(`, `,` or a keyword it opens a regex.
  const cases = [
    ["const x = left / /import '\\.\\/missing.mjs'/;", []],
    ["const q = 4 / 2; const re = /\\.\\/missing\\.mjs/;", []],
    ["const t = `a` / 2; import a from './real.mjs';", ["./real.mjs"]],
    ["const n = 1 / 2 / 3; import c from './c.mjs';", ["./c.mjs"]],
    ["const arr = [a][0] / 2; import e from './e.mjs';", ["./e.mjs"]],
    ["if (a) /import 'x'/.test(b); import f from './f.mjs';", ["./f.mjs"]],
    ["const g = { from: './object.mjs' }; import h from './h.mjs';", ["./h.mjs"]],
    ["x = y.length / 2; import i from './i.mjs';", ["./i.mjs"]],
    ["const j = obj.method('./not-an-import.mjs');", []],
  ];
  for (const [source, expected] of cases) {
    assert.deepEqual(relativeImportSpecifiers(source), expected, source);
  }
});

test("a malformed regex does not swallow the rest of the file", () => {
  const source = "const re = /unterminated\nimport z from './after.mjs';";
  assert.deepEqual(relativeImportSpecifiers(source), ["./after.mjs"]);
});

test("property: a real import is always found wherever it is placed, decoys aside", () => {
  const decoy = fc.oneof(
    fc.constant('const s = "import x from \'./decoy.mjs\'";'),
    fc.constant("// import x from './decoy.mjs'"),
    fc.constant("/* import x from './decoy.mjs' */"),
    fc.constant("const t = `import x from './decoy.mjs'`;"),
    fc.constant("const re = /\\.\\/decoy\\.mjs/;"),
    fc.constant("const half = total / 2;"),
    fc.constant("const lit = `tpl` / 2;"),
    fc.constant("const obj = { from: './decoy.mjs' };"),
  );
  const name = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
  fc.assert(fc.property(fc.array(decoy, { maxLength: 6 }), name, fc.nat(7), (before, base, at) => {
    const specifier = `./${base}.mjs`;
    const real = `import value from "${specifier}";`;
    const lines = [...before];
    lines.splice(at % (lines.length + 1), 0, real);
    assert.deepEqual(relativeImportSpecifiers(lines.join("\n")), [specifier]);
  }), { numRuns: 200 });
});

test("property: nothing inside a string, comment, template or regex is ever reported", () => {
  const payload = fc.stringMatching(/^[a-z][a-z0-9./-]{0,10}$/);
  fc.assert(fc.property(payload, (specifier) => {
    const path = `./${specifier}`;
    const wrappers = [
      `const s = "${`import a from '${path}'`}";`,
      `// import a from '${path}'`,
      `/* require('${path}') */`,
      "const t = `" + `import a from '${path}'` + "`;",
      `const re = /import a from '${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'/;`,
    ];
    for (const source of wrappers) {
      assert.deepEqual(relativeImportSpecifiers(source), [], source);
    }
  }), { numRuns: 100 });
});

test("tokens keep strings whole even with escaped quotes and CRLF", () => {
  const tokens = tokenize('const a = "x\\"y";\r\nconst b = 1;');
  assert.deepEqual(tokens.filter((token) => token.type === "string").map((token) => token.value), ['x"y']);
  assert.deepEqual(tokens.filter((token) => token.type === "ident").map((token) => token.value), ["const", "a", "const", "b"], "CRLF does not glue identifiers");
});

test("a regex after a control-statement condition is a regex, not a division", () => {
  // A reviewer's counterexample chain: `)` of a call ends a value (division), `)` of `if (…)` does not.
  assert.deepEqual(relativeImportSpecifiers("if (condition) /import '\.\/missing.mjs'/;"), []);
  assert.deepEqual(relativeImportSpecifiers("while (x) /import 'a'/.test(y); import z from './z.mjs';"), ["./z.mjs"]);
  assert.deepEqual(relativeImportSpecifiers("const ratio = scale(x) / 2; import w from './w.mjs';"), ["./w.mjs"]);
});
