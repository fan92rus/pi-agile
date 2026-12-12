// Run a test command, capturing its full output to a log file. Green (exit 0) deletes the log;
// red keeps it and prints the failing lines plus the log path. Windows: runs via cmd /c so npm
// scripts resolve. Usage: node scripts/test-run.mjs <command...>
import { spawnSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const cmd = process.argv.slice(2).join(" ");
if (!cmd.trim()) { console.error("usage: test-run.mjs <command>"); process.exit(2); }
const log = path.join(tmpdir(), `piagile-test-${Date.now()}-${process.pid}.log`);
const r = spawnSync("cmd", ["/c", cmd], { encoding: "utf8", shell: false, windowsHide: true });
const out = (r.stdout || "") + (r.stderr || "");
writeFileSync(log, out, "utf8");
const code = r.status ?? 1;
if (code === 0) {
  try { unlinkSync(log); } catch { /* already gone */ }
  console.log(`TESTS GREEN (exit 0). Log cleaned: ${log}`);
} else {
  console.log(`TESTS RED (exit ${code}). Log kept: ${log}`);
  const lines = out.split(/\r?\n/);
  const fails = lines.filter((l) => /^not ok|^# fail|^# cancelled/.test(l));
  console.log(fails.slice(0, 60).join("\n") || "(no 'not ok' lines — see the log for the failure)");
}
process.exit(code);