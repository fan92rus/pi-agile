import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as inlineLeaf from "../../docs/plans/taskflow-pilot/mvp/scripts/inline-leaf.mjs";
import { POOL_SLOT_PATH_RE } from "../../docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs";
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
  /** Pool slot paths per leaf id (openspec shared-workspace-pool): the launch path leases the
   *  slots BEFORE the build and the builder bakes them as each leaf's worktreeCwd. The builder
   *  validates the shape (absolute <poolRoot>/slot-NN) and never resolves or materializes a slot
   *  itself; ids without an entry keep the convention path (tasks-mode, kill switch). */
  leafWorktrees?: Record<string, string>;
  /** M3 (audit r4): spec/docs-only leaves opt out of the br-owner substance guard; default strict. */
  allowNoWork?: boolean;
  /** Campaign-end blocking gate (owner decision 2026-12-18, option d; owner follow-up 2026-12-18:
   *  enabled through the agile_run option, not a bare env variable). Off by default: the phase is
   *  baked without the flag and the phase script skips with an explicit line. When true, the phase
   *  carries --end-gate and runs the full gate file set on the merged tree, failing the campaign
   *  on red. The env TF_MVP_END_GATE=1 remains only for manual wrapper runs outside a campaign. */
  endGate?: boolean;
  /** Authoritative owner/prior-review corrections fed to plan-author for every leaf (default: empty). */
  planSeed?: string;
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
    if (testCommand.toLowerCase().includes(root.toLowerCase())) {
      throw new Error(
        `testCommand must use a repo-relative path: the gate runs from the merge-target worktree via cwd, ` +
          `so an absolute repo-root path would test the unmerged tree. Remove "${root}" from: ${testCommand}`,
      );
    }
  }
}
const phaseRunnerScript = slash(path.join(pilotDir, "mvp", "scripts", "phase-runner.mjs"));

// D1 (external-repo campaigns): the flow-owning repo root the nested flow's script phases
// resolve through — the pi-agile install path, known at campaign-build time. Baked as the
// scriptCwd arg default of every leaf def: persist-verdict/final resolve phase-runner.mjs
// from the install root, never from the target worktree (a fresh external checkout has no
// docs/plans/taskflow-pilot, so worktree resolution died with "Cannot find module").
const scriptCwdRoot = slash(path.resolve(pilotDir, "..", "..", ".."));

// Owner decision (agile-focus-worktree design, 2026-12-09): the merge agent runs on
// vllm-router/qwen4-35b-a3b. A campaign that does not pass an explicit mergeModel uses it.
const DEFAULT_MERGE_MODEL = "vllm-router/qwen4-35b-a3b";

/** audit r10 A-F3 / D2 (external-repo campaigns): the campaign merge-lock wait budget is
 *  hold-relative — the longest lock hold plus a margin — bound per call into every campaign
 *  phase that carries TF_MVP_MERGE_LOCK. The relation's holder side binds the OPERATIONAL
 *  hold bound of the lock-holding class, not a hang-guard phase cap: the gate-holding class
 *  (post-merge-gate, removed from the leaf pipeline owner 2026-12-16) runs its gate command
 *  with GATE_TIMEOUT_MS = 1_500_000 (25 min per spawn); focus-merge/epic-land hold the lock
 *  only for git merges (seconds). A same-class holder+waiter cannot satisfy
 *  timeout >= budget >= timeout + margin for ANY numbers (0 >= 300_000), and the engine
 *  script-timeout ceiling (taskflow-core MAX_SCRIPT_TIMEOUT_MS = 1_800_000, validateTaskflow;
 *  applied to inline leaf defs at launch — defTrusted relaxes capability bans, not this cap)
 *  rules out raising the caps inside this repo; raising it is a fork change (separate repo,
 *  release protocol). Resolution (recorded, with numbers): holder cap 1_500_000 + margin
 *  300_000 = budget 1_800_000; waiter caps (focus-merge/epic-land) stay at the engine max
 *  1_800_000 >= budget. Residual risk: a hung focus-merge (pathological, up to its 1_800_000
 *  hang-guard cap) can still starve a sibling waiter at budget==cap equality; the engine cap
 *  makes strict margin for same-class hangs impossible without a fork change. The 5-minute
 *  shared default in merge-lock.mjs (unchanged) still timed leaf .5 out in run mxpar9ze. */
export const CAMPAIGN_LOCK_HOLD_CAP_MS = 1_500_000;
export const CAMPAIGN_LOCK_MARGIN_MS = 300_000;
export const CAMPAIGN_LOCK_WAIT_MS = CAMPAIGN_LOCK_HOLD_CAP_MS + CAMPAIGN_LOCK_MARGIN_MS;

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

/** The worktree-root convention every campaign launch derives leaf worktrees from
 *  (buildCampaignDef): `<root>/<leafId>` where root = the exact `worktreeRoot` input when given,
 *  else `TF_MVP_WORKTREE_ROOT`-parent or the platform default parent (win32: `<SystemDrive>:\worktrees`,
 *  owner decision 2026-12-19 — the drive root itself stays clean; C: is the SSD, and the tmpdir
 *  convention survives as the fail-open fallback), plus `pi-agile-worktrees-<hash(repo)>`. The inner
 *  name is load-bearing beyond looks: prune-worktrees.mjs discovers convention roots by this exact
 *  prefix, so widening it to `pi-agile-` would make the prune treat any drive-root directory with
 *  that stem as a leaf container and delete its aged children. The repo is slash-normalized before
 *  hashing, matching the launcher's own `repo` value, so callers holding a native Windows path
 *  resolve the same root. Exported for the campaign control surface (agile_campaigns logs), which
 *  locates a leaf worktree without re-deriving the hash. */
export const WORKTREE_ROOT_PARENT_ENV = "TF_MVP_WORKTREE_ROOT";

/** Platform default parent for the convention root: the `worktrees` container on the system drive
 *  (owner decision 2026-12-19: keep the drive root itself clean — leaf worktree conventions live
 *  under `<SystemDrive>:\worktrees`, created on demand), tmpdir elsewhere. The ladder is
 *  container → drive root → tmpdir: an unwritable container falls back to the drive root (the
 *  2026-12-18 behavior), and an unwritable drive falls back to tmpdir (fail-open).
 *  accessSync is NOT the writability test here: it maps to the CRT read-only attribute on Windows,
 *  not to ACLs, so a directory that denies writes by ACL would pass and fail later at worktree
 *  creation — the real create+delete probe is what decides (review B-round M2). */
function defaultWorktreeRootParent(): string {
  if (process.platform === "win32") {
    const drive = `${process.env.SystemDrive ?? "C:"}${path.sep}`;
    for (const parent of [path.join(drive, "worktrees"), drive]) {
      try {
        fs.mkdirSync(parent, { recursive: true });
        const probe = path.join(parent, ".pi-agile-worktree-probe");
        fs.mkdirSync(probe, { recursive: true });
        fs.rmSync(probe, { recursive: true, force: true });
        return parent;
      } catch { /* unwritable or missing: try the next candidate */ }
    }
  }
  return tmpdir();
}

export function campaignWorktreeRoot(repo: string, worktreeRoot?: string): string {
  const key = repoKey(repo);
  const envParent = process.env[WORKTREE_ROOT_PARENT_ENV]?.trim();
  const base = worktreeRoot ?? path.join(envParent || defaultWorktreeRootParent(), `pi-agile-worktrees-${key}`);
  return path.resolve(base);
}

/** The 12-hex repository key shared by the worktree-root convention and the workspace pool
 *  (openspec shared-workspace-pool): slash-normalized resolved repo path, sha256, first 12 hex.
 *  Exported so the pool root carries the same key as the convention root (one derivation). */
export function repoKey(repo: string): string {
  return hash(slash(path.resolve(repo)));
}

/** The eligible leaf ids of an epic, resolved with the builder's eligibility rules (skip closed,
 *  missing-acceptance, field-problem and guardrail-conflict children). The launch path leases pool
 *  slots for exactly these ids BEFORE buildCampaignDef; the post-build reconciliation (launch.ts)
 *  makes any drift between the two resolutions fail the launch instead of silently falling back to
 *  a convention worktree path. Exported for unit tests. */
export async function resolveEpicLeafIds(run: BrRunner, epic: string, repo: string): Promise<string[]> {
  const { leaves: candidates } = await readEpic(run, epic, slash(path.resolve(repo)));
  const ids: string[] = [];
  for (const issue of candidates) {
    if (!safeId.test(issue.id)) continue;
    if (issue.status === 'closed') continue;
    const parsed = codeFields(issue.description);
    if (parsed.fieldProblems?.length) continue;
    if (!parsed.acceptance) continue;
    const conflict = (inlineLeaf as unknown as { guardrailConflict: (value: string) => { rule: number; text: string } | null }).guardrailConflict(parsed.acceptance);
    if (conflict) continue;
    ids.push(issue.id);
  }
  return ids;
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

/** F6 (se8c remainder): the model-pin guard fails loud on its OWN errors. A missing or malformed
 *  pin source refuses the build instead of passing workModels/reviewerModel through unvalidated — a
 *  guard that cannot parse must never validate nothing and proceed. The pin source is a parameter so
 *  a unit test can point the guard at a malformed or absent file; buildCampaignDef passes the
 *  campaign's real agile-focus.json. Exported for unit tests, matching assertRelativeGateCommand. */
export function assertModelPins(
  input: { workModels?: string[]; reviewerModel?: string },
  pinSource: string,
): void {
  let flow: { phases?: Array<{ model?: string }> };
  try {
    flow = JSON.parse(fs.readFileSync(pinSource, "utf8")) as { phases?: Array<{ model?: string }> };
  } catch (error) {
    throw new Error(
      `model-pin guard cannot read its pin source ${pinSource} `
      + `(${error instanceof Error ? error.message : String(error)}); refusing to pass models through unvalidated`,
    );
  }
  const pinned = new Set((flow.phases ?? []).map((phase) => phase.model).filter(Boolean));
  const mismatched = [...(input.workModels ?? []), ...(input.reviewerModel ? [input.reviewerModel] : [])]
    .filter((model) => !pinned.has(model.replace(/:xhigh$/, "")) && ![...pinned].some((p) => model.startsWith(`${p}:`)));
  if (pinned.size > 0 && mismatched.length > 0) {
    throw new Error(`workModels/reviewerModel ${mismatched.join(", ")} contradict the flow-pinned models ${[...pinned].join(", ")}; edit agile-focus.json pins or pass matching models`);
  }
}

/** Read br and packaged templates, but do not generate flow files or materialize runtime artifacts. */
export async function buildCampaignDef(input: CampaignInput, { run = runBr, headSha, diffSha256, hotPathModule = inlineLeaf, pinSource }: { run?: BrRunner; headSha?: () => string | undefined; diffSha256?: () => string | undefined; hotPathModule?: unknown; pinSource?: string } = {}) {
  assertHotPathExports(hotPathModule);
  const epic = input.epic?.trim();
  if (Boolean(epic) === Boolean(input.tasks)) throw new Error("provide exactly one of epic or tasks");
  if (!input.repo?.trim()) throw new Error("repo is required");
  if (!input.testCommand?.trim()) throw new Error("testCommand is required");
  // full-audit-r8 F2: the launch path already refuses env-prefixed gates; buildCampaignDef must
  // refuse them too — parseCommand turns 'VAR=... cmd' into executable 'VAR=...' (ENOENT post-merge).
  if (/(^|\s)[A-Za-z_][A-Za-z0-9_]*=\S*\s/.test(input.testCommand.trim()) && !/^"/.test(input.testCommand.trim())) {
    throw new Error(
      'testCommand looks like it carries a shell env-prefix ("VAR=... cmd"). The gate spawns through'
      + ' spawnSync without a shell, where an env prefix is executed as the program name.',
    );
  }
  const concurrency = input.concurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error("maxParallel must be an integer from 1 to 4");
  }
  // Pool slots (openspec shared-workspace-pool): every baked value must be an absolute pool slot
  // path — a leaf is never given a worktree path outside the pool, and a convention-path value
  // passed through leafWorktrees is refused here instead of silently launching in the wrong tree.
  for (const [leafId, value] of Object.entries(input.leafWorktrees ?? {})) {
    if (!POOL_SLOT_PATH_RE.test(slash(String(value)))) {
      throw new Error(
        `leafWorktrees[${leafId}]: "${value}" is not an absolute pool slot path (<poolRoot>/slot-NN); ` +
        'a leaf is never given a worktree path outside the pool',
      );
    }
  }
  const workModels = input.workModels?.length ? input.workModels : ["openai-codex/gpt-6-luna"];
  const reviewerModel = input.reviewerModel ?? "openai-codex/gpt-6-luna";
  if ([...workModels, reviewerModel].some((model) => !/^\S+$/.test(model))) {
    throw new Error("workModels and reviewerModel must contain non-empty model ids without whitespace");
  }
  // full-audit-r8 F1 + se8c remainder F6: the nested flow pins its agent models in agile-focus.json;
  // workModels/reviewerModel are NOT forwarded into it (phase.model is never interpolated). Refuse
  // inputs that contradict the pins, AND refuse the build when the guard itself cannot read or parse
  // the pin source — a guard that cannot parse must never validate nothing and pass models through.
  assertModelPins(input, pinSource ?? path.join(pilotDir, "agile-focus.json"));

  const repo = slash(path.resolve(input.repo));
  assertRelativeGateCommand(input.testCommand, repo);
  const root = campaignWorktreeRoot(repo, input.worktreeRoot);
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
    if (parsed.acceptance) {
      // The Files:/filesHint mechanism is removed entirely (pi-agile-ex4o): the hint no longer
      // gates launch, gate or merge. Duplicate/empty field forms still fail via fieldProblems.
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
    // Pool slot when the launch path leased one for this leaf (epic-campaign launches); the
    // convention path otherwise (tasks-mode, kill switch, non-pooled leaves).
    const poolSlot = input.leafWorktrees?.[leaf.id];
    const worktreeCwd = poolSlot !== undefined ? slash(poolSlot) : slash(path.join(root, leaf.id));
    // The blocker mirror lives beside the worktree, never inside it: focus must not mutate its own
    // worktree through the blocker mirror.
    const blockerDir = slash(path.join(root, `${leaf.id}-blockers`));
    const taskText = [
      leaf.title,
      leaf.description,
      `Acceptance: ${leaf.acceptance}`,
    ].filter(Boolean).join("\n\n");
    const def = buildAgileFocusWorktreeDef({
      issue: leaf.id,
      repoCwd: repo,
      worktreeCwd,
      blockerDir,
      gateCommand: input.testCommand.trim(),
      planSeed: input.planSeed ?? "",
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
      gateCommand: input.testCommand.trim(), taskText, flowSource, scriptCwd: scriptCwdRoot, mergeModel,
      planSeed: input.planSeed ?? "",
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
    // audit r10 A-F3: every phase carrying a merge-lock binding also carries the raised per-call
    // wait budget, so a sibling gate/merge queueing behind a 30-minute hold waits with the
    // campaign budget instead of the 5-minute shared default. (br-owner's lock binding is
    // intentionally inert for phase-runner; the budget pair rides along with it.)
    for (const phase of def.phases) {
      if (phase.run?.some((entry) => entry.startsWith("TF_MVP_MERGE_LOCK=")) && !phase.run.some((entry) => entry.startsWith("TF_MVP_TEST_LOCK_WAIT_MS="))) {
        phase.run.push(`TF_MVP_TEST_LOCK_WAIT_MS=${CAMPAIGN_LOCK_WAIT_MS}`);
      }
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
      id: "epic-land", type: "script", cwd: repo, timeout: 1_800_000,
      // audit r10 A-F3 (work-review blocker): epic-land acquires the master merge lock, so it
      // carries the campaign wait budget too; the phase cap must fit the budget (engine script
      // cap 1_800_000) or the budget is unobservable — the engine would kill the phase before
      // the wait can elapse.
      run: ["node", phaseRunnerScript, "epic-land", repo, epicBranch, `TF_MVP_TASK_ID=${name}`, `TF_MVP_RUN_ID=${tailRunId}`, `TF_MVP_MERGE_LOCK=${repo}/.git/tf-agile-focus-worktree.lock`, `TF_MVP_TEST_LOCK_WAIT_MS=${CAMPAIGN_LOCK_WAIT_MS}`],
      dependsOn: phases.filter((phase) => phase.id.startsWith("leaf-")).map((phase) => phase.id),
    });
  }
  // Campaign-end blocking gate (owner decision 2026-12-18, option d): opt-in through the agile_run
  // option endGate (owner follow-up 2026-12-18: an option, not a bare env variable), off by default.
  // The phase script enables ONLY on its baked --end-gate flag: without it (or when the target repo
  // has no change-based selector) it skips with an explicit line; with it, runs the full gate file
  // set on the merged tree and fails the campaign on red. Enabling conditions: docs/CAMPAIGN.md +
  // AGENTS.md table.
  phases.push({
    id: "campaign-end-gate", type: "script", cwd: repo, timeout: 1_500_000,
    run: ["node", slash(path.join(pilotDir, "campaign", "end-gate.mjs")), repo,
      ...(input.endGate === true ? ["--end-gate"] : [])],
    join: "any",
    dependsOn: epicBranch ? ["epic-land"] : ["campaign-integration"],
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
