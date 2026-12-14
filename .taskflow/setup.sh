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
echo "[setup] node install via $NPM_CLI"
"$NODE" "$NPM_CLI" install --no-audit --no-fund
echo "[setup] done"
