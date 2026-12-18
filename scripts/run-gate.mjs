#!/usr/bin/env node
// Per-iteration test gate wrapper (OpenSpec change change-based-test-gate).
//
// Resolves the change base, builds the change set (diff + porcelain + untracked), asks the
// selector library (tests/gate-select.mjs) for the selection intersected with the gate file set,
// and runs node --test over it. Fail-open to the full gate on selector infrastructure or an
// unresolvable base; empty selection skips the spawn and exits 0.
//
// Flags:
//   --dry-run   print the audit line (mode/reason/triggers/files/skip/select-wall) without spawning
//   --shadow    run the FULL gate with a TAP reporter, record failures outside the selection to
//               openspec/changes/change-based-test-gate/shadow.jsonl, exit with the full gate's code
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { select } from '../tests/gate-select.mjs';
import { gateFiles } from '../tests/blocks.mjs';
import { suiteEnv } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/suite-env.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHADOW_LOG = path.join(REPO, 'openspec/changes/change-based-test-gate/shadow.jsonl');
const CONCURRENCY = '6';

function git(args, cwd = REPO) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.error || r.status !== 0) return null;
  return r.stdout;
}

function resolveBase() {
  const candidates = [];
  if (process.env.TF_MVP_BASE_SHA) candidates.push({ sha: process.env.TF_MVP_BASE_SHA, how: 'TF_MVP_BASE_SHA' });
  const mergeRepo = process.env.TF_MVP_MERGE_REPO;
  if (mergeRepo && fs.existsSync(mergeRepo)) {
    const sha = git(['rev-parse', 'HEAD'], mergeRepo);
    if (sha) candidates.push({ sha: sha.trim(), how: 'TF_MVP_MERGE_REPO head' });
  }
  const mb = git(['merge-base', 'HEAD', 'origin/main']);
  if (mb) candidates.push({ sha: mb.trim(), how: 'merge-base origin/main' });
  // A sha that does not resolve to a commit in THIS repo's object DB is unresolvable, not empty:
  // skipping it silently would shrink the change set to porcelain-only and exit 0 with zero tests.
  for (const c of candidates) {
    if (git(['rev-parse', '--verify', `${c.sha}^{commit}`])) return c;
    if (c.how === 'TF_MVP_BASE_SHA') {
      console.log(`[run-gate] warning: TF_MVP_BASE_SHA=${c.sha} does not resolve to a commit; using fallback chain`);
    }
  }
  return null;
}

function changeSet(baseSha) {
  const out = new Set();
  const diff = git(['diff', '--name-only', baseSha]);
  if (diff === null) return null; // base does not resolve in this repo: caller must fail open
  for (const l of diff.split(/\r?\n/)) if (l.trim()) out.add(l.trim());
  const porcelain = git(['status', '--porcelain=v1', '-z', '-uall']);
  if (porcelain !== null) {
    const tokens = porcelain.split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.length < 3) continue;
      const xy = t.slice(0, 2);
      let name = t.slice(3);
      if (/^[RC]/.test(xy)) {
        // rename/copy -z carries two paths (order varies by git); add both so neither is missed
        const second = tokens[i + 1];
        i += 1;
        if (second) out.add(second);
        if (name) out.add(name);
        continue;
      }
      if (name) out.add(name);
    }
  }
  const untracked = git(['ls-files', '--others', '--exclude-standard']);
  if (untracked) for (const l of untracked.split(/\r?\n/)) if (l.trim()) out.add(l.trim());
  return [...out];
}

export function tapFailures(tap) {
  const fails = new Set();
  const lines = tap.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^not ok \d+ - /.test(lines[i])) continue;
    for (let j = i; j < Math.min(i + 12, lines.length); j++) {
      const m = lines[j].match(/location: '([^']+)'/);
      if (m) {
        const fm = m[1].replace(/\\/g, '/').replace(/:\d+:\d+$/, '').replace(/\/{2,}/g, '/')
          .match(/(tests\/[^:'\\]+\.test\.mjs)/);
        if (fm) fails.add(fm[1]);
        break;
      }
    }
  }
  return fails;
}

function runGate(files) {
  return spawnSync(process.execPath, ['--test', `--test-concurrency=${CONCURRENCY}`, ...files], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, env: suiteEnv(),
  });
}

function reportFailure(r) {
  const logPath = path.join(os.tmpdir(), `run-gate-${Date.now()}.log`);
  fs.writeFileSync(logPath, (r.stdout || '') + '\n--- stderr ---\n' + (r.stderr || ''));
  const notOk = (r.stdout || '').split('\n').filter((l) => /^not ok \d+ - /.test(l));
  if (notOk.length) console.log(notOk.slice(0, 40).join('\n'));
  console.log(`[run-gate] full child output: ${logPath}`);
}

function main() {
if (process.argv.includes('--end-gate')) {
  // Campaign-end blocking gate (owner decision 2026-12-18, option d): opt-in via TF_MVP_END_GATE=1.
  // Off by default: skip with an explicit line. On: full gate file set on the merged tree.
  if (process.env.TF_MVP_END_GATE !== '1') {
    console.log('[run-gate] mode=skip reason=campaign-end-gate disabled (TF_MVP_END_GATE unset)');
    process.exit(0);
  }
  const dry = process.argv.includes('--dry-run');
  console.log('[run-gate] mode=full reason=campaign-end-gate' + (dry ? ' (dry-run: no spawn)' : ''));
  if (dry) process.exit(0);
  const re = runGate(gateFiles());
  if (re.status !== 0) reportFailure(re);
  process.exit(re.status ?? 1);
}
const dryRun = process.argv.includes('--dry-run');
const shadow = process.argv.includes('--shadow');

const t0 = Date.now();
const base = resolveBase();
if (!base) {
  console.log('[run-gate] mode=full reason=base-unresolvable');
  const r = runGate(gateFiles());
  if (r.status !== 0) reportFailure(r);
  process.exit(r.status ?? 1);
}
const changed = changeSet(base.sha);
if (changed === null) {
  console.log('[run-gate] mode=full reason=base-unresolvable');
  const r0 = runGate(gateFiles());
  if (r0.status !== 0) reportFailure(r0);
  process.exit(r0.status ?? 1);
}
let sel;
try {
  sel = select(changed);
} catch (err) {
  // A selector crash (e.g. a scan dir missing on an old tree) is infrastructure failure: fail open.
  console.log('[run-gate] mode=full reason=selector-crash: ' + (err && err.message));
  const rc = runGate(gateFiles());
  if (rc.status !== 0) reportFailure(rc);
  process.exit(rc.status ?? 1);
}
const selectMs = Date.now() - t0;
const files = sel.mode === 'full' ? gateFiles() : sel.tests;
const skipped = sel.mode === 'full' ? 0 : gateFiles().length - files.length;
const audit = `[run-gate] mode=${sel.mode} reason=${sel.reason} base=${base.how}@${base.sha.slice(0, 7)} triggers=${changed.length} files=${files.length} skip=${skipped} select=${selectMs}ms`;

if (dryRun) {
  console.log(audit);
  process.exit(0);
}

if (shadow) {
  const run = spawnSync(process.execPath, ['--test', `--test-concurrency=${CONCURRENCY}`, '--test-reporter=tap', ...gateFiles()], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: suiteEnv(), timeout: 900000,
  });
  const fails = [...tapFailures(run.stdout || '')];
  const misses = sel.mode === 'full' ? [] : fails.filter((f) => !files.includes(f));
  const record = {
    ts: new Date().toISOString(), base: `${base.how}@${base.sha.slice(0, 7)}`, triggers: changed,
    mode: sel.mode, selection: files.length, failures: fails.length, misses,
  };
  fs.appendFileSync(SHADOW_LOG, JSON.stringify(record) + '\n');
  console.log(audit + ` shadow misses=${misses.length} -> shadow.jsonl`);
  process.exit(run.status ?? 1);
}

console.log(audit);
if (!files.length) process.exit(0);
const r = runGate(files);
if (r.status !== 0) {
  reportFailure(r);
} else if (r.stdout) {
  process.stdout.write(r.stdout.slice(-4000));
}
process.exit(r.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();