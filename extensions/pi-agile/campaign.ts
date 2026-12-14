import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as inlineLeaf from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";
import { installedHotPathScope } from "../../docs/plans/taskflow-pilot/mvp/scripts/lib/installed-hot-path.mjs";
import { buildAgileFocusWorktreeDef } from "../../docs/plans/taskflow-pilot/agile-focus-worktree.ts";
import { listChildIds, readEpic, runBr, showIssues, type BrIssue, type BrRunner } from "./br.ts";
import { packageRoot, readVersion } from "./taskflow-install.ts";

// inline-leaf.mjs keeps the shared leaf-field parser (codeFields) and id validation (safeId);
// the legacy inline-leaf engine exports were removed with task 7.2.
const { codeFields, safeId } = inlineLeaf;

export type CampaignInput = ({ epic: string; tasks?: never } | { tasks: string[]; epic?: never }) & {
  repo: string;
  testCommand: string;
  workModels?: string[];
  reviewerModel?: string;
  /** Model id for each leaf's merge-agent phase (agile-focus-worktree 6.1). Validated at launch;
   *  when absent the owner-decided DEFAULT_MERGE_MODEL is baked into the leaf def. */
  mergeModel?: string;
  /** Thinking level for leaf agent phases; owner default 2026-12-14: "xhigh" when absent. */
  thinking?: string;
  concurrency?: number;
  worktreeRoot?: string;
  /** M3 (audit r4): spec/docs-only leaves opt out of the br-owner substance guard; default strict. */
  allowNoWork?: boolean;
  /** Diagnostic run: record reviewer tool calls in Pi session transcripts. */
  debug?: boolean;
};

const pilotDir = fileURLToPath(new URL("../../docs/plans/taskflow-pilot/", import.meta.url));
const slash = (value: string) => value.replaceAll("\\", "/");

/** The post-merge gate runs with cwd = merge target (base repo in task mode, epic worktree in epic
 *  mode), so a gate command must use repo-relative paths — an absolute `<repo>/...` path would pull the
 *  gate back onto the unmerged base tree and test it. Reject that at launch instead of silently testing
 *  the wrong tree. Exported for unit tests. */
export function assertRelativeGateCommand(testCommand: string, repo: string): void {
  const roots = [...new Set([slash(repo), repo.replaceAll("/", "\\")].map((r) => r.replace(/[\\/]+$/, "")).filter(Boolean))];
  for (const root of roots) {
    if (testCommand.includes(root)) {
      throw new Error(
        `testCommand must use a repo-relative path: the gate runs from the merge-target worktree via cwd, ` +
          `so an absolute repo-root path would test the unmerged tree. Remove "${root}" from: ${testCommand}`,
      );
    }
  }
}
const phaseRunnerScript = slash(path.join(pilotDir, "mvp", "scripts", "phase-runner.mjs"));

// Owner decision (agile-focus-worktree design, 2026-12-09): the merge agent runs on
// vllm-router/qwen4-35b-a3b. A campaign that does not pass an explicit mergeModel uses it.
const DEFAULT_MERGE_MODEL = "vllm-router/qwen4-35b-a3b";

type Leaf = Pick<BrIssue, "id" | "title"> & ReturnType<typeof codeFields>;

function orderLeaves(leaves: Map<string, Leaf>, blockers: Map<string, string[]>): Leaf[] {
  const ordered: Leaf[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      const chain = [...visiting];
      throw new Error(`br dependency cycle: ${[...chain.slice(chain.indexOf(id)), id].join(" -> ")}`);
    }
    visiting.add(id);
    for (const dep of blockers.get(id) ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
    ordered.push(leaves.get(id)!);
  }
  for (const id of leaves.keys()) visit(id);
  return ordered;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * pi-agile-xa0.6: a leaf whose file scope reaches outside its own worktree mutates state shared
 * by every concurrent leaf (the Taskflow fork checkout, vendor/, node_modules/, package-lock.json).
 * Two such leaves — or one of them beside an ordinary leaf — must never be scheduled in parallel:
 * run mx9xvdm9-2b6f45 lost 7c6.8's merge gate when y0x.5 rebuilt the fork and repacked vendor.
 * Return the offending scope entry, or null when the leaf is self-contained.
 */
export function sharedStateScope(leaf: { filesHint: string }, repo: string, worktree = repo): string | null {
  const base = path.resolve(worktree);
  for (const raw of leaf.filesHint.split(",").map((entry) => entry.trim()).filter(Boolean)) {
    // Any rooted path is a path into a shared checkout (possibly the base repo itself), never
    // into the per-leaf worktree. The original raw hint is kept for the diagnostic.
    if (path.isAbsolute(raw)) return raw;
    // Resolve BEFORE classifying: tests/../vendor/x.tgz is the shared root asset, while
    // vendor/../tests/fixtures/x.txt is an ordinary worktree-local fixture.
    const rel = slash(path.relative(base, path.resolve(base, raw)));
    const rawSegments = rel.toLowerCase().split("/").filter(Boolean);
    // A parent escape is shared before any filename normalisation (`..` must not be stripped).
    if (rawSegments[0] === "..") return raw;
    // node_modules is a junction into the BASE dependency tree, so any traversal through it —
    // even node_modules/../only-base.txt — reaches shared state before path.resolve collapses it.
    // Check the lexical hint, because path.resolve erases that traversal.
    const lexical = slash(raw).replace(/^(?:\.\/)+/, "").toLowerCase().split("/").filter(Boolean)
      .map((part) => part.replace(/\.+$/, ""));
    if (lexical.includes("node_modules")) return raw;
    // Windows ignores trailing dots in path components (fsutil confirms package-lock.json. is the
    // same file), so normalise the remaining names before comparing; the raw hint stays in the diagnostic.
    const segments = rawSegments.map((part) => part.replace(/\.+$/, ""));
    if (segments[0] === "vendor" || (segments.length === 1 && segments[0] === "package-lock.json")) {
      return raw;
    }
    // A reused worktree can carry a junction whose arbitrary name resolves into the shared base
    // tree. When the path exists, realpath is the only way to see through that alias.
    const candidate = path.resolve(base, raw);
    let realBase: string | null = null;
    try { realBase = fs.realpathSync(base); } catch { /* a new worktree does not exist yet */ }
    if (realBase) {
      // A leaf may name a file that does not exist yet. Walk to the nearest existing ancestor so
      // a junction is still seen before the path escapes through it.
      let probe = candidate;
      while (true) {
        try {
          const realRel = path.relative(realBase, fs.realpathSync(probe));
          if (realRel === ".." || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return raw;
          break;
        } catch {
          const parent = path.dirname(probe);
          if (parent === probe) break;
          probe = parent;
        }
      }
    }
  }
  return null;
}

const REQUIRED_LEAF_EXPORTS: Array<[string, string]> = [
  ["codeFields", "function"], ["guardrailConflict", "function"], ["safeId", "object"],
];

/** Fail with the loaded extension's identity before a stale runtime can turn a missing export into a bare TypeError. */
export function assertHotPathExports(mod: unknown = inlineLeaf): void {
  const exports = mod as Record<string, unknown>;
  const missing = REQUIRED_LEAF_EXPORTS
    .filter(([name, kind]) => exports[name] === undefined || (kind === "object" ? typeof exports[name] !== "object" : typeof exports[name] !== kind))
    .map(([name]) => name);
  if (!missing.length) return;
  const root = packageRoot();
  let version = "unknown";
  let head = "unknown";
  try { version = readVersion(root); } catch { /* diagnostics must never mask the missing export */ }
  try {
    const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    if (!result.error && result.status === 0) head = result.stdout.trim() || head;
  } catch { /* git is best-effort audit metadata */ }
  throw new Error(`Cannot build campaign: hot-path export missing ${missing.join(", ")}; extension path ${root}; version ${version}; git HEAD ${head}`);
}

/** Read br and packaged templates, but do not generate flow files or materialize runtime artifacts. */
export async function buildCampaignDef(input: CampaignInput, { run = runBr, headSha, diffSha256, hotPathModule = inlineLeaf }: { run?: BrRunner; headSha?: () => string | undefined; diffSha256?: () => string | undefined; hotPathModule?: unknown } = {}) {
  assertHotPathExports(hotPathModule);
  const epic = input.epic?.trim();
  if (Boolean(epic) === Boolean(input.tasks)) throw new Error("provide exactly one of epic or tasks");
  if (!input.repo?.trim()) throw new Error("repo is required");
  if (!input.testCommand?.trim()) throw new Error("testCommand is required");
  const concurrency = input.concurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error("concurrency must be an integer from 1 to 4");
  }
  const workModels = input.workModels?.length ? input.workModels : ["openai-codex/gpt-6-luna"];
  const reviewerModel = input.reviewerModel ?? "openai-codex/gpt-6-luna";
  if ([...workModels, reviewerModel].some((model) => !/^\S+$/.test(model))) {
    throw new Error("workModels and reviewerModel must contain non-empty model ids without whitespace");
  }

  const repo = slash(path.resolve(input.repo));
  assertRelativeGateCommand(input.testCommand, repo);
  const repoKey = hash(repo);
  const root = path.resolve(input.worktreeRoot ?? path.join(tmpdir(), `pi-agile-worktrees-${repoKey}`));
  const ids = [...new Set((input.tasks ?? []).map((id) => id.trim()).filter(Boolean))];
  for (const id of epic ? [epic] : ids) {
    if (!safeId.test(id)) throw new Error(`unsafe br id: ${id}`);
  }
  const notes: string[] = [];
  let candidates: BrIssue[];
  let nonLeaves: string[] = [];
  if (epic) {
    ({ leaves: candidates, nonLeaves } = await readEpic(run, epic, repo));
  } else {
    const shown = new Map((await showIssues(run, ids, repo)).map((issue) => [issue.id, issue]));
    candidates = [];
    for (const id of ids) {
      const issue = shown.get(id);
      if (!issue) throw new Error(`task ${id} not found in br`);
      if ((await listChildIds(run, id, repo)).length) notes.push(`skipped ${id}: not a leaf`);
      else candidates.push(issue);
    }
  }
  const leaves = new Map<string, BrIssue & Leaf>();
  const closed = new Set<string>();
  for (const issue of candidates) {
    if (!safeId.test(issue.id)) throw new Error(`unsafe br id: ${issue.id}`);
    if (issue.status === "closed") {
      closed.add(issue.id);
      continue;
    }
    const parsed = codeFields(issue.description);
    // One parser owns the field forms (inline-leaf.mjs): a near-miss marker or two different
    // field lines fails the launch HERE, naming the leaf - never a silent skip or last-wins.
    if (parsed.fieldProblems?.length) throw new Error(`leaf ${issue.id}: ${parsed.fieldProblems.join('; ')}`);
    // Bad paths must fail even when NO token survived as a path: otherwise the leaf is
    // silently skipped and the caller sees only 'no eligible leaves' instead of the typo.
    if (parsed.filesProblems?.length) throw new Error(
      `leaf ${issue.id} has unparseable Files: tokens ${parsed.filesProblems.join(', ')}; gates compare hints literally - use literal CSV paths (no glob wildcards '*' or '?'), brace groups like dir/{a,b}.ts, or a markdown list`);
    if (parsed.acceptance) {
      // Files:/Файлы: is now an optional planning hint, not a hard fence. An omitted hint is legal;
      // the leaf derives its file scope from the issue/plan and reviewers justify every change.
      const hotPath = parsed.filesHint ? installedHotPathScope({ filesHint: parsed.filesHint }) : null;
      if (hotPath) throw new Error(
        `leaf ${issue.id}: installed hot-path scope ${hotPath} cannot verify its own fix inside a campaign; land it directly on main and run release sync`);
      const conflict = (hotPathModule as Record<string, (value: string) => { rule: number; text: string } | null>).guardrailConflict(parsed.acceptance);
      if (conflict) throw new Error(
        `leaf ${issue.id}: acceptance contradicts guardrail rule (${conflict.rule}): ${conflict.text}. Resolve the spec before launching`);
      leaves.set(issue.id, { ...issue, ...parsed });
    } else notes.push(`skipped ${issue.id}: missing a non-empty Acceptance: field`);
  }
  // Name the skip reasons when nothing survived: 'no eligible open br leaves' alone left the
  // caller guessing which field was missing (relampa-worker report, 2026-12-13).
  if (!leaves.size) throw new Error(`${epic ? `epic ${epic}` : "task selection"} has no eligible open br leaves${notes.length ? `; ${notes.join('; ')}` : ''}`);
  if (nonLeaves?.length) notes.push(`epic ${epic}: children with their own children are NOT campaign leaves: ${nonLeaves.join(", ")}`);

  if (concurrency > 1) {
    for (const leaf of leaves.values()) {
      // Without a Files hint there is no declared field boundary: parallel leaves could write
      // the same file. Require a serial wave instead of silently violating one-writer-per-cwd.
      if (!leaf.filesHint) throw new Error(
        `leaf ${leaf.id}: no Files:/Файлы: hint cannot run with maxParallel ${concurrency}; use maxParallel 1 or declare non-overlapping fields`);
      const scope = sharedStateScope(leaf, repo, path.join(root, leaf.id));
      if (scope) throw new Error(
        `leaf ${leaf.id}: shared-state scope ${scope} cannot run with maxParallel ${concurrency}; use maxParallel 1 for this wave`);
    }
  }

  const blockers = new Map<string, string[]>();
  for (const leaf of leaves.values()) {
    const deps = [];
    for (const id of new Set(leaf.dependencies.filter((dep) => dep.dependency_type === "blocks").map((dep) => dep.id))) {
      if (leaves.has(id)) deps.push(id);
      else if (!closed.has(id)) notes.push(`${leaf.id}: blocker ${id} is outside the selected leaves`);
    }
    blockers.set(leaf.id, deps);
  }
  const ordered = orderLeaves(leaves, blockers);
  const leafIds = ordered.map((leaf) => leaf.id);
  const name = `agile-campaign-${epic ?? hash(leafIds.join(","))}`;
  // Epic-branch model (owner decision 2026-12-12): an epic campaign gets its own branch and lock,
  // leaves accumulate there, and the epic lands on master once at the end. A tasks-mode launch has no
  // epic id and keeps today's master path (epicBranch stays undefined).
  const epicBranch = epic ? `tf-epic/${epic}` : undefined;
  const epicWorktree = epic ? slash(path.join(root, `epic-${epic}`)) : undefined;
  const epicLock = epic ? slash(path.join(repo, ".git", `tf-epic-${epic}.lock`)) : undefined;
  // Tail diagnostics are keyed by campaign launch, so a later rerun cannot erase or
  // inherit an earlier run's failure artifact for the same br id.
  const tailRunId = randomUUID().replaceAll("-", "");
  // Group 6.1 (k2eg.11): each leaf is now an agile-focus-worktree outer def. The nested focus flow
  // runs on its baked model; the merge agent uses the caller's mergeModel (owner-decided default when
  // absent). The outer def carries its own merge lock and failure hook; the legacy merge-lock and
  // br-binary campaign inputs were removed together with the inline engine (task 7.2).
  const mergeModel = input.mergeModel?.trim() || DEFAULT_MERGE_MODEL;
  const flowSource = slash(path.join(pilotDir, "agile-focus.json"));
  const phaseId = (id: string) => `leaf-${id}`;
  // Run-scoped leaf artifacts (prepare exclusions, report/br-export/cleanup and the failure hook)
  // stay keyed by this campaign's tailRunId, exactly as the legacy path baked it, so campaign-report
  // finds each leaf's result.<tailRunId>.json. The outer def otherwise relies on phase-runner
  // run-id derivation; this explicit binding wins and preserves the campaign-report contract.
  const bindRunId = (run: string[] | undefined) => (run ? [...run, `TF_MVP_RUN_ID=${tailRunId}`] : run);
  const phases: Array<Record<string, unknown>> = ordered.map((leaf) => {
    const worktreeCwd = slash(path.join(root, leaf.id));
    // The blocker mirror lives beside the worktree, never inside it: focus must not mutate its own
    // worktree through the blocker mirror.
    const blockerDir = slash(path.join(root, `${leaf.id}-blockers`));
    const taskText = [
      leaf.title,
      leaf.description,
      `Acceptance: ${leaf.acceptance}`,
      leaf.filesHint ? `Files: ${leaf.filesHint}` : "",
    ].filter(Boolean).join("\n\n");
    const def = buildAgileFocusWorktreeDef({
      issue: leaf.id,
      repoCwd: repo,
      worktreeCwd,
      blockerDir,
      gateCommand: input.testCommand.trim(),
      planSeed: "",
      openspecSlug: "",
      taskText,
      flowSource,
      mergeModel,
      thinking: input.thinking ?? "xhigh",
      push: false,
      allowNoWork: input.allowNoWork === true,
      epicBranch,
      epicWorktree,
      epicLock,
    });
    // The outer def declares its args but does not bake launch values into defaults (the direct
    // launch passes them at runtime). The campaign embeds the def inline with no launch args, so the
    // values are baked into the arg defaults here — the same mechanism the removed inline engine
    // used — letting resolveArgs fall back to them for every {args.*} token in the nested phases.
    const baked: Record<string, unknown> = {
      issue: leaf.id, repoCwd: repo, worktreeCwd, blockerDir,
      gateCommand: input.testCommand.trim(), taskText, flowSource, mergeModel,
    };
    for (const [key, value] of Object.entries(baked)) {
      const spec = (def.args as Record<string, { default?: unknown }> | undefined)?.[key];
      if (spec) spec.default = value;
    }
    if (epicBranch) {
      const args = def.args as Record<string, { default?: unknown }>;
      if (args.epicBranch) args.epicBranch.default = epicBranch;
      if (args.epicWorktree) args.epicWorktree.default = epicWorktree;
      if (args.epicLock) args.epicLock.default = epicLock;
    }
    for (const id of ["worktree-prepare", "report", "br-export", "cleanup"]) {
      const phase = def.phases.find((candidate) => candidate.id === id);
      if (phase?.run) phase.run = bindRunId(phase.run);
    }
    for (const hook of def.hooks?.onFail ?? []) hook.run = bindRunId(hook.run);
    return { id: phaseId(leaf.id), type: "flow", def, defTrusted: true, output: "json",
      // H2 (audit r4): a leaf must never resolve the epic branch before epic-prepare creates it —
      // without this edge parallel launches raced prepare against leaf-prep and died "не удаётся
      // найти ветку" with no retry. Epic leaves wait for both gates.
      dependsOn: [...new Set(["repo-setup-check", ...(epicBranch ? ["epic-prepare"] : []), ...blockers.get(leaf.id)!.map(phaseId)])] };
  });
  // Epic campaigns: the epic branch + worktree are created first (epic-prepare), and the epic lands
  // on master once at the end (epic-land). A tasks-mode launch has neither phase and keeps the master path.
  if (epicBranch) {
    phases.unshift({
      id: "epic-prepare", type: "script", cwd: repo, timeout: 300000,
      // phase-runner converts KEY=value pairs to env; a direct node invocation left
      // TF_MVP_TASK_ID inert (same class as the r2 epic-land BLOCKER, audit r4 L6).
      run: ["node", phaseRunnerScript, "epic-prepare", repo, epicBranch, epicWorktree!, `TF_MVP_TASK_ID=${name}`],
      dependsOn: ["repo-setup-check"],
    });
  }
  // Campaign-start gate (owner decision 2026-12-12): the repo must declare .taskflow/setup.sh; a
  // missing file fails the campaign here, before any leaf/plan work, pointing at the skill section.
  phases.unshift({
    id: "repo-setup-check", type: "script", cwd: repo, timeout: 60000,
    run: ["node", slash(path.join(pilotDir, "mvp", "scripts", "repo-setup-check.mjs")), repo],
  });
  // Integration runs once, after every leaf merged: the RPC/live-campaign tests spawn real pi
  // processes and die inside leaf gates (measured 2026-12-01), so they belong to the finished
  // result, not to every leaf. The phase never fails the campaign; the report surfaces it.
  // Exactly one phase may be marked final (schema rule), and that is the report: integration runs
  // before it as an ordinary phase whose outcome the report reads from its JSON artifact.
  phases.push({
    id: "campaign-integration", type: "script", cwd: repo, timeout: 1_500_000,
    // The run-scoped report check requires the artifact to carry THIS run's id; without the
    // pair the integration script wrote 'legacy' and the report lied about a green suite.
    run: ["node", slash(path.join(pilotDir, "campaign", "integration.mjs")), repo, `TF_MVP_RUN_ID=${tailRunId}`],
    // `join: any` — run whenever at least one leaf merged. A campaign where one leaf failed is exactly
    // when the merged result most needs testing, and a skipped integration proves nothing.
    join: "any",
    dependsOn: epicBranch ? ["epic-land"] : phases.map((phase) => phase.id),
  });
  if (epicBranch) {
    // The epic lands on master once, under the master merge lock, after every leaf merged into the
    // epic branch; it refuses to land on red leaf gate evidence of this run (belt-and-braces: a
    // failed leaf flow normally skips epic-land by dependency semantics). Routed through
    // phase-runner so KEY=value pairs become env — a direct node invocation left TF_MVP_MERGE_LOCK
    // unset and killed every epic landing (script-audit r2 BLOCKER).
    phases.push({
      id: "epic-land", type: "script", cwd: repo, timeout: 600000,
      run: ["node", phaseRunnerScript, "epic-land", repo, epicBranch, `TF_MVP_TASK_ID=${name}`, `TF_MVP_RUN_ID=${tailRunId}`, `TF_MVP_MERGE_LOCK=${repo}/.git/tf-agile-focus-worktree.lock`],
      dependsOn: phases.filter((phase) => phase.id.startsWith("leaf-")).map((phase) => phase.id),
    });
  }
  // Always-satisfiable dependency so the summary is written even when every leaf failed: a failed
  // campaign with no report leaves the operator with nothing but a notification.
  phases.push({
    id: "campaign-guard", type: "script", cwd: repo, timeout: 60000,
    run: ["node", "-e", "process.stdout.write('campaign-guard ok')"],
  });
  phases.push({
    id: "campaign-report", type: "script", cwd: repo, final: true, timeout: Math.min(1_800_000, Math.max(60_000, leafIds.length * 30_000)),
    run: ["node", slash(path.join(pilotDir, "campaign", "report.mjs")), repo, leafIds.join(","), name, repo, tailRunId],
    join: "any",
    dependsOn: [...new Set([...phases.map((phase) => phase.id), "campaign-guard"])],
  });
  return { def: { name, concurrency, phases }, leafIds, notes };
}
