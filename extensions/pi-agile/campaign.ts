import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as inlineLeaf from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";
import type { LeafDef } from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";
import { installedHotPathScope } from "../../docs/plans/taskflow-pilot/mvp/scripts/lib/installed-hot-path.mjs";
import { parseResumeCheckpoint, resumePlan } from "../../docs/plans/taskflow-pilot/mvp/scripts/lib/resume-plan.mjs";
import { listChildIds, readEpic, runBr, showIssues, type BrIssue, type BrRunner } from "./br.ts";
import { packageRoot, readVersion } from "./taskflow-install.ts";

const { buildLeaf, codeFields, loadTemplates, safeId } = inlineLeaf;

export { buildQueuedLeafDef } from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";

export type CampaignInput = ({ epic: string; tasks?: never } | { tasks: string[]; epic?: never }) & {
  repo: string;
  testCommand: string;
  workModels?: string[];
  reviewerModel?: string;
  concurrency?: number;
  worktreeRoot?: string;
  mergeLock?: string;
  /** br command line for leaf phases (TF_MVP_BR_BIN); multi-token, e.g. "br --db <path>" for campaigns whose repo has no .beads database. */
  brBin?: string;
  /** Diagnostic run: record reviewer tool calls in Pi session transcripts. */
  debug?: boolean;
};

const pilotDir = fileURLToPath(new URL("../../docs/plans/taskflow-pilot/", import.meta.url));
const slash = (value: string) => value.replaceAll("\\", "/");
const phaseRunnerScript = slash(path.join(pilotDir, "mvp", "scripts", "phase-runner.mjs"));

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
  ["buildLeaf", "function"], ["codeFields", "function"], ["guardrailConflict", "function"],
  ["loadTemplates", "function"], ["safeId", "object"],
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
  if (!leaves.size) throw new Error(`${epic ? `epic ${epic}` : "task selection"} has no eligible open br leaves`);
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
  // Tail diagnostics are keyed by campaign launch, so a later rerun cannot erase or
  // inherit an earlier run's failure artifact for the same br id.
  const tailRunId = randomUUID().replaceAll("-", "");
  const mergeLock = slash(path.resolve(input.mergeLock ?? path.join(tmpdir(), `tf-leaf-mvp-merge-${repoKey}.lock`)));
  const templates = await loadTemplates();
  const currentDiffHash = (worktree: string) => {
    if (diffSha256) return diffSha256();
    const result = spawnSync("git", ["diff", "--binary", "HEAD"], { cwd: worktree, encoding: "utf8", shell: false, windowsHide: true });
    if (result.status !== 0) return undefined;
    return createHash("sha256").update(result.stdout).digest("hex");
  };
  const readResume = (worktree: string) => {
    try {
      const head = (headSha?.() ?? spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8", shell: false, windowsHide: true }).stdout.trim());
      if (!head || !fs.existsSync(worktree)) return { verdict: "full", reason: "no worktree or main SHA" };
      const meta = path.join(worktree, ".taskflow-mvp");
      const read = (name: string) => fs.existsSync(path.join(meta, name)) ? fs.readFileSync(path.join(meta, name), "utf8") : null;
      let reviewGate: unknown = null;
      try { const raw = read("review-gate.json"); reviewGate = raw ? JSON.parse(raw) : null; } catch { reviewGate = null; }
      const checkpoint = parseResumeCheckpoint(read("resume-checkpoint.json"));
      const resume = resumePlan({
        checkpoint,
        gatesLog: read("gates.log") ?? "",
        reviewGate,
        mainSha: head,
      });
      if (resume.verdict.startsWith("resume at ") && checkpoint?.diffSha256) {
        const current = currentDiffHash(worktree);
        if (!current || current !== checkpoint.diffSha256) return { verdict: "full", reason: "checkpoint diff changed" };
      }
      return resume;
    } catch {
      // Hot launch path: a doubt about a resume artifact must degrade to an honest full restart.
      return { verdict: "full", reason: "resume probe failed" };
    }
  };
  const phaseId = (id: string) => `leaf-${id}`;
  const phases: LeafDef["phases"] = ordered.map((leaf, index) => {
    const model = workModels[index % workModels.length];
    const packetDir = slash(path.join(tmpdir(), `pi-agile-packets-${repoKey}`, leaf.id));
    const sessionId = `tf-leaf-mvp-${leaf.id}`;
    const worktreeCwd = slash(path.join(root, leaf.id));
    const branch = `tf-campaign/${leaf.id}`;
    const def = buildLeaf(leaf, templates, {
      repo, mergeLock, taskId: leaf.id, filesHint: leaf.filesHint, runId: tailRunId,
      ...(input.brBin?.trim() ? { brBin: input.brBin.trim() } : {}),
      worktreeCwd, branch,
      acceptanceFile: `${packetDir}/acceptance.md`, criteriaFile: `${packetDir}/criteria.md`,
      testCommand: input.testCommand, sessionId: `${sessionId}-worker`, plannerSessionId: `${sessionId}-planner`,
      queueParent: epic ?? "", plannerModel: model, flowProjectRoot: repo, tailRunId,
    }, model, reviewerModel, false, input.debug === true);
    const resume = readResume(worktreeCwd);
    if (resume.verdict.startsWith("resume at ") && resume.runId) {
      const kept = new Set(["prepare-packet", "preflight", "gates", "gates-retry", "recheck", "merge-gate", "merge", "br-owner", "br-export", "report", "cleanup"]);
      def.phases = def.phases
        .filter((phase) => kept.has(phase.id))
        .map((phase) => ({ ...phase, dependsOn: (phase.dependsOn ?? []).filter((dependency: string) => kept.has(dependency)) }));
      const override = (id: string, prefix: string, value: string) => {
        const phase = def.phases.find((candidate) => candidate.id === id);
        if (!phase?.run) return;
        const index = phase.run.findIndex((entry: string) => entry.startsWith(prefix));
        if (index === -1) phase.run.push(`${prefix}${value}`);
        else phase.run[index] = `${prefix}${value}`;
      };
      override("preflight", "TF_MVP_RESUME_RUN_ID=", resume.runId);
      override("merge-gate", "TF_MVP_REVIEW_GATE_JSON=", JSON.stringify(resume.reviewGate));
      override("merge-gate", "TF_MVP_FINAL_CYCLE_JSON=", JSON.stringify({ done: true, blockers: [] }));
      override("report", "TF_MVP_RESUMED_FROM=", resume.phase);
      notes.push(`resumed ${leaf.id} at ${resume.phase} (checkpoint ${resume.runId})`);
    }
    // The engine's finally for a fatal leaf (pi-agile-y0x.1): a terminal onFail hook fires when
    // the leaf run ends failed, and its command re-runs the SAME cleanup entry the success path
    // uses (phase-runner -> cleanup.mjs -> releaseWorkspace), so a phase that dies mid-leaf can
    // no longer leak a locked worktree + tf-campaign branch that kills the next run with
    // 'branch already exists' (pi-agile-9mm / pi-agile-vae, 2026-12-04). Hook failures never change
    // the run status, releaseWorkspace tolerates already-absent state, and when the success path
    // already released, the second release is a no-op.
    // timeoutMs: 60000 (pi-agile-y0x.5): command hooks default to a 30 s kill (fork hooks.ts,
    // DEFAULT_COMMAND_TIMEOUT_MS), and a Windows AV/file-lock stall can keep releaseWorkspace past
    // that — exactly the pi-agile-9mm scenario — so the cleanup gets the validated cap (100–60000 ms).
    (def as LeafDef & { hooks?: { onFail: { type: "command"; run: string[]; timeoutMs?: number }[] } }).hooks = {
      onFail: [{
        type: "command",
        timeoutMs: 60000,
        run: [
          "node", phaseRunnerScript, "cleanup",
          `TF_MVP_REPO=${repo}`,
          `TF_MVP_WORKTREE_CWD=${worktreeCwd}`,
          `TF_MVP_BRANCH=${branch}`,
          `TF_MVP_TASK_ID=${leaf.id}`,
          `TF_MVP_RUN_ID=${tailRunId}`,
          `TF_MVP_MERGE_LOCK=${mergeLock}`,
          // A failed leaf keeps its worktree and blocker artifacts; cleanup removes its own
          // prepare exclusions and writes the durable pointer instead of releasing the workspace.
          'TF_MVP_KEEP_WORKTREE=1',
        ],
      }],
    };
    return { id: phaseId(leaf.id), type: "flow", def, defTrusted: true, output: "json", dependsOn: blockers.get(leaf.id)!.map(phaseId) };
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
    dependsOn: phases.map((phase) => phase.id),
  });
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
