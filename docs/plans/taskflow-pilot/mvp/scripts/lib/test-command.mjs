// One parser for a test command string.
//
// Three copies existed (gates.mjs, merge.mjs, campaign/integration.mjs) with three different regexes
// and different handling of quotes, so `npm run "test:unit"` could be split three ways and only one
// of them was right. The pipeline stores commands as strings in br/config, so the parser is the
// boundary: it must be total, explain itself, and never silently drop a token.

import { existsSync } from 'node:fs';

/**
 * @param {string} command
 * @returns {{executable: string, args: string[], useShell: boolean}}
 */
export function parseCommand(command) {
  const text = String(command ?? '').trim();
  if (!text) throw new Error('testCommand is empty');
  const tokens = [];
  let current = '';
  let quote = null;
  let started = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      // Backslash is NOT an escape: on Windows a quoted test command routinely carries paths like
      // "C:\\a\\b\\test.mjs", and eating the separator would silently point the suite at another file.
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote) throw new Error(`testCommand has an unterminated ${quote} quote`);
  if (started) tokens.push(current);
  if (!tokens.length) throw new Error('testCommand is empty');
  const [executable, ...args] = tokens;
  // On Windows these package-manager CLIs are .cmd shims on PATH: Node cannot spawn a bare name
  // without a shell (spawnSync ENOENT), so resolve to <name>.cmd and run through cmd.exe. Covers the
  // `pnpm run test && pnpm run typecheck` form — the shell also interprets the `&&` separator.
  const SHIMS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'corepack']);
  const base = executable.replace(/\.cmd$/i, '');
  let resolved = process.platform === 'win32' && SHIMS.has(base.toLowerCase()) ? `${base}.cmd` : executable;
  // Bare `bash` on Windows resolves to System32\bash.exe (the WSL launcher) which dies with
  // "WSL2: не удаётся присоединиться" — pin the Git Bash binary instead when it exists.
  if (!/[\\/]/.test(resolved) && process.platform === 'win32' && resolved.toLowerCase() === 'bash') {
    for (const candidate of ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe']) {
      if (existsSync(candidate)) { resolved = candidate; break; }
    }
  }
  // A chained command (`cargo test && cd web && npm test`) is ONE string but needs a shell:
  // without one the separators and `cd` land in argv (observed: cargo rejected argument 'cd').
  const hasChain = args.some((arg) => arg === '&&' || arg === ';' || arg === '|');
  const useShell = hasChain || (process.platform === 'win32' && resolved.toLowerCase().endsWith('.cmd'));
  // diff-audit-r8 R8-02: shell mode joins the command unquoted, so a pinned path with a space
  // ('C:/Program Files/Git/bin/bash.exe') breaks in cmd.exe — quote it for the shell.
  const finalExecutable = useShell && /[\s]/.test(resolved) ? `"${resolved}"` : resolved;
  // r8-F14 / r9-C5: shell mode joins command+args unquoted, so a quoted multi-word token used to be
  // regrouped by the shell ('npm run "test unit"' arrived as three args). Re-quote whitespace-carrying
  // tokens in shell mode only; non-shell spawns receive raw tokens exactly as before.
  const shellArgs = useShell ? args.map((arg) => (/[\s"]/.test(arg) ? `"${arg}"` : arg)) : args;
  return { executable: finalExecutable, args: shellArgs, useShell };
}
