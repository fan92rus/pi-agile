// workspace-pool.test.mjs — pins for the shared workspace pool (openspec change
// shared-workspace-pool): pool-root naming on the campaign worktree-root ladder, slot
// naming/enum, atomic lease minting, reclaim/quarantine semantics, growth on exhaustion,
// release records, the repository-declared dependency cache, and the prune-scan exclusion.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

import {
  POOL_PREFIX, isPoolSlotPath, poolRootFor, listSlotNames, nextSlotName,
  readLeaseRecord, mintLease, updateLeaseRecord, deleteLeaseRecord, markQuarantine,
  releaseSlotRecord, acquireLeafSlot, readDepcache, isSuccessRetentionReason,
  POOL_SLOT_PATH_RE,
} from '../docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs';
import { poolEnabled, poolRoot, acquireLeavesForCampaign } from '../extensions/pi-agile/workspace-pool.ts';
import { campaignWorktreeRoot } from '../extensions/pi-agile/campaign.ts';
import { defaultRoots } from '../scripts/prune-worktrees.mjs';

const slash = (value) => value.replaceAll('\\', '/');
const expectedKey = (repo) => createHash('sha256').update(slash(path.resolve(repo))).digest('hex').slice(0, 12);

const tempRoot = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `swp-${name}-`));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const withEnv = async (overrides, fn) => {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return await fn(); } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

// --- Requirement: the pool root sits outside the worktree prune scan (naming ladder) ---

test('pool root: TF_MVP_WORKTREE_ROOT parent carries the pool prefix and the same 12-hex repo key', () => {
  const parent = tempRoot('envparent');
  return withEnv({ TF_MVP_WORKTREE_ROOT: parent }, () => {
    const root = poolRoot('D:/repo/x');
    assert.equal(root, path.resolve(path.join(parent, `${POOL_PREFIX}${expectedKey('D:/repo/x')}`)));
    assert.match(path.basename(root), /^pi-agile-pool-[0-9a-f]{12}$/);
    // The prefix stays distinct from the prune scan prefix.
    assert.ok(!path.basename(root).startsWith('pi-agile-worktrees-'));
  });
});

test('pool root: same parent ladder and same repo key as campaignWorktreeRoot (platform default rung)', () => {
  return withEnv({ TF_MVP_WORKTREE_ROOT: undefined }, () => {
    const repo = 'D:/repo/ladder';
    const convention = campaignWorktreeRoot(repo);
    const pool = poolRoot(repo);
    // Same parent (whichever rung the ladder took) and the same 12-hex key suffix.
    assert.equal(path.dirname(pool), path.dirname(convention));
    assert.equal(path.basename(pool), `${POOL_PREFIX}${expectedKey(repo)}`);
    assert.ok(convention.includes(expectedKey(repo)));
  });
});

test('pool kill switch: enabled by default, TF_MVP_WORKTREE_POOL=0 disables', () => {
  return withEnv({ TF_MVP_WORKTREE_POOL: undefined }, () => {
    assert.equal(poolEnabled(), true);
    process.env.TF_MVP_WORKTREE_POOL = '0';
    assert.equal(poolEnabled(), false);
    process.env.TF_MVP_WORKTREE_POOL = '1';
    assert.equal(poolEnabled(), true);
    process.env.TF_MVP_WORKTREE_POOL = '';
    assert.equal(poolEnabled(), true, 'empty value is unset, not a kill');
  });
});

test('isPoolSlotPath: structural detection of <poolRoot>/slot-NN, nothing else', () => {
  const key = 'abcdef123456';
  assert.equal(isPoolSlotPath('C:\\worktrees\\pi-agile-pool-abcdef123456\\slot-00'), true);
  assert.equal(isPoolSlotPath('/worktrees/pi-agile-pool-abcdef123456/slot-12'), true);
  assert.equal(isPoolSlotPath('/worktrees/pi-agile-worktrees-abcdef123456/slot-00'), false, 'convention root is not a pool');
  assert.equal(isPoolSlotPath('/worktrees/pi-agile-pool-abcdef1234/slot-00'), false, 'repo key must be 12 hex');
  assert.equal(isPoolSlotPath('/worktrees/pi-agile-pool-abcdef123456/leaf-abc'), false, 'only slot-NN children');
  assert.equal(isPoolSlotPath('/worktrees/pi-agile-pool-abcdef123456'), false, 'the root itself is not a slot');
  assert.equal(isPoolSlotPath('C:\\Temp\\pi-agile-worktrees-key\\pi-agile-123'), false);
});

test('pool slot path shape: absolute pool-slot paths match, convention paths do not', () => {
  assert.ok(POOL_SLOT_PATH_RE.test('C:/worktrees/pi-agile-pool-abcdef123456/slot-00'));
  assert.ok(POOL_SLOT_PATH_RE.test('/worktrees/pi-agile-pool-abcdef123456/slot-07'));
  assert.ok(!POOL_SLOT_PATH_RE.test('C:/worktrees/pi-agile-worktrees-abcdef123456/pi-agile-1'));
  assert.ok(!POOL_SLOT_PATH_RE.test('relative/pi-agile-pool-abcdef123456/slot-00'));
  assert.ok(!POOL_SLOT_PATH_RE.test('/x/pi-agile-pool-ZZZZZZZZZZZZ/slot-00'));
});

// --- Slot naming and enumeration ---

test('slot naming: slot-00..slot-NN, sorted enum, next index grows past the max', () => {
  const root = tempRoot('slots');
  fs.mkdirSync(path.join(root, 'slot-03'), { recursive: true });
  fs.mkdirSync(path.join(root, 'slot-00'), { recursive: true });
  fs.writeFileSync(path.join(root, 'leases'), ''); // a file, not a slot dir: ignored
  assert.deepEqual(listSlotNames(root), ['slot-00', 'slot-03']);
  assert.equal(nextSlotName(root), 'slot-04');
  assert.equal(nextSlotName(tempRoot('empty')), 'slot-00');
  assert.equal(poolRootFor(path.join(root, 'slot-00')), path.resolve(root));
});

// --- Lease record: atomic mint, read, update, quarantine ---

test('mint is atomic: the second minter of the same slot loses and does not clobber', () => {
  const root = tempRoot('mint');
  fs.mkdirSync(path.join(root, 'slot-00'), { recursive: true });
  assert.equal(mintLease(root, 'slot-00', { leaf: 'leaf-a', pid: process.pid, campaign: 'c1' }), true);
  assert.equal(mintLease(root, 'slot-00', { leaf: 'leaf-b', pid: process.pid, campaign: 'c2' }), false);
  const { record, error } = readLeaseRecord(root, 'slot-00');
  assert.equal(error, undefined);
  assert.equal(record.leaf, 'leaf-a', 'the losing minter did not clobber the winner');
  assert.equal(record.state, 'leased');
});

test('readLeaseRecord: absent slot yields no record and no error; corrupt JSON is reported', () => {
  const root = tempRoot('read');
  const absent = readLeaseRecord(root, 'slot-00');
  assert.equal(absent.record, null);
  assert.equal(absent.error, undefined);
  fs.mkdirSync(path.join(root, 'leases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'leases', 'slot-01.json'), '{not json');
  const corrupt = readLeaseRecord(root, 'slot-01');
  assert.equal(corrupt.record, null);
  assert.ok(corrupt.error, 'corrupt record is reported, not swallowed');
});

test('quarantine marking keys on a reason and survives later record updates', () => {
  const root = tempRoot('quarantine');
  fs.mkdirSync(path.join(root, 'slot-00'), { recursive: true });
  markQuarantine(root, 'slot-00', 'diagnostic-retention');
  let { record } = readLeaseRecord(root, 'slot-00');
  assert.equal(record.quarantined, true);
  assert.equal(record.quarantineReason, 'diagnostic-retention');
  // A record update (e.g. a later release bookkeeping) must not silently un-quarantine.
  updateLeaseRecord(root, 'slot-00', { state: 'released', releasedAt: 123 });
  ({ record } = readLeaseRecord(root, 'slot-00'));
  assert.equal(record.quarantined, true);
  assert.equal(record.quarantineReason, 'diagnostic-retention');
  deleteLeaseRecord(root, 'slot-00');
  assert.equal(readLeaseRecord(root, 'slot-00').record, null);
});

// --- acquireLeafSlot: reuse, growth, reclaim, quarantine-skip, idempotence ---

const alivePid = { isProcessAlive: () => true };

test('acquisition mints slot-00 first, grows to slot-01 on exhaustion, never reuses a held slot', () => {
  const root = tempRoot('acquire');
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: process.pid, campaign: 'c1', ...alivePid });
  assert.equal(a.slot, 'slot-00');
  assert.equal(a.created, true);
  const b = acquireLeafSlot({ root, leaf: 'leaf-b', pid: process.pid, campaign: 'c1', ...alivePid });
  assert.equal(b.slot, 'slot-01', 'no unleased slot -> a new slot is created');
  assert.equal(b.created, true);
  // leaf-a re-acquiring is idempotent: same slot, no second mint, no collision.
  const again = acquireLeafSlot({ root, leaf: 'leaf-a', pid: process.pid, campaign: 'c1', ...alivePid });
  assert.equal(again.slot, 'slot-00');
  assert.equal(again.created, false);
  // A third distinct leaf grows again; slot-00/slot-01 are held and never handed out.
  const c = acquireLeafSlot({ root, leaf: 'leaf-c', pid: process.pid, campaign: 'c2', ...alivePid });
  assert.equal(c.slot, 'slot-02');
});

test('a released slot is reusable: the next leaf acquires it instead of creating a new one', () => {
  const root = tempRoot('release-reuse');
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: process.pid, ...alivePid });
  releaseSlotRecord(root, a.slot, { baseSha: 'abc123', now: Date.now() });
  const { record } = readLeaseRecord(root, a.slot);
  assert.equal(record.state, 'released');
  assert.equal(record.baseSha, 'abc123');
  const b = acquireLeafSlot({ root, leaf: 'leaf-b', pid: process.pid, ...alivePid });
  assert.equal(b.slot, a.slot, 'the released slot serves the next leaf');
  assert.equal(b.created, false);
  const taken = readLeaseRecord(root, a.slot).record;
  assert.equal(taken.leaf, 'leaf-b');
  assert.equal(taken.state, 'leased');
  assert.equal(taken.baseSha, 'abc123', 'the release baseline survives re-lease for the anomaly check');
});

test('a dead owner\'s lease is reclaimed; a live owner\'s young lease is skipped', () => {
  const root = tempRoot('reclaim');
  // Pid-aware liveness: owner 4242 is dead, every other owner (incl. this process) is alive.
  const owner4242Dead = { isProcessAlive: (pid) => pid !== 4242 };
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: 4242, ...owner4242Dead });
  // Owner dead -> the slot becomes available again to another leaf.
  const b = acquireLeafSlot({ root, leaf: 'leaf-b', pid: process.pid, ...owner4242Dead });
  assert.equal(b.slot, a.slot, 'dead owner: reclaimed, not grown');
  assert.equal(readLeaseRecord(root, a.slot).record.leaf, 'leaf-b');
  // Live owner, young lease, different leaf -> skipped, growth happens instead.
  const c = acquireLeafSlot({ root, leaf: 'leaf-c', pid: 5555, ...owner4242Dead, now: Date.now() });
  assert.notEqual(c.slot, a.slot);
});

test('an aged lease whose owner is alive is quarantined, never handed to another leaf', () => {
  const root = tempRoot('aged');
  const stale = 9 * 60 * 60 * 1000; // 9 h > the 8 h default staleness threshold
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: 4242, ...alivePid, now: Date.now() - stale });
  const b = acquireLeafSlot({ root, leaf: 'leaf-b', pid: process.pid, ...alivePid });
  assert.notEqual(b.slot, a.slot, 'the aged live-owner slot is not handed out');
  const { record } = readLeaseRecord(root, a.slot);
  assert.equal(record.quarantined, true);
  assert.match(record.quarantineReason, /stale/i);
  // Quarantined slots are skipped by every later acquisition.
  const c = acquireLeafSlot({ root, leaf: 'leaf-c', pid: process.pid, ...alivePid });
  assert.notEqual(c.slot, a.slot);
});

test('a quarantined slot is never leased: acquisition skips it even in released state', () => {
  const root = tempRoot('quarantine-skip');
  // A diagnostic retention quarantines the slot (release bookkeeping alone must not un-quarantine
  // it): the takeover-of-released path has to respect the marker, or a diagnostic slot is leased.
  markQuarantine(root, 'slot-00', 'diagnostic-retention');
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: process.pid, ...alivePid });
  assert.equal(a.slot, 'slot-01', 'the quarantined slot-00 is skipped, not taken over');
  assert.equal(readLeaseRecord(root, 'slot-00').record.leaf, null, 'the quarantined record is untouched');
});

test('a corrupt lease record quarantines its slot instead of being handed out', () => {
  const root = tempRoot('corrupt');
  fs.mkdirSync(path.join(root, 'slot-00'), { recursive: true });
  fs.mkdirSync(path.join(root, 'leases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'leases', 'slot-00.json'), '{broken');
  const a = acquireLeafSlot({ root, leaf: 'leaf-a', pid: process.pid, ...alivePid });
  assert.equal(a.slot, 'slot-01', 'the corrupt slot is quarantined and skipped; growth serves the leaf');
  assert.equal(readLeaseRecord(root, 'slot-00').record.quarantined, true);
});

// --- TS launch-side wrapper: per-leaf map, pool-shaped absolute paths only ---

test('acquireLeavesForCampaign bakes one distinct pool-slot path per leaf', () => {
  // The injected root carries the pool-root naming, so the baked paths pass the shape guards.
  const root = path.join(tempRoot('campaign-map'), `${POOL_PREFIX}${expectedKey('D:/repo/x')}`);
  const map = acquireLeavesForCampaign({ repo: 'D:/repo/x', leafIds: ['pi-agile-1', 'pi-agile-2', 'pi-agile-3'], root });
  assert.deepEqual(Object.keys(map).sort(), ['pi-agile-1', 'pi-agile-2', 'pi-agile-3']);
  const slots = Object.values(map);
  assert.equal(new Set(slots).size, 3, 'one slot per leaf, never shared within a launch');
  for (const slotPath of slots) {
    assert.ok(path.isAbsolute(slotPath), slotPath);
    assert.ok(POOL_SLOT_PATH_RE.test(slotPath), slotPath);
    assert.ok(isPoolSlotPath(slotPath), slotPath);
  }
  // Idempotent across calls: the same leaf keeps its slot.
  const again = acquireLeavesForCampaign({ repo: 'D:/repo/x', leafIds: ['pi-agile-1'], root });
  assert.equal(again['pi-agile-1'], map['pi-agile-1']);
});

// --- Requirement: a released slot keeps only the declared dependency cache ---

test('dependency cache declaration: .taskflow/depcache lists surviving paths; absent declares nothing', () => {
  const worktree = tempRoot('depcache');
  assert.deepEqual(readDepcache(worktree), []);
  fs.mkdirSync(path.join(worktree, '.taskflow'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.taskflow', 'depcache'), '# comment\n.dart_tool/\n\nbuild/\n');
  assert.deepEqual(readDepcache(worktree), ['.dart_tool/', 'build/']);
});

test('success retention reasons are distinguished from failure reasons', () => {
  assert.equal(isSuccessRetentionReason('focus-success-pending-integration'), true);
  assert.equal(isSuccessRetentionReason('focus-failed'), false);
  assert.equal(isSuccessRetentionReason(''), false);
  assert.equal(isSuccessRetentionReason(undefined), false);
});

// --- Requirement: the pool root sits outside the worktree prune scan ---

test('prune scan never discovers a pool root: pi-agile-pool- entries are not convention roots', () => {
  const dir = (name) => ({ name, isDirectory: () => true });
  const found = defaultRoots({
    platform: 'win32',
    systemDrive: 'C:',
    tmpdir: '/legacy-tmp',
    read: (parent) => {
      if (parent === path.join('C:\\', 'worktrees')) return [dir('pi-agile-pool-aaa111bbb222'), dir('pi-agile-worktrees-ccc333ddd444')];
      if (parent === 'C:\\') return [dir('pi-agile-pool-eee555fff666')];
      if (parent === '/legacy-tmp') return [dir('pi-agile-pool-aaa111bbb222'), dir('pi-agile-worktrees-ggg777hhh888')];
      return [];
    },
  });
  const normalized = found.map((root) => root.replaceAll('\\', '/'));
  assert.ok(normalized.some((root) => root.endsWith('pi-agile-worktrees-ccc333ddd444')));
  assert.ok(normalized.some((root) => root.endsWith('pi-agile-worktrees-ggg777hhh888')));
  for (const root of normalized) {
    assert.ok(!root.includes('pi-agile-pool-'), `prune discovered a pool root: ${root}`);
  }
});
// --- Increment 2: launch-path lease wiring (epic-gated, before the def is built) ---

import { buildCampaignDef, resolveEpicLeafIds } from '../extensions/pi-agile/campaign.ts';
import { prepareEpicPoolLeases, reconcilePoolLeases, runLaunch } from '../extensions/pi-agile/launch.ts';

const swpRows = [
  { id: 'swp-epic', title: 'Epic', status: 'open', description: 'Epic body' },
  { id: 'swp-1', title: 'One', status: 'open', description: 'Acceptance: one passes' },
  { id: 'swp-2', title: 'Two', status: 'open', description: 'Goal only, no acceptance field' },
  { id: 'swp-3', title: 'Three', status: 'closed', description: 'Acceptance: done' },
  { id: 'swp-4', title: 'Four', status: 'open', description: 'Acceptance: four' },
  { id: 'swp-4a', title: 'Four-a', status: 'open', description: 'Acceptance: nested' },
];
const swpChildren = { 'swp-epic': ['swp-1', 'swp-2', 'swp-3', 'swp-4'], 'swp-4': ['swp-4a'] };

function mockBr(rows = swpRows, children = swpChildren) {
  const parentOf = new Map(Object.entries(children).flatMap(([parent, kids]) => kids.map((id) => [id, parent])));
  return async (args) => {
    if (args[0] === 'show') return JSON.stringify(rows.filter((item) => args.slice(1, -1).includes(item.id)));
    assert.deepEqual(args, ['list', '--all', '--json']);
    return JSON.stringify(rows.map((row) => ({ ...row, parent: parentOf.get(row.id) })));
  };
}

const swpRepo = path.join(os.tmpdir(), 'swp-launch-repo');
const poolSlot = (slot) => `C:/pool/${POOL_PREFIX}abcdef123456/${slot}`;

test('resolveEpicLeafIds mirrors builder eligibility: skips closed, no-acceptance and non-leaf children', async () => {
  const ids = await resolveEpicLeafIds(mockBr(), 'swp-epic', swpRepo);
  assert.deepEqual(ids, ['swp-1']);
});

test('epic leaf defs bake the pool slot path as worktreeCwd (leafWorktrees override)', async () => {
  const { def } = await buildCampaignDef({
    epic: 'swp-epic', repo: swpRepo, testCommand: 'npm test',
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    worktreeRoot: path.join(os.tmpdir(), 'swp-convention-root'),
    leafWorktrees: { 'swp-1': poolSlot('slot-00') },
  }, { run: mockBr() });
  const leafPhases = def.phases.filter((phase) => phase.type === 'flow');
  assert.equal(leafPhases.length, 1);
  const args = leafPhases[0].def.args;
  assert.equal(args.issue.default, 'swp-1');
  assert.equal(args.worktreeCwd.default, poolSlot('slot-00'), 'the slot path is baked, not the convention path');
  // The epic worktree itself is NOT pooled (out of scope): it keeps the convention root.
  const epicPrepare = def.phases.find((phase) => phase.id === 'epic-prepare');
  assert.ok(epicPrepare);
});

test('buildCampaignDef refuses a leafWorktrees value that is not an absolute pool slot path', async () => {
  const base = {
    epic: 'swp-epic', repo: swpRepo, testCommand: 'npm test',
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
    worktreeRoot: path.join(os.tmpdir(), 'swp-convention-root'),
  };
  await assert.rejects(
    buildCampaignDef({ ...base, leafWorktrees: { 'swp-1': 'C:/pool/pi-agile-worktrees-abcdef123456/swp-1' } }, { run: mockBr() }),
    /pool slot path/,
  );
  await assert.rejects(
    buildCampaignDef({ ...base, leafWorktrees: { 'swp-1': 'pool/pi-agile-pool-abcdef123456/slot-00' } }, { run: mockBr() }),
    /pool slot path/,
  );
});

test('without leafWorktrees the convention path stands: tasks-mode and kill-switched epic keep today\'s worktree derivation', async () => {
  const worktreeRoot = path.join(os.tmpdir(), 'swp-convention-root');
  const tasks = await buildCampaignDef({
    tasks: ['swp-1'], repo: swpRepo, testCommand: 'npm test', worktreeRoot,
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
  }, { run: mockBr() });
  const tasksLeaf = tasks.def.phases.find((phase) => phase.type === 'flow');
  assert.equal(tasksLeaf.def.args.worktreeCwd.default, slash(path.join(worktreeRoot, 'swp-1')));
  const epic = await buildCampaignDef({
    epic: 'swp-epic', repo: swpRepo, testCommand: 'npm test', worktreeRoot,
    workModels: ['vllm-router/qwen4-35b-a3b'], reviewerModel: 'vllm-router/qwen4-35b-a3b',
  }, { run: mockBr() });
  const epicLeaf = epic.def.phases.find((phase) => phase.type === 'flow');
  assert.equal(epicLeaf.def.args.worktreeCwd.default, slash(path.join(worktreeRoot, 'swp-1')));
});

test('prepareEpicPoolLeases: kill switch off returns undefined; on, leases every eligible leaf into the pool', async () => {
  const root = path.join(tempRoot('prepare'), `${POOL_PREFIX}${expectedKey(swpRepo)}`);
  // Hold slot-00 for another leaf (live, young owner) BEFORE any acquire: the acquisition must
  // skip it and grow the pool instead of handing out a held slot.
  fs.mkdirSync(path.join(root, 'slot-00'), { recursive: true });
  mintLease(root, 'slot-00', { leaf: 'other-leaf', pid: process.pid, campaign: 'other' });
  const off = await withEnv({ TF_MVP_WORKTREE_POOL: '0' }, () =>
    prepareEpicPoolLeases({ repo: swpRepo, epic: 'swp-epic', run: mockBr(), root }));
  assert.equal(off, undefined, 'TF_MVP_WORKTREE_POOL=0 disables the pool (today\'s behavior)');
  const on = await withEnv({ TF_MVP_WORKTREE_POOL: undefined }, () =>
    prepareEpicPoolLeases({ repo: swpRepo, epic: 'swp-epic', run: mockBr(), root }));
  assert.ok(on);
  assert.deepEqual(on.leafWorktrees, { 'swp-1': slash(path.join(root, 'slot-01')) });
  // Staleness threshold env: with the default 8h, a 9h-old live-owner lease is quarantined on the
  // scan; raising the threshold to 24h leaves it untouched (skipped as young, growth serves the leaf).
  const root2 = path.join(tempRoot('prepare-stale'), `${POOL_PREFIX}${expectedKey(swpRepo)}`);
  fs.mkdirSync(path.join(root2, 'slot-00'), { recursive: true });
  updateLeaseRecord(root2, 'slot-00', { leaf: 'other-leaf', pid: process.pid, state: 'leased', acquiredAt: Date.now() - 9 * 3600 * 1000 });
  await withEnv({ TF_MVP_WORKTREE_POOL: undefined, TF_MVP_POOL_LEASE_STALE_HOURS: undefined }, () =>
    prepareEpicPoolLeases({ repo: swpRepo, epic: 'swp-epic', run: mockBr(), root: root2 }));
  assert.equal(readRec(root2, 'slot-00').record.quarantined, true, 'default 8h: the 9h-old live-owner lease is quarantined');
  updateLeaseRecord(root2, 'slot-00', { quarantined: false, quarantineReason: null, acquiredAt: Date.now() - 9 * 3600 * 1000 });
  await withEnv({ TF_MVP_WORKTREE_POOL: undefined, TF_MVP_POOL_LEASE_STALE_HOURS: '24' }, () =>
    prepareEpicPoolLeases({ repo: swpRepo, epic: 'swp-epic', run: mockBr(), root: root2 }));
  assert.equal(readRec(root2, 'slot-00').record.quarantined, false, '24h threshold: the 9h-old lease is skipped, not quarantined');
});

test('reconcilePoolLeases releases leases the builder skipped and refuses to build leaves without one', async () => {
  const root = path.join(tempRoot('reconcile'), `${POOL_PREFIX}${expectedKey(swpRepo)}`);
  mintLease(root, 'slot-00', { leaf: 'swp-1', pid: process.pid });
  mintLease(root, 'slot-01', { leaf: 'swp-2', pid: process.pid });
  const kept = reconcilePoolLeases({
    root, leafWorktrees: { 'swp-1': poolSlot('slot-00'), 'swp-2': poolSlot('slot-01') }, builtLeafIds: ['swp-1'],
  });
  assert.deepEqual(kept, { 'swp-1': poolSlot('slot-00') });
  assert.equal(readLeaseRecord(root, 'slot-01').record, null, 'the skipped leaf\'s lease is released back');
  assert.equal(readLeaseRecord(root, 'slot-00').record.leaf, 'swp-1');
  // A built leaf WITHOUT a lease: no silent fallback — release everything and fail.
  mintLease(root, 'slot-02', { leaf: 'swp-9', pid: process.pid });
  assert.throws(() => reconcilePoolLeases({
    root, leafWorktrees: { 'swp-9': poolSlot('slot-02') }, builtLeafIds: ['swp-9', 'swp-1'],
  }), /pool lease|no pool/i);
  assert.equal(readLeaseRecord(root, 'slot-02').record, null, 'every acquired lease is released on the refusal');
});

test('runLaunch bakes pool slots into the launched def for epic campaigns (hermetic pool root)', async () => {
  const parent = tempRoot('e2e-parent');
  const launched = [];
  const host = { listRuns: () => [], launch: async (request) => { launched.push(request); return { runId: 'run-swp', state: { runId: 'run-swp', status: 'running' } }; } };
  const result = await withEnv({ TF_MVP_WORKTREE_ROOT: parent, TF_MVP_WORKTREE_POOL: undefined }, () =>
    runLaunch({ epic: 'swp-epic', testCommand: 'npm test', attachUi: false }, {
      cwd: swpRepo, run: mockBr(), pruneScript: path.resolve(process.cwd(), 'tests/fixtures/noop-prune.mjs'),
      getHost: () => host,
    }));
  assert.equal(result.runId, 'run-swp');
  assert.equal(launched.length, 1);
  const leafPhases = launched[0].define.phases.filter((phase) => phase.type === 'flow');
  assert.ok(leafPhases.length >= 1);
  const poolRootDir = path.join(parent, `${POOL_PREFIX}${expectedKey(swpRepo)}`);
  for (const phase of leafPhases) {
    const baked = phase.def.args.worktreeCwd.default;
    assert.ok(POOL_SLOT_PATH_RE.test(baked), baked);
    assert.ok(slash(path.dirname(baked)).startsWith(slash(poolRootDir)), `${baked} outside the pool root`);
  }
  // The leases are recorded in the pool root: one record per leaf, naming the leaf.
  const records = listLeavesUnder(poolRootDir);
  assert.ok(records.length >= 1);
  fs.rmSync(parent, { recursive: true, force: true });
});

function listLeavesUnder(root) {
  const leases = path.join(root, 'leases');
  if (!fs.existsSync(leases)) return [];
  return fs.readdirSync(leases).filter((file) => file.endsWith('.json'));
}

// --- Increment 3: runtime release + acquire semantics (real git fixtures) ---

import { initRepo } from './fixtures/preflight-worktree-helpers.mjs';
import { acquireWorkspace, releasePoolSlot } from '../docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs';
import { readLeaseRecord as readRec } from '../docs/plans/taskflow-pilot/mvp/scripts/workspace-pool.mjs';

function poolFixture(name, leaf = 'leaf-x') {
  const { repo, git, sha } = initRepo(tempRoot(name));
  // Repository-declared dependency cache: .dart_tool survives release, build output does not.
  fs.mkdirSync(path.join(repo, '.taskflow'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.taskflow', 'depcache'), '.dart_tool/\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.dart_tool/\n');
  git(['add', '.taskflow', '.gitignore']);
  git(['commit', '-qm', 'declare depcache']);
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const root = path.join(path.dirname(repo), `${POOL_PREFIX}${expectedKey(repo)}`);
  const slot = path.join(root, 'slot-00');
  fs.mkdirSync(root, { recursive: true });
  const branch = `tf-${leaf}`;
  assert.equal(git(['worktree', 'add', '-b', branch, slot, 'HEAD']).status, 0, 'fixture worktree add');
  mintLease(root, 'slot-00', { leaf, pid: process.pid, campaign: 'c' });
  return { repo, git, sha, head, root, slot, branch, leaf };
}

const write = (file, text) => fs.writeFileSync(file, text);
const read = (file) => fs.readFileSync(file, 'utf8');

test('releasePoolSlot: tracked reset, branch deleted, directory kept, declared cache survives, build output removed', () => {
  const fx = poolFixture('release');
  const { repo, git, root, slot, branch } = fx;
  // Dirty tracked file + undeclared build output + declared dependency cache (ignored).
  const pristine = read(path.join(slot, 'base.txt')); // checkout-normalized (CRLF on Windows git)
  write(path.join(slot, 'base.txt'), 'dirty\n');
  fs.mkdirSync(path.join(slot, 'build'), { recursive: true });
  write(path.join(slot, 'build', 'artifact.o'), 'obj\n');
  fs.mkdirSync(path.join(slot, '.dart_tool'), { recursive: true });
  write(path.join(slot, '.dart_tool', 'package_config.json'), '{}');

  releasePoolSlot({ repo, worktree: slot, branch, taskId: fx.leaf });

  assert.ok(fs.existsSync(slot), 'the slot directory survives release');
  assert.equal(read(path.join(slot, 'base.txt')), pristine, 'tracked modifications are reset');
  assert.ok(!fs.existsSync(path.join(slot, 'build')), 'undeclared build output is removed');
  assert.ok(fs.existsSync(path.join(slot, '.dart_tool', 'package_config.json')), 'the declared dependency cache survives');
  assert.notEqual(git(['rev-parse', '--verify', `refs/heads/${branch}`]).status, 0, 'the leaf branch is deleted');
  assert.equal(git(['branch', '--show-current']).status, 0);
  const { record } = readRec(root, 'slot-00');
  assert.equal(record.state, 'released');
  assert.ok(record.baseSha, 'the release records the sha the slot was left at');
});

test('releasePoolSlot refuses on ownership loss and leaves the slot untouched', () => {
  const fx = poolFixture('release-ownership');
  const { repo, git, slot, branch } = fx;
  write(path.join(slot, 'base.txt'), 'someone else work\n');
  assert.throws(() => releasePoolSlot({ repo, worktree: slot, branch, taskId: 'leaf-other' }), /ownership|not leased/i);
  assert.equal(read(path.join(slot, 'base.txt')), 'someone else work\n', 'the slot is untouched');
  assert.equal(git(['rev-parse', '--verify', `refs/heads/${branch}`]).status, 0, 'the branch survives');
});

test('pool acquisition re-points a slot carrying a previous leaf branch (lease identifies the slot)', () => {
  const fx = poolFixture('reuse', 'leaf-x');
  const { repo, git, root, slot } = fx;
  // The slot sits on the branch left by an earlier leaf; re-lease to the new leaf.
  updateLeaseRecord(root, 'slot-00', { leaf: 'leaf-new', pid: process.pid });
  const outcome = acquireWorkspace({ repo, worktree: slot, branch: 'tf-leaf-new', head: fx.head, taskId: 'leaf-new' });
  assert.ok(outcome.mode === 'created' || outcome.mode === 'reused');
  assert.equal(git(['branch', '--show-current'], slot).stdout.trim(), 'tf-leaf-new', 'the slot is re-pointed at the new leaf branch');
  const { record } = readRec(root, 'slot-00');
  assert.equal(record.leaf, 'leaf-new');
  assert.ok(record.baseSha, 'acquisition stamps the base sha');
});

test('pool acquisition refuses ownership loss without touching the slot', () => {
  const fx = poolFixture('acquire-ownership', 'leaf-x');
  const { repo, git, slot } = fx;
  write(path.join(slot, 'base.txt'), 'held work\n');
  assert.throws(() => acquireWorkspace({ repo, worktree: slot, branch: 'tf-other', head: fx.head, taskId: 'leaf-other' }),
    /ownership|not leased|quarantined/i);
  assert.equal(read(path.join(slot, 'base.txt')), 'held work\n', 'the slot is not modified');
  assert.equal(git(['branch', '--show-current'], slot).stdout.trim(), 'tf-leaf-x');
});

test('pool acquisition quarantines a dirty slot instead of writing a salvage patch beside the pool', () => {
  const fx = poolFixture('dirty-anomaly');
  const { repo, git, root, slot } = fx;
  write(path.join(slot, 'base.txt'), 'unmerged tracked work\n');
  assert.throws(() => acquireWorkspace({ repo, worktree: slot, branch: 'tf-next', head: fx.head, taskId: fx.leaf }));
  const { record } = readRec(root, 'slot-00');
  assert.equal(record.quarantined, true, 'the dirty slot is quarantined');
  const beside = fs.readdirSync(root).filter((entry) => entry.includes('salvage'));
  assert.deepEqual(beside, [], 'no salvage patch is written beside the pool');
});

test('pool acquisition quarantines HEAD drift against the release baseline (unmerged work)', () => {
  const fx = poolFixture('drift-anomaly');
  const { repo, git, root, slot } = fx;
  // The slot was released at baseSha; something moved its HEAD afterwards.
  const driftSha = git(['rev-parse', 'HEAD'], slot).stdout.trim();
  updateLeaseRecord(root, 'slot-00', { state: 'released', baseSha: fx.sha, releasedAt: Date.now() - 1000 });
  // Detach + commit on top: HEAD no longer equals the release baseline.
  git(['checkout', '--detach'], slot);
  write(path.join(slot, 'drift.txt'), 'drift\n');
  git(['add', 'drift.txt'], slot);
  git(['commit', '-qm', 'drift'], slot);
  assert.notEqual(git(['rev-parse', 'HEAD'], slot).stdout.trim(), driftSha);
  updateLeaseRecord(root, 'slot-00', { leaf: fx.leaf, pid: process.pid, state: 'leased' });
  assert.throws(() => acquireWorkspace({ repo, worktree: slot, branch: 'tf-next', head: fx.head, taskId: fx.leaf }));
  const { record } = readRec(root, 'slot-00');
  assert.equal(record.quarantined, true, 'HEAD drift is treated as unmerged work and quarantined');
});

test('the repository-identity refusal stands for pool slots from another repository', () => {
  const fx = poolFixture('foreign-repo');
  const other = initRepo(tempRoot('foreign-other'));
  const { repo, git, root, slot, branch } = fx;
  // Re-register the slot path against the OTHER repository.
  assert.equal(git(['worktree', 'remove', '--force', slot]).status, 0);
  fs.rmSync(slot, { recursive: true, force: true });
  assert.equal(other.git(['worktree', 'add', '-b', 'foreign-branch', slot, 'HEAD']).status, 0);
  updateLeaseRecord(root, 'slot-00', { leaf: fx.leaf, pid: process.pid, state: 'leased' });
  assert.throws(() => acquireWorkspace({ repo, worktree: slot, branch: 'tf-x', head: fx.head, taskId: fx.leaf }),
    /different repository|different repository or branch/i);
});

test('a non-pool path keeps today\'s refusal: branch mismatch, no lease involved', () => {
  const { repo, git, sha } = initRepo(tempRoot('non-pool'));
  const convention = path.join(path.dirname(repo), 'pi-agile-worktrees-key', 'leaf-x');
  fs.mkdirSync(path.dirname(convention), { recursive: true });
  assert.equal(git(['worktree', 'add', '-b', 'tf-older', convention, 'HEAD']).status, 0);
  assert.throws(() => acquireWorkspace({ repo, worktree: convention, branch: 'tf-newer', head: sha, taskId: 'leaf-x' }),
    /different repository or branch/);
});

test('cleanup.mjs pool branch: diagnostic retention quarantines, success retention returns the slot, release releases', () => {
  const cleanup = path.resolve(process.cwd(), 'docs/plans/taskflow-pilot/mvp/scripts/cleanup.mjs');
  const runCleanup = (fx, env) => {
    const result = spawnSync(process.execPath, [cleanup], {
      encoding: 'utf8', windowsHide: true, timeout: 60_000,
      env: { ...process.env, TF_MVP_REPO: fx.repo, TF_MVP_WORKTREE_CWD: fx.slot, TF_MVP_BRANCH: fx.branch,
        TF_MVP_TASK_ID: fx.leaf, TF_MVP_RUN_ID: 'run-swp', ...env },
    });
    assert.equal(result.status, 0, `cleanup failed: ${result.stderr || result.stdout}`);
    return result;
  };
  const diagnostic = poolFixture('cleanup-diag');
  runCleanup(diagnostic, { TF_MVP_KEEP_WORKTREE: '1', TF_MVP_KEEP_REASON: 'focus-failed' });
  assert.equal(readRec(diagnostic.root, 'slot-00').record.quarantined, true, 'a diagnostic retention quarantines the slot');
  assert.ok(fs.existsSync(diagnostic.slot), 'the retained slot is kept for inspection');

  const success = poolFixture('cleanup-success');
  runCleanup(success, { TF_MVP_KEEP_WORKTREE: '1', TF_MVP_KEEP_REASON: 'focus-success-pending-integration' });
  assert.equal(readRec(success.root, 'slot-00').record.quarantined, false, 'a success retention is not quarantined');

  const released = poolFixture('cleanup-release');
  runCleanup(released, {});
  const { record } = readRec(released.root, 'slot-00');
  assert.equal(record.state, 'released', 'the release path returns the slot to the pool');
  assert.ok(fs.existsSync(released.slot), 'the directory survives the cleanup release');
});

// --- Increment 4: pool GC, launch wiring and documentation ---

import { gcPool } from '../scripts/pool-gc.mjs';
import { spawnPoolGc } from '../extensions/pi-agile/launch.ts';

const DAY_MS = 24 * 3600 * 1000;

test('gcPool deletes aged idle slots with their registration; leased, quarantined and young slots survive', () => {
  const { repo, git } = initRepo(tempRoot('gc'));
  const root = path.join(path.dirname(repo), `${POOL_PREFIX}${expectedKey(repo)}`);
  fs.mkdirSync(path.join(root, 'leases'), { recursive: true });
  const now = Date.now();

  // slot-00: released 8 days ago with a registered worktree + branch -> deleted with registration.
  const slot00 = path.join(root, 'slot-00');
  assert.equal(git(['worktree', 'add', '-b', 'tf-old', slot00, 'HEAD']).status, 0);
  updateLeaseRecord(root, 'slot-00', { leaf: 'leaf-old', pid: 1, state: 'released', releasedAt: now - 8 * DAY_MS });

  // slot-01: leased (however old) -> survives. slot-02: quarantined -> survives.
  fs.mkdirSync(path.join(root, 'slot-01'));
  mintLease(root, 'slot-01', { leaf: 'leaf-live', pid: process.pid, now: now - 30 * DAY_MS });
  fs.mkdirSync(path.join(root, 'slot-02'));
  markQuarantine(root, 'slot-02', 'diagnostic-retention');
  // slot-03: released an hour ago -> survives (young).
  fs.mkdirSync(path.join(root, 'slot-03'));
  updateLeaseRecord(root, 'slot-03', { state: 'released', releasedAt: now - 3600 * 1000 });
  // slot-04: no record at all, directory mtime 8 days ago -> deleted.
  const slot04 = path.join(root, 'slot-04');
  fs.mkdirSync(slot04);
  const old = new Date(now - 8 * DAY_MS);
  fs.utimesSync(slot04, old, old);

  const result = gcPool({ root, repo, idleMs: 7 * DAY_MS, now });
  assert.equal(result.deleted, 2);
  assert.equal(result.kept, 3);
  assert.ok(!fs.existsSync(slot00) && !fs.existsSync(slot04), 'aged idle slots are deleted');
  assert.ok(fs.existsSync(path.join(root, 'slot-01')) && fs.existsSync(path.join(root, 'slot-02')) && fs.existsSync(path.join(root, 'slot-03')),
    'leased, quarantined and young slots survive');
  assert.ok(!git(['worktree', 'list', '--porcelain']).stdout.includes(slot00), 'the deleted slot is deregistered');
  assert.notEqual(git(['rev-parse', '--verify', 'refs/heads/tf-old']).status, 0, 'the deleted slot branch is removed');
  assert.equal(readRec(root, 'slot-00').record, null, 'the lease record is dropped');
  // A deleted slot does not poison the next acquisition: the freed index is the next growth target.
  assert.equal(nextSlotName(root), 'slot-04');
});

test('spawnPoolGc spawns a detached GC that deletes the aged idle slot', async () => {
  const { repo } = initRepo(tempRoot('gc-spawn'));
  const root = path.join(path.dirname(repo), `${POOL_PREFIX}${expectedKey(repo)}`);
  const slot = path.join(root, 'slot-00');
  fs.mkdirSync(slot, { recursive: true });
  const old = new Date(Date.now() - 8 * DAY_MS);
  fs.utimesSync(slot, old, old);
  const result = spawnPoolGc({ scriptPath: path.resolve(process.cwd(), 'scripts/pool-gc.mjs'), root, repo, idleHours: 0 });
  assert.equal(result.started, true);
  const deadline = Date.now() + 20_000;
  while (fs.existsSync(slot) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(!fs.existsSync(slot), 'the detached GC deleted the aged idle slot');
});

test('launch wiring: the epic branch spawns the pool GC before lease acquisition', () => {
  const launchSource = fs.readFileSync(new URL('../extensions/pi-agile/launch.ts', import.meta.url), 'utf8');
  const gcAt = launchSource.indexOf('spawnPoolGc({ root:');
  const prepareAt = launchSource.indexOf('prepareEpicPoolLeases({ repo: cwd');
  assert.ok(gcAt > 0, 'runLaunch spawns the pool GC');
  assert.ok(prepareAt > gcAt, 'the GC spawn precedes lease acquisition (aged slots die first)');
  const block = launchSource.slice(gcAt - 400, prepareAt);
  assert.match(block, /epic && poolEnabled\(\)/, 'the GC spawn is gated on epic + pool-enabled (tasks-mode and direct launches untouched)');
});

test('docs/CAMPAIGN.md documents the pool root, lease-at-launch and release semantics', () => {
  const doc = fs.readFileSync(new URL('../docs/CAMPAIGN.md', import.meta.url), 'utf8');
  assert.match(doc, /pi-agile-pool-/);
  assert.match(doc, /slot-00\.\.slot-NN/);
  assert.match(doc, /TF_MVP_WORKTREE_POOL=0/);
  const section = doc.slice(doc.indexOf('### Workspace pool'));
  assert.ok(section.length > 200, 'the pool section exists');
  assert.match(section, /lease/i, 'acquisition is described as a launch-time lease');
  assert.match(section, /bakes the slot path into the leaf def as `worktreeCwd`/);
  assert.match(section, /resets tracked modifications/i);
  assert.match(section, /deletes the leaf\s+branch/, 'release deletes the leaf branch');
  assert.match(section, /keeps the slot directory/, 'release keeps the slot directory');
  assert.match(section, /depcache/, 'the declared dependency cache is documented');
});
