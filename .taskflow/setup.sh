#!/usr/bin/env bash
# Repo dependency setup for pi-agile: node_modules from the committed lockfile.
set -euo pipefail
# The detached runner's PATH can resolve bare `npm` to a WSL stub; probe the real
# Windows npm first (runner-traps: absolute-path fallback).
NPM=""
for cand in "/c/Program Files/nodejs/npm" "/c/Program Files/nodejs/npm.cmd"; do
  if [ -f "$cand" ]; then NPM="$cand"; break; fi
done
if [ -z "$NPM" ]; then NPM="$(command -v npm.cmd || command -v npm)"; fi
echo "[setup] using $NPM"
"$NPM" install --no-audit --no-fund
echo "[setup] done"
