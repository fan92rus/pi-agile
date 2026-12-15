#!/usr/bin/env bash
# Repo dependency setup for pi-agile: node_modules from the committed lockfile.
set -euo pipefail
# The detached runner's PATH lacks Program Files/nodejs, so bare npm/node resolve to
# WSL stubs (runner-traps). Invoke node.exe + npm-cli.js by absolute path — no PATH at all.
NODE="/c/Program Files/nodejs/node.exe"
NPM_CLI="/c/Program Files/nodejs/node_modules/npm/bin/npm-cli.js"
if [ ! -f "$NODE" ] || [ ! -f "$NPM_CLI" ]; then
  echo "[setup] ERROR: node/npm-cli not found at $NODE / $NPM_CLI" >&2
  exit 1
fi
LOCK_HASH=$("$NODE" -e "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha256').update(f.readFileSync('package-lock.json')).digest('hex'))")
MARKER=node_modules/.pi-agile-setup.marker
# Resume path: the exact lockfile was already installed here (marker written by a previous run).
if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$LOCK_HASH" ]; then
  echo "[setup] node_modules already matches the lockfile (marker); skipping install"
  exit 0
fi
# Parallel campaigns share one base checkout. When its lockfile is byte-identical, reuse its
# tree through a junction instead of a full npm install: five concurrent installs otherwise
# serialize on the npm cache lock and blow the 600 s prepare cap (run mxouwlgs).
BASE="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
BASE="${BASE%/.git}"
if [ -e node_modules ] && "$NODE" -e "process.exit(require('fs').lstatSync('node_modules').isSymbolicLink()?0:1)" 2>/dev/null; then
  # Drop only the junction link; rmdir never follows into the target.
  cmd //c rmdir node_modules >/dev/null 2>&1 || true
fi
if [ -n "$BASE" ] && [ "$BASE" != "." ] && [ -d "$BASE/node_modules" ] && [ -f "$BASE/package-lock.json" ] && cmp -s package-lock.json "$BASE/package-lock.json"; then
  rm -rf node_modules
  cmd //c "mklink /J node_modules $(cygpath -w "$BASE/node_modules")" >/dev/null
  echo "$LOCK_HASH" > "$MARKER"
  echo "[setup] junctioned node_modules from $BASE; skipping install"
  exit 0
fi
echo "[setup] node install via $NPM_CLI"
"$NODE" "$NPM_CLI" install --prefer-offline --no-audit --no-fund
echo "$LOCK_HASH" > "$MARKER"
echo "[setup] done"