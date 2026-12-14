#!/usr/bin/env bash
# Repo dependency setup for pi-agile: node_modules from the committed lockfile.
set -euo pipefail
echo "[setup] npm install (lockfile-driven, global cache reused)"
npm install --no-audit --no-fund
echo "[setup] done"
