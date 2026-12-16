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

/** Build the ten-phase `agile-focus-worktree` def. Portable: cwd/branch/lock are `{args.X}`. */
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
    description: "One br issue in an isolated worktree, then an agent-decided, locked merge into master.",
    concurrency: 1,
    strictInterpolation: true,
    args: {
      issue: { description: "br issue id for outer merge/br/failure-hook bookkeeping only; not passed to the nested focus flow" },
      repoCwd: { type: "path", description: "Absolute repository root where master and the merge lock live" },
      worktreeCwd: { type: "path", description: "Absolute worktree path used by focus, merge-agent and focus-merge" },
      blockerDir: { description: "Absolute blocker mirror path under the worktree" },
      gateCommand: { description: "Full gate command, in the worktree for focus and on master after merge" },
      openspecSlug: { type: "string", default: "", description: "OpenSpec change slug bound to the nested flow" },
      taskText: { type: "string", required: true, description: "Caller-supplied requirement text bound to the nested flow" },
      flowSource: { type: "string", required: true, description: "Absolute path to the source agile-focus.json" },
      planSeed: { default: "", description: "Authoritative planning seed from prior review and owner decisions" },
      mergeModel: { description: "Explicit model id for the merge agent" },
      push: { type: "boolean", default: false, description: "Opt-in publication; false maps to TF_MVP_PUSH=0" },
      allowNoWork: { type: "boolean", default: false, description: "M3: this leaf is a spec/docs-only task by design; skips the br-owner substance guard (default strict)" },
      epicBranch: { description: "Epic branch the leaf is cut from (epic campaigns only; absent for tasks/direct)" },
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
        },
        cwd: "{args.worktreeCwd}",
        output: "json",
        dependsOn: ["worktree-prepare"],
      },
      // worktree-gate-before-merge: the launch-bound full gate command runs HERE, inside the leaf
      // worktree, before any merge activity — a red suite is discovered before the merge decision
      // instead of by the post-merge gate on master. Deliberately NOT marked optional (taskflow-core
      // schema default false): the failure aborts the run, so focus-merge never lands unverified
      // work, and the onFail hook keeps the worktree plus the gate log. It takes no merge lock:
      // it verifies the leaf tree, not the repository.
      script("worktree-gate", "worktree-gate", "{args.worktreeCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        `TF_MVP_GATE_COMMAND={args.gateCommand}`,
      ], 1_800_000),
      {
        id: "merge-agent",
        type: "agent",
        agent: "worker",
        model: input.mergeModel,
        thinking: input.thinking,
        // Audit r10 F1 (fix-flow-contract-cleanup): the child registry resolves only native
        // read/write/edit/bash, the injected intercom and the fork's ctx_read/ctx_write/ctx_report/
        // ctx_spawn (runner.ts CTX_TOOL_NAMES); ctx_grep/ctx_find/ctx_ls/ctx_shell/ffgrep/fffind
        // never resolve in children, so they stay out of the whitelist.
        tools: ["bash", "read", "write", "edit", "intercom", "ctx_read"],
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
        task: "You decide every textual and semantic conflict for issue {args.issue} inside {args.worktreeCwd}. Inspect the focus result at {steps.focus.output}. BEFORE composing your verdict, sync your branch with the merge target: find the target branch (the epic branch tf-epic/<id> when args.epicBranch is set, else master), run `git -C {args.worktreeCwd} rebase <target>`; on conflict resolve it yourself inside the worktree, commit the resolution and record EVERY resolved file in decisions[] with its evidence — that record IS your hand-off to the runtime. If a conflict cannot be safely resolved, return verdict \"blocked\" naming the files in decisions: focus-merge REFUSES the merge on a blocked verdict and fails the phase with your evidence — never land unreviewed work. First compose your JSON verdict object with top-level keys verdict (non-empty string), decisions (array), commit, conflicts, gates, pushed. EVERY decisions element MUST be an object with `file` (a non-empty string: the worktree-relative path of the file the resolution applies to) and `evidence` (a non-empty string: why the resolution is correct); never substitute your own key names. The runtime consumes your returned verdict JSON directly; ALSO write that same object to .taskflow-mvp/focus-merge-decisions.json as evidence export only — an unparsed mismatch there never fails the phase. focus-merge enforces only a non-empty string verdict and a decisions array whose elements carry non-empty `file` and `evidence`; key order does not matter and extra keys are ignored. Minimal valid shape: {\"verdict\":\"resolved\",\"decisions\":[{\"file\":\"docs/example.md\",\"evidence\":\"reason\"}],\"commit\":\"\",\"conflicts\":0,\"gates\":\"pending\",\"pushed\":false}. Never mutate master, never call br directly, and never push. You may consult the launching session with intercom, but you must not wait for an answer or delegate the verdict; this session has no escalation channel — record unresolved questions as decisions with evidence: record your own decision with evidence even if no answer arrives. The gate command {args.gateCommand} already ran in this worktree before you: its result is {steps.worktree-gate.output} with the status, exit code and pass/fail counts — a red gate aborts the run before this phase, so read it as evidence and never re-run it. The same command runs once more after the merge on the verified master commit through the post-merge-gate phase; neither run is executed by you. Tool choice at every stage: read file contents with ctx_read instead of read/cat/head/tail; search content and paths with grep/find via bash; run commands with bash; edit existing files with edit.",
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
      script("post-merge-gate", "post-merge-gate", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        // Epic campaigns merge into the epic branch in the epic worktree, not base master: the
        // post-merge gate must verify the handoff SHA there (same pointer focus-merge merges to).
        input.epicBranch ? `TF_MVP_MERGE_REPO={args.epicWorktree}` : '',
        // audit r10 A-F2: the epic gate READS the epic worktree while sibling leaf merges WRITE
        // into it, so it holds the same per-epic merge lock focus-merge binds — the master lock
        // does not serialize that read. epicPath resolves from TF_MVP_MERGE_REPO, so the gate
        // reads no base-repo worktree metadata the master lock would protect.
        input.epicBranch ? `TF_MVP_MERGE_LOCK={args.epicLock}` : `TF_MVP_MERGE_LOCK={args.repoCwd}/.git/tf-agile-focus-worktree.lock`,
        `TF_MVP_GATE_COMMAND={args.gateCommand}`,
      ].filter((entry) => entry !== ''), 1_800_000),
      script("br-owner", "br-owner", "{args.repoCwd}", [
        `TF_MVP_TASK_ID={args.issue}`,
        `TF_MVP_REPO={args.repoCwd}`,
        `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`,
        // Epic campaigns merge into the epic branch in the epic worktree: br-owner must validate the
        // handoff SHA there, not against base HEAD (same pointer focus-merge/post-merge-gate use).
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
 * Portable like the ten-phase def: cwd/branch are `{args.X}` references.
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
    // Same retention contract as the ten-phase def. No run id is bound here: detached runs take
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