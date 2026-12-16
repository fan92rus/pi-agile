// Shared harness for the split agile-focus-worktree-apply parts (r10-C4 split of
// tests/agile-focus-worktree-apply.test.mjs: the two slowest unit-gate files exceeded the 30 s
// standalone budget and flaked under concurrency-4 load). The pieces below were file-local in the
// original; they are used by more than one part, so they live here once instead of being copied.
// Path constants (scripts, phaseRunner, git, fixtures) stay in builder.mjs — one source.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { scripts } from './builder.mjs';

export const mergeLockModule = path.join(scripts, 'merge-lock.mjs');

// focus-merge needs every helper export except runWithHookIsolation: commitInternal wraps it,
// so importing the unused name would be dead code. The surface below is pinned exactly.
export const FOCUS_MERGE_IMPORTS = [
  'assertDependencyTreeIntactAfter', 'commitInternal', 'fingerprintDependencyTree',
  'restoreBeadsArtifacts', 'restoreOperatorWip', 'stageablePaths', 'stashOperatorWip',
];

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A live process that owns the merge lock for holdMs; concurrent phases must block on it. */
export function startLockHolder(lockPath, holdMs) {
  return spawn(process.execPath, ['--input-type=module', '-e',
    `import { withLock } from ${JSON.stringify(pathToFileURL(mergeLockModule).href)}; await withLock(${JSON.stringify(lockPath)}, () => new Promise((resolve) => setTimeout(resolve, ${holdMs})));`],
    { windowsHide: true });
}

export function collect(child) {
  let output = '';
  child.stdout?.on('data', (chunk) => { output += chunk; });
  child.stderr?.on('data', (chunk) => { output += chunk; });
  return () => output;
}

export function exitOf(child) {
  return new Promise((resolve) => child.on('exit', (code) => resolve(code)));
}

// Group 4 (cleanup evidence) tests strip the ambient detached run id so every artifact is keyed
// by an explicit/derived id.
export const GROUP4_CLEAN_ENV = (() => {
  const env = { ...process.env };
  delete env.TASKFLOW_DETACHED_CONTROL_RUN_ID;
  delete env.TF_MVP_RUN_ID;
  delete env.TF_MVP_PUSH;
  return env;
})();