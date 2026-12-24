// Outer def for one isolated br leaf: the unchanged `agile-focus` flow is composed
// by reference, and every mutation of master happens in a deterministic script phase.
//
// The def is fully portable: every per-launch value (repo/worktree cwd, branch, merge
// lock) is an `{args.X}` reference resolved by the taskflow runtime at launch, so one
// saved copy runs for any issue and repository without a per-launch re-save. The cwd
// args are declared `type: "path"` (host-absolute, resolved at launch, fail-closed on
// non-absolute / UNC / dot-segment values); branch and merge-lock are substring
// templates interpolated inside larger strings. Only `mergeModel` and `push` remain
// baked at build time — they are launch-time decisions, not per-issue paths.
import { fileURLToPath } from "node:url";

export interface AgileFocusWorktreeDefInput {
  issue: string;
  repoCwd: string;
  worktreeCwd: string;
  blockerDir: string;
  gateCommand: string;
  planSeed: string;
  openspecSlug: string;
  taskText: string;
  flowSource: string;
  mergeModel: string;
  push?: boolean;
  /** M3 (audit r4): spec/docs-only leaves opt out of the br-owner substance guard; default strict. */
  allowNoWork?: boolean;
  /** Epic branch the leaf is cut from (epic campaigns only; absent for tasks/direct). */
  epicBranch?: string;
  /** Epic worktree the leaf merges into (epic campaigns only). */
  epicWorktree?: string;
  /** Per-epic merge lock path (epic campaigns only). */
  epicLock?: string;
  /** Thinking level for agent phases; owner default 2026-12-14: "xhigh" when absent. */
  thinking?: string;
}

/** The values needed by the worktree prepare phase and the nested focus flow. */
export interface WorktreeFocusDefInput {
  issue: string;
  repoCwd: string;
  worktreeCwd: string;
  blockerDir: string;
  gateCommand: string;
  planSeed: string;
  openspecSlug: string;
  taskText: string;
  flowSource: string;
  /** Owner default 2026-12-14: launches bake xhigh unless the caller overrides it. */
  thinking?: string;
}

const phaseRunner = fileURLToPath(new URL("./mvp/scripts/phase-runner.mjs", import.meta.url)).replaceAll("\\", "/");

/** Build the eight-phase `agile-focus-worktree` def. Portable: cwd/branch/lock are `{args.X}`. */
export function buildAgileFocusWorktreeDef(input: AgileFocusWorktreeDefInput) {
  const script = (id: string, phaseName: string, cwd: string, env: string[], timeout?: number) => ({
    id,
    type: "script",
    cwd,
    // Long internal budgets need an explicit cap above the engine default 600 s:
    // a slow-but-healthy gate must not be killed mid-phase (audit r4 H3).
    ...(timeout ? { timeout } : {}),
    run: ["node", phaseRunner, phaseName, ...env],
  });

  return {
    name: "agile-focus-worktree",
    version: 1,
    description: "One br issue in an isolated worktree, then an agent-decided, locked merge into the repository's default branch (or the epic branch when given).",
    concurrency: 1,
    strictInterpolation: true,
    args: {
      issue: { description: "br issue id for outer merge/br/failure-hook bookkeeping only; not passed to the nested focus flow" },
      repoCwd: { type: "path", description: "Absolute repository root where the default branch and the merge lock live" },
      worktreeCwd: { type: "path", description: "Absolute worktree path used by focus, merge-agent and focus-merge" },
      blockerDir: { description: "Absolute blocker mirror path under the worktree" },
      gateCommand: { description: "Full gate command, run in-round inside focus; the leaf pipeline carries no post-merge gate (owner 2026-12-16)" },
      openspecSlug: { type: "string", default: "", description: "OpenSpec change slug bound to the nested flow" },
      taskText: { type: "string", required: true, description: "Caller-supplied requirement text bound to the nested flow" },
      flowSource: { type: "string", required: true, description: "Absolute path to the source agile-focus.json" },
      scriptCwd: { type: "path", required: true, description: "Absolute flow-owning repo root (pi-agile install path); bound to the nested flow's scriptCwd — script phases resolve pipeline scripts here, never in the target worktree" },
      planSeed: { default: "", description: "Authoritative planning seed from prior review and owner decisions" },
      mergeModel: { description: "Explicit model id for the merge agent" },
      push: { type: "boolean", default: false, description: "Opt-in publication; false maps to TF_MVP_PUSH=0" },
      allowNoWork: { type: "boolean", default: false, description: "M3: this leaf is a spec/docs-only task by design; skips the br-owner substance guard (default strict)" },
      epicBranch: { type: "string", default: "", description: "Epic branch the leaf is cut from (epic campaigns only; empty for tasks/direct)" },
      epicWorktree: { type: "path", description: "Epic worktree the leaf merges into (epic campaigns only)" },
      epicLock: { description: "Per-epic merge lock path (epic campaigns only)" },
    },
    phases: [
      script("worktree-prepare", "workspace-prepare", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_BRANCH=tf-focus/{args.issue}`,
        `TF_MVP_BLOCKER_DIR={args.blockerDir}`,
        ...(input.epicBranch ? [`TF_MVP_BASE_REF={args.epicBranch}`] : []),
      ], 1800000),
      {
        id: "focus",
        type: "flow",
        use: "agile-focus",
        with: {
          taskText: "{args.taskText}",
          issueCwd: "{args.worktreeCwd}",
          blockerDir: "{args.blockerDir}",
          gateCommand: "{args.gateCommand}",
          planSeed: "{args.planSeed}",
          openspecSlug: "{args.openspecSlug}",
          flowSource: "{args.flowSource}",
          scriptCwd: "{args.scriptCwd}",
        },
        cwd: "{args.worktreeCwd}",
        output: "json",
        dependsOn: ["worktree-prepare"],
      },
      // owner 2026-12-16: worktree-gate REMOVED. The full suite already runs in-round inside
      // focus (work-review owns the single full run) on the same tree minutes earlier; the
      // duplicate pre-merge gate cost 13-18 min per leaf under load and caught nothing the
      // round gate missed. The phase-runner worktree-gate mode stays for manual runs.
      {
        id: "merge-agent",
        type: "agent",
        agent: "worker",
        model: input.mergeModel,
        thinking: input.thinking,
        // Audit r10 F1 (fix-flow-contract-cleanup): the child registry resolves only native
        // read/write/edit/bash, the injected intercom and the fork's board_read/board_write/
        // board_report/board_spawn (rename-board-tools-taskflow-fork); ctx_grep/ctx_find/ctx_ls/ctx_shell/codemode
        // never resolve in children, so they stay out of the whitelist. ffgrep/fffind ARE
        // registered via the pi-fff extension (owner 2026-12-19) and search inside the
        // two allowed paths only.
        tools: ["bash", "read", "write", "edit", "intercom", "board_read", "ffgrep", "fffind"],
        cwd: "{args.worktreeCwd}",
        timeout: 1800000,
        output: "json",
        expect: {
          type: "object",
          properties: {
            verdict: { type: "string" },
            decisions: { type: "array", items: { type: "object", properties: { file: { type: "string" }, evidence: { type: "string" } }, required: ["file", "evidence"] } },
          },
          required: ["verdict", "decisions"],
        },
        onBlock: "retry",
        retry: { max: 3 },
        dependsOn: ["focus"],
        task: "You decide every textual and semantic conflict for issue {args.issue} inside {args.worktreeCwd}. Inspect the focus result at {steps.focus.output}. BEFORE composing your verdict, sync your branch with the merge target. The merge target is: {args.epicBranch} — when that value is empty the target is the repository's own default branch, NOT a hardcoded 'master': resolve it with one `git -C {args.repoCwd} symbolic-ref --short HEAD` (timeout 30), and if that fails fall back to `git -C {args.repoCwd} symbolic-ref --short refs/remotes/origin/HEAD` stripped of its `origin/` prefix; only when both fail is the target unresolvable, which is a blocker, never a guess. Otherwise use {args.epicBranch} verbatim; verify the resolved target with one `git -C {args.worktreeCwd} rev-parse --verify <target>` (timeout 30) and never enumerate branches, scan repositories or inspect the epic tree to find it. Run the rebase once with timeout 300: `git -C {args.worktreeCwd} rebase <target>`; if the tree is dirty and the rebase refuses, commit the changes first, then rebase once. Exit 0 with an empty `git -C {args.worktreeCwd} status --porcelain` is the fast path (the common case): compose the verdict immediately (verdict resolved, conflicts 0, decisions []), write .taskflow-mvp/focus-merge-decisions.json, parse-check it and END — no ls-tree, no diff scans, no reflog, no branch listings, no state.json or setup.sh reads. On conflict (non-zero exit) resolve it yourself inside the worktree, commit the resolution and record EVERY resolved file in decisions[] with its evidence — that record IS your hand-off to the runtime. If a conflict cannot be safely resolved, return verdict \"blocked\" naming the files in decisions: focus-merge REFUSES the merge on a blocked verdict and fails the phase with your evidence — never land unreviewed work. Resolve with the smallest diff that preserves both intents: a conflict hunk unrelated to the leaf's acceptance criteria takes the merge target's version, and every resolution — target-side or leaf-side — is recorded in decisions[] with evidence. Orientation whitelist before the rebase: `git status --short`, `git log --oneline -3`, `git branch --show-current` and the gate-verdict.json read — nothing else. First compose your JSON verdict object with top-level keys verdict (non-empty string), decisions (array), commit, conflicts, gates, pushed. EVERY decisions element MUST be an object with `file` (a non-empty string: the worktree-relative path of the file the resolution applies to) and `evidence` (a non-empty string: why the resolution is correct); never substitute your own key names. The runtime consumes your returned verdict JSON directly; ALSO write that same object to .taskflow-mvp/focus-merge-decisions.json as evidence export only — an unparsed mismatch there never fails the phase. focus-merge enforces only a non-empty string verdict and a decisions array whose elements carry non-empty `file` and `evidence`; key order does not matter and extra keys are ignored. Minimal valid shape: {\"verdict\":\"resolved\",\"decisions\":[{\"file\":\"docs/example.md\",\"evidence\":\"reason\"}],\"commit\":\"\",\"conflicts\":0,\"gates\":\"pending\",\"pushed\":false}. Never mutate the repository's default branch yourself, never call br directly, and never push. You may consult the launching session with intercom, but you must not wait for an answer or delegate the verdict; this session has no escalation channel — record unresolved questions as decisions with evidence: record your own decision with evidence even if no answer arrives. The full gate already ran in-round inside the focus flow (work-review owns the single full run); its verdict artifact is {args.worktreeCwd}/.taskflow-mvp/gate-verdict.json — read it with the read tool as evidence and never re-run the gate. Search-scope rule (owner 2026-12-18, br pi-agile-jnbs): your search scope is EXACTLY {args.worktreeCwd} and {args.repoCwd}; never grep, find or list outside them — no npm global node_modules, no other repositories, no pipeline implementation sources (taskflow fork, pi-agile scripts); the artifact contract stated in this prompt is complete and authoritative, so do NOT verify it by reading the focus-merge or taskflow implementation that consumes it. Time rule: every bash call carries an explicit timeout; search commands get at most 60 seconds and stay inside your two allowed paths (a bash search carries an --include filter); a command that exceeds its timeout is abandoned, not retried. After the merge no gate runs (owner decision 2026-12-16: post-merge-gate disabled); a broken merge surfaces at the next leaf's in-round gate. Tool choice at every stage: read file contents with read (the child board_read only resolves blackboard keys, it cannot open files); search file contents and paths with ffgrep/fffind - never with bash grep/find; grep is allowed only to filter the stdout of a command you just ran (git log, git diff, a test run) or the log file that command just wrote via stdout redirection (an absolute log path outside the repository, for example the system temp directory); searching repository files or paths with bash grep/find stays banned; run commands with bash; edit existing files with edit.",
      },
      script("focus-merge", "focus-merge", "{args.worktreeCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        input.epicBranch ? `TF_MVP_MERGE_REPO={args.epicWorktree}` : `TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock`,
        input.epicBranch ? `TF_MVP_MERGE_LOCK={args.epicLock}` : '',
        // Deterministic decisions source: the merge agent's runtime-persisted verdict (expect-
        // validated), not the model-written file. Smoke campaigns mxht3b70/mxhynj68 died on the
        // model writing its own shape to the file instead of the pinned verdict object.
        `TF_MVP_DECISIONS_JSON={steps.merge-agent.json}`,
      ].filter((entry) => entry !== ''), 1_800_000),
      // owner 2026-12-16: post-merge-gate DISABLED - after the merge the tree is assumed good;
      // a broken merge surfaces at the next leaf's in-round gate. The phase-runner post-merge-gate
      // mode and the epic-land evidence export stay for manual runs and historical artifacts.
      script("br-owner", "br-owner", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        // Epic campaigns merge into the epic branch in the epic worktree: br-owner must validate the
        // handoff SHA there, not against base HEAD (same pointer focus-merge uses).
        input.epicBranch ? `TF_MVP_MERGE_REPO={args.epicWorktree}` : '',
        `TF_MVP_ALLOW_NO_WORK=${input.allowNoWork === true ? 1 : 0}`,
        `TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock`,
      ].filter((entry) => entry !== '')),
      // Push is a named opt-in gate (agile-focus-worktree 4.4): baked at build time from the `push`
      // arg — `1` only when explicitly true, `0` otherwise (the arg default is false). A migrated
      // campaign without `push` therefore leaves the remote unchanged (docs/CAMPAIGN.md).
      script("br-export", "br-export", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock`,
        `TF_MVP_PUSH=${input.push === true ? 1 : 0}`,
      ]),
      script("report", "report", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        // R1 (audit r6): the verdict/gates bindings were INERT here — work-review and work-gates
        // live in the nested flow, so {steps.*} never resolves in this outer def. report.mjs reads
        // the artifact files from the worktree instead (jsonEnv fallback); no phantom binding.
        input.epicBranch ? `TF_MVP_MERGE_REPO={args.epicWorktree}` : '',
      ]),
      script("cleanup", "cleanup", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_BRANCH=tf-focus/{args.issue}`,
        `TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock`,
      ]),
    ].map((phase, index, phases) => index === 0
      ? { ...phase, dependsOn: [] }
      : { ...phase, dependsOn: [phases[index - 1].id] }),
    // A terminal failure must keep the worktree, the blocker artifacts and a durable pointer.
    // Same 60 s command-hook cap as the campaign's fatal-path cleanup (campaign.ts). No run id is
    // bound here: detached runs take TF_MVP_RUN_ID from the phase-runner derivation of
    // TASKFLOW_DETACHED_CONTROL_RUN_ID (an explicit binding always wins); non-detached calls keep
    // the scripts' documented legacy fallback (cleanup.mjs legacyBlocks).
    hooks: {
      onFail: [{
        type: "command",
        timeoutMs: 60000,
        run: [
          "node", phaseRunner, "cleanup",
          `TF_MVP_REPO={args.repoCwd}`,
          `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
          `TF_MVP_BRANCH=tf-focus/{args.issue}`,
          `TF_MVP_TASK_ID={args.issue}`,
          "TF_MVP_KEEP_WORKTREE=1",
        ],
      }],
    },
  };
}

/**
 * Additive focus-only def for a detached `taskflow action=run` launch today.
 * Portable like the eight-phase def: cwd/branch are `{args.X}` references.
 */
export function buildWorktreeFocusDef(input: WorktreeFocusDefInput) {
  const script = (id: string, phaseName: string, cwd: string, env: string[], timeout?: number) => ({
    id,
    type: "script",
    cwd,
    // Long internal budgets need an explicit cap above the engine default 600 s:
    // a slow-but-healthy gate must not be killed mid-phase (audit r4 H3).
    ...(timeout ? { timeout } : {}),
    run: ["node", phaseRunner, phaseName, ...env],
  });

  return {
    name: "agile-focus-worktree-focus-only",
    version: 1,
    description: "One issue in an isolated worktree running the unchanged focus flow only.",
    concurrency: 1,
    strictInterpolation: true,
    args: {
      issue: { description: "Task id used by prepare and cleanup bookkeeping only" },
      repoCwd: { type: "path", description: "Absolute repository root where prepare and cleanup run" },
      worktreeCwd: { type: "path", description: "Absolute worktree path used as the nested focus cwd" },
      blockerDir: { description: "Absolute blocker mirror path under the worktree" },
      gateCommand: { description: "Full gate command executed by the nested focus flow" },
      openspecSlug: { type: "string", default: "", description: "OpenSpec change slug bound to the nested flow" },
      taskText: { type: "string", required: true, description: "Caller-supplied requirement text bound to the nested flow" },
      flowSource: { type: "string", required: true, description: "Absolute path to the source agile-focus.json" },
      scriptCwd: { type: "path", required: true, description: "Absolute flow-owning repo root (pi-agile install path); bound to the nested flow's scriptCwd — script phases resolve pipeline scripts here, never in the target worktree" },
      planSeed: { default: "", description: "Authoritative planning seed from prior review and owner decisions" },
    },
    phases: [
      script("worktree-prepare", "workspace-prepare", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_BRANCH=tf-focus/{args.issue}`,
        `TF_MVP_BLOCKER_DIR={args.blockerDir}`,
      ], 1800000),
      {
        id: "focus",
        type: "flow",
        use: "agile-focus",
        with: {
          taskText: "{args.taskText}",
          issueCwd: "{args.worktreeCwd}",
          blockerDir: "{args.blockerDir}",
          gateCommand: "{args.gateCommand}",
          planSeed: "{args.planSeed}",
          openspecSlug: "{args.openspecSlug}",
          flowSource: "{args.flowSource}",
          scriptCwd: "{args.scriptCwd}",
        },
        cwd: "{args.worktreeCwd}",
        output: "json",
        dependsOn: ["worktree-prepare"],
      },
      // Focus success retention (agile-focus-worktree 11.1, owner decision 2026-12-09): a
      // code-changing focus-only run must not lose its uncommitted diff to releaseWorkspace, so
      // success cleanup keeps the worktree with reason focus-success-pending-integration; the
      // parent integrates, then runs cleanup explicitly. Like the failure hook below, no run id
      // is bound here: detached runs take TF_MVP_RUN_ID from the phase-runner derivation.
      script("cleanup", "cleanup", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_BRANCH=tf-focus/{args.issue}`,
        "TF_MVP_KEEP_WORKTREE=1",
        "TF_MVP_KEEP_REASON=focus-success-pending-integration",
      ]),
    ].map((phase, index, phases) => index === 0
      ? { ...phase, dependsOn: [] }
      : { ...phase, dependsOn: [phases[index - 1].id] }),
    // Same retention contract as the eight-phase def. No run id is bound here: detached runs take
    // TF_MVP_RUN_ID from the phase-runner derivation of TASKFLOW_DETACHED_CONTROL_RUN_ID (an
    // explicit binding always wins); non-detached calls keep the scripts' documented legacy
    // fallback (cleanup.mjs legacyBlocks).
    hooks: {
      onFail: [{
        type: "command",
        timeoutMs: 60000,
        run: [
          "node", phaseRunner, "cleanup",
          `TF_MVP_REPO={args.repoCwd}`,
          `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
          `TF_MVP_BRANCH=tf-focus/{args.issue}`,
          `TF_MVP_TASK_ID={args.issue}`,
          "TF_MVP_KEEP_WORKTREE=1",
        ],
      }],
    },
  };
}