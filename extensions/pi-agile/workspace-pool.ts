// workspace-pool.ts — launch-side surface of the shared workspace pool (openspec change
// shared-workspace-pool). Pool-root derivation lives here (the parent ladder and the 12-hex
// repository key are shared with campaignWorktreeRoot); the pool state model (lease records,
// quarantine, growth, release bookkeeping) lives in the runtime module
// docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs, which the git-aware boundary
// (preflight.mjs / cleanup.mjs) and this wrapper both consume — one state model, one shape.
import * as path from "node:path";

import { campaignWorktreeRoot, repoKey } from "./campaign.ts";
import {
  acquireLeafSlot,
  deleteLeaseRecord,
  listSlotNames,
  readLeaseRecord,
  POOL_IDLE_HOURS_DEFAULT,
  POOL_PREFIX,
  POOL_SLOT_PATH_RE,
} from "../../docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs";

export { POOL_SLOT_PATH_RE, POOL_IDLE_HOURS_DEFAULT };

/** Kill switch (plan invariant): the pool is a cache, never the source of truth — TF_MVP_WORKTREE_POOL=0
 *  disables lease acquisition and epic leaves keep today's convention worktree paths. */
export const POOL_ENV = "TF_MVP_WORKTREE_POOL";

const slash = (value: string) => value.replaceAll("\\", "/");

export function poolEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[POOL_ENV]?.trim() !== "0";
}

/** `<parent>/pi-agile-pool-<repoHash12>`: the SAME parent ladder as campaignWorktreeRoot
 *  (TF_MVP_WORKTREE_ROOT parent, else the platform default parent) and the SAME 12-hex repo key.
 *  The parent is taken as the convention root's dirname, so a future ladder change moves both. */
export function poolRoot(repo: string): string {
  const parent = path.dirname(campaignWorktreeRoot(repo));
  return path.resolve(path.join(parent, `${POOL_PREFIX}${repoKey(repo)}`));
}

/** Lease every leaf of an epic campaign into the repository pool BEFORE the def is built:
 *  one distinct slot per leaf (atomic mint — concurrent launches cannot hold the same slot),
 *  growth on exhaustion, idempotent per leaf across relaunches. The returned map is baked into
 *  the def as each leaf's worktreeCwd (buildCampaignDef leafWorktrees); a leaf is never given a
 *  path outside the pool. No git mutation happens here — the git-aware boundary re-verifies the
 *  lease under the prepare lock at runtime. */
export function acquireLeavesForCampaign(input: {
  repo: string;
  leafIds: string[];
  campaign?: string;
  /** Test seam: an explicit pool root (default poolRoot(repo)). */
  root?: string;
  pid?: number;
  now?: number;
  isProcessAlive?: (pid: number) => boolean;
  staleMs?: number;
  log?: (message: string) => void;
}): Record<string, string> {
  const root = path.resolve(input.root ?? poolRoot(input.repo));
  const map: Record<string, string> = {};
  for (const leaf of input.leafIds) {
    const taken = acquireLeafSlot({
      root, leaf,
      pid: input.pid ?? process.pid,
      campaign: input.campaign ?? null,
      ...(input.now !== undefined ? { now: input.now } : {}),
      ...(input.isProcessAlive ? { isProcessAlive: input.isProcessAlive } : {}),
      ...(input.staleMs !== undefined ? { staleMs: input.staleMs } : {}),
      ...(input.log ? { log: input.log } : {}),
    });
    map[leaf] = slash(path.join(root, taken.slot));
  }
  return map;
}

/** Launch-failure cleanup: the leases minted by THIS launch are released back to the free pool
 *  (record removed — the slot was never used, so there is no release baseline to keep). Only
 *  records naming one of the given leaves are touched; a slot held by another leaf survives. */
export function releaseAcquiredLeases(root: string, leafIds: string[]): void {
  const resolved = path.resolve(root);
  const wanted = new Set(leafIds);
  for (const slot of listSlotNames(resolved)) {
    const { record } = readLeaseRecord(resolved, slot);
    if (record?.state === "leased" && typeof record.leaf === "string" && wanted.has(record.leaf)) {
      deleteLeaseRecord(resolved, slot);
    }
  }
}