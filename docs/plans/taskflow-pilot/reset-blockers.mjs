import { rmSync } from "node:fs";
import path from "node:path";

const raw = process.argv[2];
if (!raw) {
  console.error("USAGE: node reset-blockers.mjs <absolute .pi/agile-focus-blockers/<issue> dir>");
  process.exit(2);
}

const resolved = path.resolve(raw);
const parts = resolved.split(/[\\/]+/);
const marker = parts.lastIndexOf("agile-focus-blockers");
const issue = marker >= 0 ? parts[marker + 1] : undefined;

if (
  marker < 1 ||
  parts[marker - 1] !== ".pi" ||
  !issue ||
  issue === "." ||
  issue === ".." ||
  marker + 2 !== parts.length
) {
  console.error(`REFUSED ${resolved}: expected <repo>/.pi/agile-focus-blockers/<issue>`);
  process.exit(2);
}

rmSync(resolved, { recursive: true, force: true });
console.log(`BLOCKERS_RESET ${resolved}`);
