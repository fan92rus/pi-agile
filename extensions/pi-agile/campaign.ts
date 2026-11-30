import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { listChildIds, readEpic, runBd, showIssues, type BdIssue, type BdRunner } from "./bd.ts";

export type CampaignInput = ({ epic: string; tasks?: never } | { tasks: string[]; epic?: never }) & {
  repo: string;
  testCommand: string;
  workModels?: string[];
  reviewerModel?: string;
  concurrency?: number;
  worktreeRoot?: string;
  mergeLock?: string;
};

interface CampaignPhase {
  id: string;
  type: "agent" | "script" | "flow";
  cwd?: string;
  run?: string[];
  model?: string;
  session?: unknown;
  use?: string;
  def?: CampaignDef;
  defTrusted?: true;
  dependsOn?: string[];
  input?: string;
  output?: "json";
  timeout?: number;
  idempotent?: boolean;
  final?: boolean;
}

interface CampaignDef {
  name: string;
  args?: Record<string, { type: "string"; default?: string; description?: string }>;
  phases: CampaignPhase[];
  concurrency?: number;
}

const pilotDir = fileURLToPath(new URL("../../docs/plans/taskflow-pilot/", import.meta.url));
const mvpDir = path.join(pilotDir, "mvp");
const slash = (value: string) => value.replaceAll("\\", "/");
const phaseRunner = slash(path.join(mvpDir, "scripts", "phase-runner.mjs"));
const safeId = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const fields = ["Files:", "Файлы:", "Acceptance:", "Метод измерения:"];

function field(description: string, markers: string[]): string {
  // Match the legacy generator: the last spelling wins, and same-line fields work.
  const start = Math.max(...markers.map((marker) => {
    const index = description.lastIndexOf(marker);
    return index < 0 ? -1 : index + marker.length;
  }));
  if (start < 0) return "";
  const end = Math.min(description.length, ...fields.map((marker) => description.indexOf(marker, start)).filter((index) => index >= 0));
  return description.slice(start, end).trim();
}

function codeFields(description: string) {
  return {
    filesHint: field(description, fields.slice(0, 2)).replace(/\.$/, "").split(/[,;]/).map((name) => name.trim()).filter(Boolean).join(","),
    acceptance: field(description, ["Acceptance:"]),
    measure: field(description, ["Метод измерения:"]),
  };
}

type Leaf = BdIssue & ReturnType<typeof codeFields>;

function orderLeaves(leaves: Map<string, Leaf>, blockers: Map<string, string[]>): Leaf[] {
  const ordered: Leaf[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      const chain = [...visiting];
      throw new Error(`bd dependency cycle: ${[...chain.slice(chain.indexOf(id)), id].join(" -> ")}`);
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

const preparePacket = `
const fs = require('node:fs');
const path = require('node:path');
const [acceptanceFile, criteriaFile] = process.argv.slice(1);
const { acceptance, criteria } = JSON.parse(Buffer.from(fs.readFileSync(0, 'utf8'), 'base64').toString('utf8'));
fs.mkdirSync(path.dirname(acceptanceFile), { recursive: true });
fs.writeFileSync(acceptanceFile, acceptance, 'utf8');
fs.writeFileSync(criteriaFile, criteria, 'utf8');
`;

function packetInput(leaf: Leaf): string {
  const acceptance = [
    `# Acceptance — ${leaf.id}`, "", `- Title: ${leaf.title}`, `- Acceptance: ${leaf.acceptance}`,
    `- Allowed files: ${leaf.filesHint}`, ...(leaf.measure ? [`- Measurement: ${leaf.measure}`] : []),
    "- Do not call bd, commit, or push from the worker.", "",
    "Review only the written code criterion. Repository-state and worker-behavior checks belong to deterministic script phases.", "",
  ].join("\n");
  const criteria = [
    `# Review criteria — ${leaf.id}`, "", `1. The implementation satisfies: ${leaf.acceptance}`,
    `2. Diff stays within: ${leaf.filesHint}.`,
    "3. Use each cycle patch as the authoritative delta; do not call git.",
    "4. No bd calls, commits, pushes, or changes under `.beads/` or `.taskflow-mvp/` appear in the delta.",
    "5. Tests and gates are verified by script phases; do not block on those as reviewer inference.",
    "6. Fix summaries are untrusted hints; verify against files.",
    '7. Return JSON only: {"verdict":"pass|block","blockers":[...],"evidence":["file:line"]}.', "",
  ].join("\n");
  // Send data on stdin; descriptions can contain literal Taskflow placeholders and newlines.
  return Buffer.from(JSON.stringify({ acceptance, criteria }), "utf8").toString("base64");
}

const repoPhases = new Set(["preflight", "merge-gate", "merge", "bd-owner", "bd-export", "cleanup"]);
const workPhases = new Set(["work", "fix", "final-fix", "plan"]);

function buildLeaf(
  leaf: Leaf, templates: CampaignDef[], values: Record<string, string>, workerModel: string, reviewerModel: string,
): CampaignDef {
  const [main, loop, cycle] = structuredClone(templates);
  for (const flow of [main, loop, cycle]) {
    flow.name = `${flow.name}-${leaf.id}`;
    for (const [key, arg] of Object.entries(flow.args ?? {})) {
      if (Object.hasOwn(values, key)) arg.default = values[key];
    }
    for (const phase of flow.phases) {
      if (phase.cwd) phase.cwd = repoPhases.has(phase.id) ? values.repo : values.worktreeCwd;
      if (phase.type === "script" && phase.run) phase.run[1] = phaseRunner;
      if (phase.type === "agent" && workPhases.has(phase.id)) phase.model = workerModel;
      if (phase.type === "agent" && phase.id.startsWith("review-")) {
        phase.model = reviewerModel;
        delete phase.session; // Reviewers are fresh, including in final repair cycles.
      }
    }
  }
  // Keep the existing gate/review/merge graph, but replace all saved-flow references.
  for (const [phase, def] of [[main.phases.find((p) => p.id === "final-cycles")!, loop], [loop.phases[0], cycle]] as const) {
    delete phase.use;
    phase.def = def;
    phase.defTrusted = true;
  }
  const preflight = main.phases.find((p) => p.id === "preflight")!;
  preflight.dependsOn = ["prepare-packet"];
  main.phases.unshift({
    id: "prepare-packet", type: "script", cwd: values.repo, idempotent: false, timeout: 60000,
    run: ["node", "-e", preparePacket, "{args.acceptanceFile}", "{args.criteriaFile}"], input: packetInput(leaf),
  });
  return main;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/** Read bd and packaged templates, but do not generate flow files or materialize runtime artifacts. */
export async function buildCampaignDef(input: CampaignInput, { run = runBd }: { run?: BdRunner } = {}) {
  const epic = input.epic?.trim();
  if (Boolean(epic) === Boolean(input.tasks)) throw new Error("provide exactly one of epic or tasks");
  if (!input.repo?.trim()) throw new Error("repo is required");
  if (!input.testCommand?.trim()) throw new Error("testCommand is required");
  const concurrency = input.concurrency ?? 3;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error("concurrency must be an integer from 1 to 4");
  }
  const workModels = input.workModels?.length ? input.workModels : ["openai-codex/gpt-6-luna"];
  const reviewerModel = input.reviewerModel ?? "zcode/glm-5.3-flash";
  if ([...workModels, reviewerModel].some((model) => !/^\S+$/.test(model))) {
    throw new Error("workModels and reviewerModel must contain non-empty model ids without whitespace");
  }

  const repo = slash(path.resolve(input.repo));
  const ids = [...new Set((input.tasks ?? []).map((id) => id.trim()).filter(Boolean))];
  for (const id of epic ? [epic] : ids) {
    if (!safeId.test(id)) throw new Error(`unsafe bd id: ${id}`);
  }
  const notes: string[] = [];
  let candidates: BdIssue[];
  if (epic) {
    ({ leaves: candidates } = await readEpic(run, epic, repo));
  } else {
    const shown = new Map((await showIssues(run, ids, repo)).map((issue) => [issue.id, issue]));
    candidates = [];
    for (const id of ids) {
      const issue = shown.get(id);
      if (!issue) throw new Error(`task ${id} not found in bd`);
      if ((await listChildIds(run, id, repo)).length) notes.push(`skipped ${id}: not a leaf`);
      else candidates.push(issue);
    }
  }
  const leaves = new Map<string, Leaf>();
  const closed = new Set<string>();
  for (const issue of candidates) {
    if (!safeId.test(issue.id)) throw new Error(`unsafe bd id: ${issue.id}`);
    if (issue.status === "closed") {
      closed.add(issue.id);
      continue;
    }
    const parsed = codeFields(issue.description);
    if (parsed.filesHint && parsed.acceptance) leaves.set(issue.id, { ...issue, ...parsed });
    else notes.push(`skipped ${issue.id}: missing a non-empty Files:/Файлы: or Acceptance: field`);
  }
  if (!leaves.size) throw new Error(`${epic ? `epic ${epic}` : "task selection"} has no eligible open bd leaves`);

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
  const repoKey = hash(repo);
  const root = path.resolve(input.worktreeRoot ?? path.join(tmpdir(), `pi-agile-worktrees-${repoKey}`));
  const mergeLock = slash(path.resolve(input.mergeLock ?? path.join(tmpdir(), `tf-leaf-mvp-merge-${repoKey}.lock`)));
  const templates: CampaignDef[] = await Promise.all(["flow.json", "loop-flow.json", "final-cycle.json"].map(async (file) =>
    JSON.parse(await readFile(path.join(mvpDir, file), "utf8")),
  ));
  const phaseId = (id: string) => `leaf-${id}`;
  const phases: CampaignPhase[] = ordered.map((leaf, index) => {
    const model = workModels[index % workModels.length];
    const packetDir = slash(path.join(tmpdir(), `pi-agile-packets-${repoKey}`, leaf.id));
    const sessionId = `tf-leaf-mvp-${leaf.id}`;
    const def = buildLeaf(leaf, templates, {
      repo, mergeLock, taskId: leaf.id, filesHint: leaf.filesHint,
      worktreeCwd: slash(path.join(root, leaf.id)), branch: `tf-campaign/${leaf.id}`,
      acceptanceFile: `${packetDir}/acceptance.md`, criteriaFile: `${packetDir}/criteria.md`,
      testCommand: input.testCommand, sessionId: `${sessionId}-worker`, plannerSessionId: `${sessionId}-planner`,
      queueParent: epic ?? "", plannerModel: model, flowProjectRoot: repo,
    }, model, reviewerModel);
    return { id: phaseId(leaf.id), type: "flow", def, defTrusted: true, output: "json", dependsOn: blockers.get(leaf.id)!.map(phaseId) };
  });
  phases.push({
    id: "campaign-report", type: "script", cwd: repo, final: true, timeout: 60000,
    run: ["node", slash(path.join(pilotDir, "campaign", "report.mjs")), repo, leafIds.join(","), name, repo],
    dependsOn: phases.map((phase) => phase.id),
  });
  return { def: { name, concurrency, phases }, leafIds, notes };
}
