#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
  if (result.error) throw result.error;
  return result;
}
function git(cwd, args, check = true) {
  const result = run("git", args, { cwd });
  if (check && result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed (${result.status})`);
  return result;
}
// ISSUE-7: pi-subagents exports PI_SUBAGENT_CHILD / PI_SUBAGENT_DEPTH into every child, and a
// test inherited from a worker then goes red without a real regression. The gate command is
// sealed at its spawn (env copy, this process's env untouched). Limit: the agent's own pi-tools
// still see these variables - only the gate command is sealed.
const GATE_STRIPPED_ENV = ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_DEPTH"];
function gateEnv() {
  const env = { ...process.env };
  for (const key of GATE_STRIPPED_ENV) delete env[key];
  return env;
}
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected argument ${argv[i]}`);
    const key = argv[i].slice(2);
    if (key === "help") { opts.help = true; continue; }
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error(`missing value for --${key}`);
    opts[key] = argv[++i];
  }
  return opts;
}
function output(status, data) { process.stdout.write(JSON.stringify(data) + "\n"); process.exitCode = status; }

// Known flakes (--known-flakes REGEX): a red gate is retried only when EVERY failing test name
// matches. node --test prints TAP (pinned or older runtimes) and the spec reporter (node 24
// piped runs); both are parsed. TAP: a failing test is "not ok N - NAME" followed by a YAML
// block; a suite whose subtests failed carries failureType 'subtestsFailed' and is not a failing
// test itself. Spec: "✖/✔ NAME (duration)" result lines; a suite closes with a status line
// repeating its name at the header's indent (same intent: a suite result is not a test result),
// and the repeated entries under "✖ failing tests:" dedupe through the Set. FORCE_COLOR wraps
// the spec markers in SGR codes; escapes are stripped before matching.
const ANSI_RE = /\u001B\[[\u0030-\u003F]*[\u0020-\u002F]*[\u0040-\u007E]/g;
const SPEC_SUITE_HEADER_RE = /^(\s*)▶ (.*)$/;
// The duration is matched greedily at the line end, so a test name that itself ends in a
// parenthesized duration ("edge-name (5s)") keeps its suffix.
const SPEC_RESULT_RE = /^(\s*)([✖✔]) (.+) \(\d+(?:\.\d+)?(?:ms|s)\)$/;
export function failedTestNames(output) {
  const lines = output.replace(ANSI_RE, "").split(/\r?\n/);
  const names = [];
  const openSuites = new Map(); // open spec suites: name -> header indent
  lines.forEach((line, i) => {
    const header = SPEC_SUITE_HEADER_RE.exec(line);
    if (header) {
      const indent = header[1].length;
      for (const [name, level] of openSuites) if (level >= indent) openSuites.delete(name);
      openSuites.set(header[2], indent);
      return;
    }
    const spec = SPEC_RESULT_RE.exec(line);
    if (spec) {
      if (openSuites.get(spec[3]) === spec[1].length) { openSuites.delete(spec[3]); return; }
      if (spec[2] === "✖") names.push(spec[3]);
      return;
    }
    const m = /^(\s*)not ok \d+ - (.*)$/.exec(line);
    if (!m) return;
    const yamlEnd = `${m[1]}  ...`;
    let suiteFailure = false;
    for (let j = i + 1; j < lines.length && lines[j] !== yamlEnd && !/^\s*(not )?ok \d+ - /.test(lines[j]); j++) {
      if (lines[j].includes("failureType: 'subtestsFailed'")) suiteFailure = true;
    }
    if (!suiteFailure) names.push(m[2]);
  });
  return [...new Set(names)];
}
export function passedTestNames(output) {
  const lines = output.replace(ANSI_RE, "").split(/\r?\n/);
  const names = [];
  const openSuites = new Map();
  for (const line of lines) {
    const header = SPEC_SUITE_HEADER_RE.exec(line);
    if (header) {
      const indent = header[1].length;
      for (const [name, level] of openSuites) if (level >= indent) openSuites.delete(name);
      openSuites.set(header[2], indent);
      continue;
    }
    const spec = SPEC_RESULT_RE.exec(line);
    if (spec) {
      if (openSuites.get(spec[3]) === spec[1].length) { openSuites.delete(spec[3]); continue; }
      if (spec[2] === "✔") names.push(spec[3]);
      continue;
    }
    const tap = /^\s*ok \d+ - (.*)$/.exec(line);
    if (tap) names.push(tap[1]);
  }
  return names;
}
// node --test reads --test-name-pattern only BEFORE its file list (after it, every test runs).
// A non-node gate has no per-test rerun: it is repeated whole (null here).
function nodeNamePatternCommand(testCommand, names) {
  const re = /\bnode(?:\.exe)?"?\s+--test(?=\s|$)/;
  if (!re.test(testCommand)) return null;
  const pattern = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return testCommand.replace(re, (m) => `${m} --test-name-pattern="${pattern}"`);
}
// Runs the suite gate. A red gate whose failing tests ALL match knownFlakes gets one retry:
// targeted (node runner: only those tests) or a full repeat of the gate. Returns the final
// result and the retried names (empty unless the retry is green).
function runGate(testCommand, cwd, knownFlakes) {
  const opts = { cwd, shell: true, env: gateEnv() };
  const first = run(testCommand, [], opts);
  if (first.status === 0 || !knownFlakes) return { suite: first, flakeRetried: [] };
  const failed = failedTestNames(`${first.stdout}\n${first.stderr}`);
  if (!failed.length || !failed.every((name) => knownFlakes.test(name))) return { suite: first, flakeRetried: [] };
  const targeted = nodeNamePatternCommand(testCommand, failed);
  const retry = run(targeted ?? testCommand, [], opts);
  // A targeted rerun that matches no test exits 0 without running anything: green only when
  // every named flake actually passed.
  if (retry.status === 0 && targeted !== null && !failed.every((name) => passedTestNames(`${retry.stdout}\n${retry.stderr}`).includes(name))) {
    return { suite: { ...retry, status: 1, stderr: `targeted rerun did not run: ${failed.join(", ")}` }, flakeRetried: [] };
  }
  return { suite: retry, flakeRetried: retry.status === 0 ? failed : [] };
}

// K2: the campaign's own branch is deleted after its squash landed on main. Best-effort: a
// failed delete never fails the merge. Only the branch this campaign created (campaignBranch,
// under its prefix) and only when git cherry lists NO '+' line, i.e. every branch commit is
// patch-equivalent on the integration branch. Anything else stays and is reported as kept.
function deleteCampaignBranch(main, mainBranch, branch, options) {
  if (!options.campaignBranch || options.campaignBranch !== branch || !branch.startsWith(options.branchPrefix || "agile/")) return false;
  try {
    const cherry = git(main, ["cherry", mainBranch, branch], false);
    if (cherry.status !== 0 || cherry.stdout.split(/\r?\n/).some((line) => line.startsWith("+"))) return false;
    return git(main, ["branch", "-D", branch], false).status === 0;
  } catch { return false; }
}

export async function mergeBranch(options) {
  const main = path.resolve(options.mainDir || process.cwd());
  const worktree = path.resolve(options.worktree || "");
  const branch = options.branch;
  const mainBranch = options.mainBranch || git(main, ["branch", "--show-current"]).stdout.trim();
  const approvedSha = options.approvedSha;
  if (!worktree || !branch || !mainBranch || !approvedSha || !options.testCommand) throw new Error("required: --worktree --branch --approved-sha --test-command (integration branch must be checked out)");
  // Compiled before the squash: an invalid regex must not leave a staged squash behind.
  const knownFlakes = options.knownFlakes ? new RegExp(options.knownFlakes) : null;
  // Only the tracked br sync --flush-only is an allowed pre-flight dirt exception.
  const dirty = git(main, ["status", "--porcelain", "--untracked-files=no"]).stdout.trim().split("\n").filter(Boolean);
  if (dirty.length) {
    if (dirty.every((line) => line.slice(3) === ".beads/issues.jsonl")) {
      git(main, ["add", ".beads/issues.jsonl"]);
      git(main, ["commit", "-m", "chore(br): auto-commit claim-dirt export (merge pre-flight)"]);
      if (git(main, ["status", "--porcelain", "--", ".beads/issues.jsonl"]).stdout.trim()) throw new Error("claim-dirt auto-commit failed: .beads/issues.jsonl still dirty");
    } else throw new Error(`main working copy dirty: ${dirty.join(", ")}`);
  }
  const statePath = path.resolve(worktree, git(worktree, ["rev-parse", "--git-path", "merge-branch-resume.json"]).stdout.trim());
  let resuming = false;
  let resumeState = null;
  const phantomDirtCleared = [];
  if (fs.existsSync(statePath)) {
    resumeState = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (resumeState.approvedSha !== approvedSha || resumeState.branch !== branch || resumeState.mainBranch !== mainBranch) throw new Error("resume state does not match this merge request");
    const rebaseMerge = path.resolve(worktree, git(worktree, ["rev-parse", "--git-path", "rebase-merge"]).stdout.trim());
    const rebaseApply = path.resolve(worktree, git(worktree, ["rev-parse", "--git-path", "rebase-apply"]).stdout.trim());
    if (git(worktree, ["status", "--porcelain"]).stdout.trim() || fs.existsSync(rebaseMerge) || fs.existsSync(rebaseApply)) throw new Error("rebase is not finished; resolve conflicts and run git rebase --continue");
    const count = git(worktree, ["rev-list", "--count", `${mainBranch}..HEAD`]).stdout.trim();
    if (resumeState.phase === "gated") {
      // The gated state is written right after the collapse, BEFORE the rebase: a
      // fast-forward rebase leaves collapsedSha itself as HEAD, so sha equality cannot
      // tell "rebase done". The gate is resumable exactly when the branch already sits
      // on mainBranch's tip; otherwise the pending rebase still has to run.
      if (count !== "1") throw new Error("resume requires one collapsed branch commit");
      resuming = git(worktree, ["rev-parse", mainBranch]).stdout.trim() === git(worktree, ["merge-base", mainBranch, "HEAD"]).stdout.trim();
    } else {
      const current = git(worktree, ["rev-parse", "HEAD"]).stdout.trim();
      if (current === resumeState.collapsedSha || count !== "1") throw new Error("resume requires the completed rebased branch commit");
      resuming = true;
    }
  }
  if (!resuming) {
    const sha = git(main, ["rev-parse", branch]).stdout.trim();
    // A retry after a gate failure may legitimately find the branch at the collapsed
    // head recorded in the gated resume state (its rebase may still be pending).
    const resumedCollapsed = resumeState && resumeState.phase === "gated" ? resumeState.collapsedSha : null;
    if (sha !== approvedSha && sha !== resumedCollapsed) throw new Error(`branch moved after review: ${sha}`);
    // Phantom dirt: stat-level entries (porcelain lists tracked files whose unstaged
    // content diff is empty) must not block the collapse/rebase. Refresh the index
    // first, then clear ONLY the phantom paths - never `checkout -- .`; real dirt
    // (content differs) keeps blocking downstream as before.
    git(worktree, ["update-index", "-q", "--refresh"], false);
    const wtStatus = git(worktree, ["status", "--porcelain"], false).stdout;
    if (wtStatus.trim() && git(worktree, ["diff", "--quiet"], false).status === 0) {
      const phantomPaths = wtStatus.split("\n").filter((l) => l && !l.startsWith("??")).map((l) => l.slice(3));
      if (phantomPaths.length) {
        git(worktree, ["checkout", "--", ...phantomPaths], false);
        phantomDirtCleared.push(...phantomPaths);
      }
    }
    const base = git(worktree, ["merge-base", mainBranch, branch]).stdout.trim();
    git(worktree, ["reset", "--soft", base]);
    git(worktree, ["commit", "-m", options.message || `feat: ${branch}`]);
    // The resume state is written IMMEDIATELY after the successful collapse (phase
    // gated): a later gate failure then resumes from the gate instead of dying on
    // "branch moved after review".
    fs.writeFileSync(statePath, JSON.stringify({ approvedSha, branch, mainBranch, phase: "gated", collapsedSha: git(worktree, ["rev-parse", "HEAD"]).stdout.trim() }));
  }
  // The rebase runs with conversion pinned off so it cannot silently rewrite line
  // endings between the collapse and the squash. A worktree smudged by core.autocrlf
  // is "dirty" only under that pin: when the repo's own view of the worktree is clean
  // (no unstaged and no staged content), the pin would refuse a clean merge, so the
  // rebase falls back to the repo config. Real dirt fails the pinned rebase as before.
  let rebased = resuming ? { status: 0 } : git(worktree, ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "rebase", mainBranch], false);
  if (!resuming && rebased.status !== 0 && /unstaged changes/.test(rebased.stderr)
    && git(worktree, ["diff", "--quiet"], false).status === 0 && git(worktree, ["diff", "--cached", "--quiet"], false).status === 0) {
    rebased = git(worktree, ["rebase", mainBranch], false);
  }
  if (rebased.status !== 0) {
    const conflicts = git(worktree, ["diff", "--name-only", "--diff-filter=U"], false).stdout.trim().split("\n").filter(Boolean);
    if (conflicts.length) {
      const collapsedSha = git(worktree, ["rev-parse", "HEAD"]).stdout.trim();
      fs.writeFileSync(statePath, JSON.stringify({ approvedSha, branch, mainBranch, collapsedSha }));
      return { status: 2, data: { conflictFiles: conflicts, worktree, branch, approvedSha } };
    }
    throw new Error(rebased.stderr.trim() || "rebase failed without conflicts");
  }
  const worktreeStatus = git(worktree, ["status", "--porcelain"]).stdout.trim();
  const pending = git(worktree, ["rebase", "--show-current-patch"], false);
  if (worktreeStatus || pending.status === 0) throw new Error("worktree is not clean after rebase");
  const commits = git(worktree, ["rev-list", "--count", `${mainBranch}..${branch}`]).stdout.trim();
  if (commits !== "1") throw new Error(`expected one approved branch commit after rebase, got ${commits}`);
  git(main, ["merge", "--squash", branch]);
  const staged = git(main, ["diff", "--cached", "--check"], false);
  if (staged.status !== 0 || !git(main, ["diff", "--cached", "--stat"]).stdout.trim()) throw new Error("squash is empty or has whitespace errors");
  if (options.sddFile && options.sddItem) {
    const sddPath = path.resolve(main, options.sddFile);
    const source = fs.readFileSync(sddPath, "utf8");
    const unchecked = String(options.sddItem).replace("[x]", "[ ]");
    const checked = unchecked.replace("[ ]", "[x]");
    if (source.includes(unchecked)) {
      fs.writeFileSync(sddPath, source.replace(unchecked, checked));
      git(main, ["add", options.sddFile]);
    }
  }
  const { suite, flakeRetried } = runGate(options.testCommand, main, knownFlakes);
  if (suite.status !== 0) { git(main, ["reset", "--hard", "HEAD"]); throw new Error(`testCommand failed (${suite.status}): ${suite.stderr || suite.stdout}`); }
  git(main, ["commit", "-m", options.message || `feat: ${branch}`]);
  const mergeCommit = git(main, ["rev-parse", "HEAD"]).stdout.trim();
  // The resume state is deleted only after the merge commit has landed: a gate failure
  // above must keep it so the retry resumes from the gate instead of "branch moved".
  fs.rmSync(statePath, { force: true });
  let journalWritten = false;
  if (options.journalFile) {
    const journal = path.resolve(main, options.journalFile);
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    fs.appendFileSync(journal, JSON.stringify({ task: options.taskTitle || branch, verdict: "merged", branch, head: approvedSha, note: "deterministic CLI merge", ...(flakeRetried.length ? { flakeRetried } : {}) }) + "\n");
    journalWritten = true;
  }
  let brClosed = false;
  if (options.brLeaf) {
    // br closure is post-merge bookkeeping: it must never turn a committed merge
    // into a failed merge response when br is unavailable or its state is broken.
    try {
      const existing = run("br", ["show", options.brLeaf, "--json"], { cwd: main });
      let alreadyClosed = false;
      if (existing.status === 0) { try { alreadyClosed = JSON.parse(existing.stdout).status === "closed"; } catch {} }
      if (alreadyClosed) brClosed = true;
      else {
        const close = run("br", ["close", options.brLeaf, "-r", `${options.brLeaf}: merge ${mergeCommit} - merged`], { cwd: main });
        if (close.status === 0) {
          // Some repos intentionally keep the br database out of git. Determine that
          // from the actual path state, not a project setting: ignored or untracked
          // exports have nothing safe/useful to commit.
          const ignored = git(main, ["check-ignore", "-q", ".beads/issues.jsonl"], false).status === 0;
          const tracked = git(main, ["ls-files", "--error-unmatch", ".beads/issues.jsonl"], false).status === 0;
          if (ignored || !tracked) brClosed = true;
          else if (run("br", ["sync", "--flush-only"], { cwd: main }).status === 0) {
            try {
              git(main, ["add", ".beads/issues.jsonl"]);
              git(main, ["commit", "-m", `chore(br): auto-close done leaf (${options.brLeaf})`]);
              const remotes = git(main, ["remote"], false).stdout.trim();
              if (remotes && git(main, ["push"], false).status !== 0) brClosed = false;
              brClosed = brClosed && !git(main, ["status", "--porcelain", "--", ".beads/issues.jsonl"]).stdout.trim();
            } catch { brClosed = false; }
          }
        }
      }
    } catch { brClosed = false; }
  }
  git(main, ["worktree", "remove", worktree]);
  const branchDeleted = deleteCampaignBranch(main, mainBranch, branch, options);
  return { status: 0, data: { merged: true, checksOk: true, journalWritten, mergeCommit, brClosed, branchDeleted, phantomDirtCleared, flakeRetried, note: "" } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) { console.log("merge-branch --main-dir DIR --main-branch NAME --worktree DIR --branch NAME --approved-sha SHA --test-command COMMAND [--br-leaf ID] [--known-flakes REGEX] [--branch-prefix PREFIX] [--campaign-branch NAME]"); }
    else {
      const result = await mergeBranch({ mainDir: args["main-dir"], mainBranch: args["main-branch"], worktree: args.worktree, branch: args.branch, approvedSha: args["approved-sha"], testCommand: args["test-command"], brLeaf: args["br-leaf"], message: args.message, journalFile: args["journal-file"], taskTitle: args["task-title"], sddFile: args["sdd-file"], sddItem: args["sdd-item"], knownFlakes: args["known-flakes"], branchPrefix: args["branch-prefix"], campaignBranch: args["campaign-branch"] });
      output(result.status, result.data);
    }
  } catch (error) { output(1, { error: error.message }); }
}
