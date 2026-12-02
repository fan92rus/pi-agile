// Static import specifiers of a JS/TS source file, as the merge guard needs them.
//
// The guard's question is narrow: "which relative files does this file require at load time, so a
// merge cannot commit an import that points at nothing". Answering it with a regex produced a guard
// that both missed real imports (a template literal followed by `/ 2` swallowed the rest of the file)
// and invented ones (the text of a regex literal read as code). Since a merge is the last place a
// broken import can be stopped, the scanner must be right rather than quick.
//
// The only genuinely hard part of JS lexing is `/`: it starts a regex or ends a division depending on
// the previous significant token. The rule below is the standard one: a regex may start where a value
// cannot be produced (start of input, after an operator, after a keyword like `return`, after `{` of a
// block), and `/` is division after a value (identifier, number, string, template, regex, `)`, `]`,
// `}` of an object literal, `++`, `--`).

const KEYWORDS_BEFORE_REGEX = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw",
  "case", "do", "else", "yield", "await",
]);

/** Tokens that may not be followed by a regex: `/` after them is division. */
const VALUE_KEYWORDS = new Set(["this", "super", "true", "false", "null", "undefined"]);

const PUNCT_BEFORE_REGEX = new Set([
  "(", "[", "{", ",", ";", ":", "?", "!", "&", "|", "^", "~", "*", "/", "%", "+", "-",
  "<", ">", "=", "==", "===", "!=", "!==", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
  "&&", "||", "??", "=>", "...", "**",
]);

const isIdentStart = (ch) => /[A-Za-z_$\u0080-\uffff]/.test(ch ?? "");
const isIdentPart = (ch) => /[A-Za-z0-9_$\u0080-\uffff]/.test(ch ?? "");
const isDigit = (ch) => /[0-9]/.test(ch ?? "");

/** Body of `${ … }` starting at `start` (just past `${`), with string/template/regex/comment aware
 *  brace counting. Returns the body text and the index just past the closing `}`. */
function readBalancedExpression(text, start) {
  let depth = 1;
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === "'" || ch === '"') {
      i++;
      while (i < text.length && text[i] !== ch) { if (text[i] === "\\") i++; i++; }
      i++;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < text.length && text[i] !== "`") {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === "$" && text[i + 1] === "{") { i = readBalancedExpression(text, i + 2).end; continue; }
        i++;
      }
      i++;
      continue;
    }
    if (ch === "{") { depth++; i++; continue; }
    if (ch === "}") { depth--; i++; if (depth === 0) return { body: text.slice(start, i - 1), end: i }; continue; }
    i++;
  }
  return { body: text.slice(start), end: text.length };
}

/**
 * Split JS/TS source into tokens. Only the distinctions the scanner needs are kept:
 * identifiers (with their text), strings (with their decoded value), regex/template/number/comment
 * as opaque operands, and punctuation (with its text).
 * @returns {Array<{type: "ident"|"string"|"regex"|"template"|"number"|"punct", value: string}>}
 */
export function tokenize(source) {
  const tokens = [];
  const text = String(source);
  // Brace context: true when the `{` opened a block (regex may follow `}`), false for an object literal.
  const braces = [];
  const parens = [];
  const CONTROL = new Set(["if", "while", "for", "with", "switch", "catch"]);
  let i = 0;
  const push = (type, value) => tokens.push({ type, value });
  const last = () => tokens.at(-1);
  const regexAllowed = () => {
    const previous = last();
    if (!previous) return true;
    if (previous.type === "punct") {
      // `)` of an `if`/`while`/`for` condition opens a statement, so `/` there starts a regex;
      // `)` of a call or of a grouped expression ends a value, so `/` is division.
      if (previous.value === ")") return previous.controlClose === true;
      return PUNCT_BEFORE_REGEX.has(previous.value) || previous.value === "}";
    }
    if (previous.type === "ident") return KEYWORDS_BEFORE_REGEX.has(previous.value);
    return false; // string/number/template/regex end a value
  };
  const braceOpensBlock = () => {
    const previous = last();
    if (!previous) return true;
    if (previous.type !== "punct") return previous.type === "ident"; // `else {`, `try {`, `do {`
    return !["=", "(", "[", ",", ":", "=>", "?", "return"].includes(previous.value);
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") { i = text.indexOf("\n", i + 2); if (i < 0) break; continue; }
    if (ch === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); i = end < 0 ? text.length : end + 2; continue; }
    if (/\s/.test(ch)) { i++; continue; }

    if (ch === '"' || ch === "'") {
      let value = ""; i++;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === "\\" && i + 1 < text.length) { value += text[i + 1]; i += 2; }
        else if (text[i] === "\n") break;
        else value += text[i++];
      }
      if (text[i] === ch) i++;
      push("string", value);
      continue;
    }

    if (ch === "`") {
      // A template literal is an operand, but `${...}` inside it is ordinary code: a dynamic import there
      // in an interpolation is a real import and must be seen. Nested braces and nested templates are
      // followed with a depth counter, not a regex.
      i++;
      while (i < text.length && text[i] !== "`") {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === "$" && text[i + 1] === "{") {
          const inner = readBalancedExpression(text, i + 2);
          const nested = tokenize(inner.body);
          for (const token of nested) tokens.push(token);
          i = inner.end;
          continue;
        }
        i++;
      }
      if (text[i] === "`") i++;
      push("template", "`");
      continue;
    }

    if (ch === "/" && regexAllowed()) {
      i++; let inClass = false;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === "[") { inClass = true; i++; continue; }
        if (text[i] === "]") { inClass = false; i++; continue; }
        if (text[i] === "/" && !inClass) { i++; break; }
        if (text[i] === "\n") break; // malformed regex: stop at the line end rather than eat the file
        i++;
      }
      while (/[a-z]/i.test(text[i] ?? "")) i++; // flags
      push("regex", "/");
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(text[i + 1]))) {
      const start = i++;
      while (/[0-9a-fA-FxXoObBeE._]/.test(text[i] ?? "")) i++;
      push("number", text.slice(start, i));
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i++;
      while (isIdentPart(text[i])) i++;
      push("ident", text.slice(start, i));
      continue;
    }

    if (ch === "{") { braces.push(braceOpensBlock() ? "block" : "object"); push("punct", "{"); i++; continue; }
    if (ch === "}") {
      const kind = braces.pop() ?? "block";
      push("punct", kind === "object" ? "}" : "}")
      ;(tokens.at(-1)).objectBrace = kind === "object";
      i++;
      continue;
    }

    if (ch === "(") { parens.push(last()?.type === "ident" && CONTROL.has(last().value)); push("punct", "("); i++; continue; }
    if (ch === ")") {
      const controlClose = parens.pop() === true;
      push("punct", ")");
      if (controlClose) tokens.at(-1).controlClose = true;
      i++;
      continue;
    }
    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    if (three === "...") { push("punct", "..."); i += 3; continue; }
    if (["===", "!==", "**=", "&&=", "||=", "??="].includes(three.slice(0, 3)) && three.length === 3) {
      // handled by the two-token cases below; keep it simple and fall through
    }
    if (["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "**", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "++", "--", "<<", ">>"].includes(two)) {
      push("punct", two); i += 2; continue;
    }
    push("punct", ch); i++;
  }
  return tokens;
}

/**
 * Relative specifiers this file imports at load time: static `import`/`export … from`, and
 * `require("…")` / `import("…")` with a string literal. Anything inside a comment, string, template
 * or regex literal is never seen — that is the whole point of tokenizing.
 * @returns {string[]} unique specifiers starting with `./` or `../`, in source order
 */
export function relativeImportSpecifiers(source) {
  const tokens = tokenize(source);
  const found = [];
  const isStatementEnd = (token) => token?.type === "punct" && token.value === ";";
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== "ident") continue;
    const previous = tokens[index - 1];
    const afterDot = previous?.type === "punct" && (previous.value === "." || previous.value === "?.");
    if (afterDot) continue;

    if (token.value === "require" || token.value === "import") {
      if (tokens[index + 1]?.value === "(" && tokens[index + 2]?.type === "string") {
        found.push(tokens[index + 2].value);
        continue;
      }
      if (token.value === "import" && tokens[index + 1]?.type === "string") {
        found.push(tokens[index + 1].value); // side-effect form: a bare string after the keyword
        continue;
      }
      if (token.value === "require") continue;
    }
    if (token.value !== "import" && token.value !== "export") continue;

    // `import … from "x"` / `export … from "x"`: scan to the statement end, and stop at the next
    // statement's keyword so a malformed clause cannot borrow a later `from`.
    for (let next = index + 1; next < tokens.length; next++) {
      const candidate = tokens[next];
      if (isStatementEnd(candidate)) break;
      if (candidate.type === "ident" && (candidate.value === "import" || candidate.value === "export")) break;
      if (candidate.type === "ident" && candidate.value === "from" && tokens[next + 1]?.type === "string") {
        found.push(tokens[next + 1].value);
        break;
      }
    }
  }
  return [...new Set(found.filter((specifier) => specifier.startsWith("./") || specifier.startsWith("../")))];
}
