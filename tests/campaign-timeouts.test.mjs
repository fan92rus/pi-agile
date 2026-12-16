import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clean } from './fixtures/agile-focus-worktree/index.mjs';
import { runPhase } from './fixtures/agile-focus-worktree/builder.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mvp = path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'mvp');
const gatesScript = path.join(mvp, 'scripts', 'gates.mjs');
const phaseRunner = path.join(mvp, 'scripts', 'phase-runner.mjs');

// 1500s: the full suite took 266s with two leaves running at once (345 tests),
// so any watchdog near that number kills a healthy worker mid-command.
const MIN_AGENT_IDLE_MS = 1_500_000;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-timeouts-test-'));
}

function agentPhases(file) {
  const def = JSON.parse(fs.readFileSync(file, 'utf8'));
  const found = [];
  const walk = (phases, trail) => {
    for (const phase of phases || []) {
      const label = `${path.basename(file)}:${[...trail, phase.id].join('.')}`;
      if (phase.type === 'agent') found.push({ label, phase });
      if (phase.phases) walk(phase.phases, [...trail, phase.id]);
      if (phase.def?.phases) walk(phase.def.phases, [...trail, phase.id]);
    }
  };
  walk(def.phases, []);
  return found;
}

test('every agent phase in the leaf flow allows a full suite to finish inside its idle window', () => {
  const phases = agentPhases(path.join(mvp, 'flow.json')).concat(agentPhases(path.join(mvp, 'final-cycle.json')));
  assert.ok(phases.length >= 5, `expected leaf agent phases, found ${phases.length}`);
  const problems = [];
  for (const { label, phase } of phases) {
    // An agent without an explicit idleTimeout inherits the runner default
    // (5 min), which is below one full suite run: that is a kill waiting to happen.
    const idle = phase.idleTimeout ?? 300_000;
    if (idle < MIN_AGENT_IDLE_MS) problems.push(`${label}: idleTimeout ${idle} < ${MIN_AGENT_IDLE_MS}`);
    if (!(phase.timeout > idle)) problems.push(`${label}: timeout ${phase.timeout} does not exceed idleTimeout ${idle}`);
  }
  assert.deepEqual(problems, []);
});

test('the work brief does not ask the worker to run the full suite that gates owns', () => {
  const flow = JSON.parse(fs.readFileSync(path.join(mvp, 'flow.json'), 'utf8'));
  const phases = flow.phases;
  const work = phases.find((phase) => phase.id === 'work');
  const fix = phases.find((phase) => phase.id === 'fix');
  const gates = phases.find((phase) => phase.id === 'gates');
  assert.ok(work && fix && gates, 'work, fix and gates phases must exist');
  for (const [name, phase] of [['work', work], ['fix', fix]]) {
    assert.match(phase.task, /Do NOT run the full/i, `${name} brief must refuse the full suite`);
    assert.doesNotMatch(phase.task, /run `\{args\.testCommand\}` locally/, `${name} brief still orders the full suite`);
    assert.match(phase.task, /targeted tests/i, `${name} brief must ask for targeted tests instead`);
  }
  assert.equal(gates.timeout, 1_500_000, 'gates must outlive a contended full suite');
  assert.ok(
    gates.run.includes('full'),
    'gates is the single owner of the full suite run',
  );
});

test('campaign report timeout scales with leaf count and remains capped', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'extensions', 'pi-agile', 'campaign.ts'), 'utf8');
  assert.match(source, /timeout:\s*Math\.min\(1_800_000,\s*Math\.max\(60_000,\s*leafIds\.length\s*\*\s*30_000\)\)/);
});

test('session_start retries asset and watcher restoration and reports hard failures', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'extensions', 'pi-agile', 'index.ts'), 'utf8');
  assert.match(source, /const restoreAssets = \(\) => \{[\s\S]*?result\.reason === "source-missing"[\s\S]*?try \{ restoreAssets\(\); \}\s*catch \{ restoreAssets\(\); \}\s*\} catch \(e\) \{\s*diagnose\(`pi-agile: session_start asset restore failed after retry/);
  assert.match(source, /ctx\.ui\.notify\(message, "error"\)/);
  assert.match(source, /session_start watcher restore failed after retry/);
});

test('script phases stay inside the engine cap and gates holds the suite lock', () => {
  // taskflow-core validates a script timeout against MAX_SCRIPT_TIMEOUT_MS
  // (1800000). Staying inside the cap keeps a campaign from failing to START
  // with 'Invalid taskflow'; the lock is what keeps the suite honest.
  const ENGINE_SCRIPT_CAP_MS = 1_800_000;
  const offenders = [];
  for (const file of ['flow.json', 'final-cycle.json', 'loop-flow.json']) {
    const def = JSON.parse(fs.readFileSync(path.join(mvp, file), 'utf8'));
    const walk = (phases, trail) => {
      for (const phase of phases || []) {
        const label = `${file}:${[...trail, phase.id].join('.')}`;
        if (phase.type === 'script' && phase.timeout !== undefined && (phase.timeout > ENGINE_SCRIPT_CAP_MS || phase.timeout < 1000)) {
          offenders.push(`${label}: timeout ${phase.timeout} outside 1000..${ENGINE_SCRIPT_CAP_MS}`);
        }
        if (phase.phases) walk(phase.phases, [...trail, phase.id]);
        if (phase.def?.phases) walk(phase.def.phases, [...trail, phase.id]);
      }
    };
    walk(def.phases, []);
  }
  assert.deepEqual(offenders, []);
  const gatesSource = fs.readFileSync(gatesScript, 'utf8');
  assert.match(gatesSource, /withLock\(suiteLock, runSuite/, 'gates must run the full suite behind the suite lock');
  assert.match(gatesSource, /TF_MVP_TEST_LOCK/, 'the suite lock path must be overridable for tests');
  // A suite may contain a test that launches a campaign whose leaf runs gates again; that nested
  // run must recognise its ancestor's lock instead of waiting 30 minutes for it (ic2, 2026-12-01).
  assert.match(gatesSource, /ownerEnv: SUITE_LOCK_OWNER_ENV/, 'gates must publish its lock token for nested runs');
  const mergeSource = fs.readFileSync(path.join(mvp, 'scripts', 'merge.mjs'), 'utf8');
  assert.match(mergeSource, /withLock\(suiteLock/, 'the merge suite run must share the same lock');
  assert.match(mergeSource, /ownerEnv: 'TF_MVP_TEST_LOCK_OWNER'/, 'the merge suite run must recognise a nested run too');
  // The merge phase's default suite-lock wait must stay inside the merge phase template budget:
  // a template-timeout kill in the merge window skips the finally block, losing the operator-stash
  // restore/artifact and orphaning the merge lock (audit 2026-12-03; merge.mjs default 1200000,
  // flow.json merge timeout 1500000).
  const mergePhaseTimeouts = [];
  for (const file of ['flow.json', 'final-cycle.json', 'loop-flow.json']) {
    const def = JSON.parse(fs.readFileSync(path.join(mvp, file), 'utf8'));
    const walk = (phases, trail) => {
      for (const phase of phases || []) {
        if (phase.id === 'merge' && phase.type === 'script') mergePhaseTimeouts.push(phase.timeout);
        if (phase.phases) walk(phase.phases, [...trail, phase.id]);
        if (phase.def?.phases) walk(phase.def.phases, [...trail, phase.id]);
      }
    };
    walk(def.phases, []);
  }
  assert.ok(mergePhaseTimeouts.length > 0, 'a merge script phase must exist in the templates');
  // Budget arithmetic (review 2026-12-03 blocker): a merge window holds
  // lock-wait + up to TWO full suite runs (rebase test + union-resolve re-test).
  // It must fit the merge phase template timeout; the merge timeout itself must
  // equal the engine script cap (1800000) to give the window maximum room.
  // A template-kill in the merge window skips the finally block, losing the
  // operator-stash restore/artifact and orphaning the merge lock.
  // The default wait and its validation live in the shared parser (merge-lock.mjs; leaf
  // pi-agile-7c6.2): both phase scripts call parseLockWaitMs on TF_MVP_TEST_LOCK_WAIT_MS, so
  // they cannot drift apart, and NaN/zero/negative/fractional/overflow fail at phase start.
  const lockSource = fs.readFileSync(path.join(mvp, 'scripts', 'merge-lock.mjs'), 'utf8');
  const integrationSource = fs.readFileSync(path.join(repoRoot, 'docs', 'plans', 'taskflow-pilot', 'campaign', 'integration.mjs'), 'utf8');
  const mergeWaitDefault = Number(lockSource.match(/DEFAULT_LOCK_WAIT_MS\s*=\s*(\d+)/)?.[1]);
  assert.ok(mergeWaitDefault > 0, 'the shared suite-lock wait default must be a positive number');
  assert.match(mergeSource, /parseLockWaitMs\(process\.env\.TF_MVP_TEST_LOCK_WAIT_MS\)/, 'merge.mjs must parse the suite-lock wait through the shared parser');
  for (const t of mergePhaseTimeouts) {
    assert.equal(
      t, 1_800_000,
      `merge phase timeout ${t} must equal the engine script cap 1800000 (maximal legal budget)`,
    );
    // ~2 x 360s suites measured on this machine; leave headroom instead of asserting exact seconds.
    assert.ok(
      mergeWaitDefault + 2 * 420_000 < t,
      `merge lock-wait ${mergeWaitDefault} + two 420s suites must stay below merge phase timeout ${t}`,
    );
  }
  // gates.mjs shares the same lock default; its window is wait + ONE suite and
  // must fit the gates phase budget (1500000).
  const gatesSourceTimeouts = [];
  for (const file of ['flow.json', 'final-cycle.json', 'loop-flow.json']) {
    const def = JSON.parse(fs.readFileSync(path.join(mvp, file), 'utf8'));
    const walk = (phases, trail) => {
      for (const phase of phases || []) {
        if ((phase.id === 'gates' || phase.id === 'gates-retry') && phase.type === 'script') gatesSourceTimeouts.push(phase.timeout);
        if (phase.phases) walk(phase.phases, [...trail, phase.id]);
        if (phase.def?.phases) walk(phase.def.phases, [...trail, phase.id]);
      }
    };
    walk(def.phases, []);
  }
  assert.ok(gatesSourceTimeouts.length > 0, 'gates phases must exist in the templates');
  // One parser, one constant: the sharing is structural now, so the pin checks the call site.
  assert.match(gatesSource, /parseLockWaitMs\(process\.env\.TF_MVP_TEST_LOCK_WAIT_MS\)/, 'gates.mjs must parse the suite-lock wait through the shared parser');
  assert.match(lockSource, /parseLockWaitMs\(raw,\s*fallbackMs\s*=\s*DEFAULT_LOCK_WAIT_MS\)/, 'the shared parser must accept a caller-specific default');
  assert.match(integrationSource, /parseLockWaitMs\(process\.env\.TF_MVP_TEST_LOCK_WAIT_MS,\s*1_800_000\)/, 'integration must keep its 1800000 default through the shared parser');
  assert.doesNotMatch(integrationSource, /Number\(process\.env\.TF_MVP_TEST_LOCK_WAIT_MS\s*\|\|/, 'integration must not retain an inline wait parser');
  for (const t of gatesSourceTimeouts) {
    assert.equal(t, 1_500_000, `gates phase timeout ${t} must stay 1500000`);
    assert.ok(
      mergeWaitDefault + 420_000 < t,
      `gates lock-wait ${mergeWaitDefault} + one 420s suite must stay below gates phase timeout ${t}`,
    );
  }
  // The recheck phase runs the same full suite; its timeout must exceed the shared wait too
  // (the 300000 recheck cap physically could not fit a ~360s test:unit and killed leaf 24h.3).
  const recheckTimeouts = [];
  for (const file of ['flow.json', 'final-cycle.json', 'loop-flow.json']) {
    const def = JSON.parse(fs.readFileSync(path.join(mvp, file), 'utf8'));
    const walk = (phases, trail) => {
      for (const phase of phases || []) {
        if (phase.id === 'recheck' && phase.type === 'script') recheckTimeouts.push(phase.timeout);
        if (phase.phases) walk(phase.phases, [...trail, phase.id]);
        if (phase.def?.phases) walk(phase.def.phases, [...trail, phase.id]);
      }
    };
    walk(def.phases, []);
  }
  assert.ok(recheckTimeouts.length > 0, 'a recheck script phase must exist in the templates');
  for (const t of recheckTimeouts) {
    assert.ok(t >= 1_500_000, `recheck timeout ${t} must be >= 1500000 (a full test:unit runs ~360s; the 300s cap killed leaf 24h.3 twice)`);
  }
});

test('the legacy suite spawn carries a bounded timeout that fits the merge-window budget', () => {
  // Scope extension se8c-F7: an unbounded legacy suite spawn could only be stopped by the phase
  // template kill, and that kill skips the finally block running restoreOperatorWip — the
  // operator's WIP was lost silently and the merge lock orphaned (audit 2026-12-03). The bound is
  // only real if the arithmetic fits: the merge window holds the suite lock for up to TWO suite
  // runs (the rebase run plus the union-resolve re-test), so lock-wait + 2 x timeout must stay
  // inside the merge phase template budget or the template kills the window again anyway.
  const ENGINE_SCRIPT_CAP_MS = 1_800_000;
  const mergeSource = fs.readFileSync(path.join(mvp, 'scripts', 'merge.mjs'), 'utf8');
  const lockSource = fs.readFileSync(path.join(mvp, 'scripts', 'merge-lock.mjs'), 'utf8');
  assert.match(mergeSource, /spawnSync\(executable, args, \{[^}]*timeout: timeoutMs \}/,
    'the legacy suite spawn must carry the parsed timeout');
  assert.match(mergeSource, /parseSuiteTimeoutMs\(process\.env\.TF_MVP_TEST_TIMEOUT_MS\)/,
    'the suite timeout is parsed at phase start through its validator, naming the variable');
  const suiteTimeoutDefault = Number(mergeSource.match(/DEFAULT_SUITE_TIMEOUT_MS\s*=\s*([\d_]+)/)?.[1]?.replaceAll('_', ''));
  assert.ok(Number.isSafeInteger(suiteTimeoutDefault) && suiteTimeoutDefault > 0,
    `merge.mjs must declare a positive DEFAULT_SUITE_TIMEOUT_MS, got: ${mergeSource.match(/DEFAULT_SUITE_TIMEOUT_MS\s*=\s*([^;]+);/)?.[1]}`);
  const mergeWaitDefault = Number(lockSource.match(/DEFAULT_LOCK_WAIT_MS\s*=\s*(\d+)/)?.[1]);
  assert.ok(Number.isSafeInteger(mergeWaitDefault) && mergeWaitDefault > 0, 'the suite-lock wait default must be readable');
  assert.ok(
    mergeWaitDefault + 2 * suiteTimeoutDefault < ENGINE_SCRIPT_CAP_MS,
    `merge lock-wait ${mergeWaitDefault} + two ${suiteTimeoutDefault}ms suite runs must stay below the merge phase budget ${ENGINE_SCRIPT_CAP_MS}`,
  );
});

test('leaf token budget survives the observed repeated-final-cycle spend', () => {
  // eax.3 in mx8iiykz-ef2cd8: the nested mvp-loop spent 1010049 input+output tokens,
  // leaving 189951 of the 1200000 leaf cap; the next cycle asked for 192923 and was
  // halted AFTER the work was done. Doubling the cap gives repeated reviews room.
  const flow = JSON.parse(fs.readFileSync(path.join(mvp, 'flow.json'), 'utf8'));
  const observedSpend = 1_010_049;
  const observedNextCycle = 192_923;
  assert.ok(flow.budget && typeof flow.budget.maxTokens === 'number', 'leaf flow must declare a token budget');
  assert.ok(
    flow.budget.maxTokens >= 2_400_000,
    `leaf budget ${flow.budget.maxTokens} must be >= 2400000; the 1200000 cap died mid-cycle`,
  );
  assert.ok(
    flow.budget.maxTokens - observedSpend > 4 * observedNextCycle,
    `leaf budget must leave room for four more cycles after the observed ${observedSpend}-token spend`,
  );
  assert.ok(flow.budget.maxUSD >= 1.5, 'the USD budget must not become the new binding cap');
});

test('two concurrent full suites serialize behind the machine-wide suite lock', async () => {
  const dir = tempDir();
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.taskflow-mvp'), { recursive: true });
  try {
    const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo }).status, 0);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README.md'), '# leaf\n');
    assert.equal(git(['add', 'README.md']).status, 0);
    assert.equal(git(['commit', '-qm', 'base']).status, 0);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    assert.match(base, /^[0-9a-f]{40}$/);
    fs.writeFileSync(path.join(repo, '.taskflow-mvp', 'base-sha.txt'), `${base}\n`);

    // The "suite" records when it started and ended, so overlap is measurable.
    const suiteLog = path.join(dir, 'suite.log');
    fs.writeFileSync(path.join(repo, 'suite.mjs'), [
      "import fs from 'node:fs';",
      'const start = Date.now();',
      'await new Promise((resolve) => setTimeout(resolve, 1200));',
      'fs.appendFileSync(process.env.SUITE_LOG, `${start} ${Date.now()}\\n`);',
      '',
    ].join('\n'));

    const lock = path.join(dir, 'suite.lock');
    const env = {
      ...process.env,
      TF_MVP_WORKTREE_CWD: repo,
      TF_MVP_FILES_HINT: 'suite.mjs',
      TF_MVP_TEST_COMMAND: 'node suite.mjs',
      TF_MVP_TEST_LOCK: lock,
      TF_MVP_TEST_LOCK_WAIT_MS: '120000',
      SUITE_LOG: suiteLog,
    };
    const runGates = () => new Promise((resolve) => {
      const child = spawn(process.execPath, [gatesScript, 'full'], { cwd: repo, env });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('close', (code) => resolve({ code, out }));
    });
    const [first, second] = await Promise.all([runGates(), runGates()]);
    assert.equal(first.code, 0, `first gates run failed: ${first.out}`);
    assert.equal(second.code, 0, `second gates run failed: ${second.out}`);

    const windows = fs.readFileSync(suiteLog, 'utf8').trim().split('\n')
      .map((line) => line.split(' ').map(Number))
      .sort((a, b) => a[0] - b[0]);
    assert.equal(windows.length, 2, `expected two suite runs, got ${windows.length}`);
    assert.ok(windows[0][1] <= windows[1][0], `suite runs overlapped: ${JSON.stringify(windows)}`);
    assert.ok(windows[1][1] - windows[0][0] >= 2400, 'the second suite must wait for the first');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every child spawn in merge-gate, gates and epic-prepare carries an explicit bounded timeout', () => {
  // r8-F11: unbounded spawns could hang a leaf forever. Git class is capped at 30 s,
  // gate/test-runner class at the 1500 s phase budget; an unbounded spawn fails here.
  const offenders = [];
  for (const file of [path.join(mvp, 'scripts', 'merge-gate.mjs'), gatesScript]) {
    const src = fs.readFileSync(file, 'utf8');
    let idx = src.indexOf('spawnSync(');
    while (idx >= 0) {
      let depth = 0;
      let end = -1;
      for (let i = idx + 'spawnSync'.length; i < src.length; i += 1) {
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')' && (depth -= 1) === 0) { end = i; break; }
      }
      assert.ok(end > idx, `${file}: spawnSync call closes`);
      const call = src.slice(idx, end + 1);
      const isGit = /^spawnSync\(\s*'git'/.test(call);
      const pattern = isGit ? /timeout:\s*30_000\b/ : /timeout:\s*1_500_000\b/;
      if (!pattern.test(call)) {
        offenders.push(`${path.basename(file)}:${src.slice(0, idx).split('\n').length}: ${isGit ? 'git' : 'gate'} spawn without its bounded timeout`);
      }
      idx = src.indexOf('spawnSync(', end + 1);
    }
  }
  // se8c remainder N4: epic-prepare parameterises the budget (run/runAllow default to the per-call
  // git budget GIT_CALL_TIMEOUT_MS; the two `git worktree add` sites route through the bounded
  // retry path addEpicWorktreeBounded() -> retryWorktreeAdd, which passes worktreeAddTimeoutMs()
  // as its timeoutMs option - prepare-self-heal), so the literal-value scan above does not apply.
  // Every spawn must still carry a timeout option, and the dual budgets must be the preflight ones.
  const epicPrepare = path.join(mvp, 'scripts', 'epic-prepare.mjs');
  const prepSrc = fs.readFileSync(epicPrepare, 'utf8');
  let prepIdx = prepSrc.indexOf('spawnSync(');
  while (prepIdx >= 0) {
    let prepDepth = 0;
    let prepEnd = -1;
    for (let i = prepIdx + 'spawnSync'.length; i < prepSrc.length; i += 1) {
      if (prepSrc[i] === '(') prepDepth += 1;
      else if (prepSrc[i] === ')' && (prepDepth -= 1) === 0) { prepEnd = i; break; }
    }
    assert.ok(prepEnd > prepIdx, `${epicPrepare}: spawnSync call closes`);
    const prepCall = prepSrc.slice(prepIdx, prepEnd + 1);
    if (!/timeout:\s*[A-Za-z0-9_]/.test(prepCall)) {
      offenders.push(`epic-prepare.mjs:${prepSrc.slice(0, prepIdx).split('\n').length}: spawn without a timeout option`);
    }
    prepIdx = prepSrc.indexOf('spawnSync(', prepEnd + 1);
  }
  const preflightImport = prepSrc.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/preflight\.mjs'/);
  assert.ok(preflightImport, 'epic-prepare.mjs must import the budget constants from ./preflight.mjs');
  const importedNames = preflightImport[1].split(',').map((name) => name.trim());
  assert.ok(importedNames.includes('GIT_CALL_TIMEOUT_MS'), 'the per-call git budget must be the preflight GIT_CALL_TIMEOUT_MS');
  assert.ok(importedNames.includes('worktreeAddTimeoutMs'), 'the worktree-add budget must be the preflight worktreeAddTimeoutMs()');
  // prepare-self-heal: the old direct-call shape (run(['worktree','add',...,worktreeAddTimeoutMs()]))
  // was replaced by the bounded retry path; the budget intent is unchanged - the bounded add
  // carries worktreeAddTimeoutMs() and both decision branches (FRESH, REATTACH) route through it.
  assert.match(prepSrc, /const addEpicWorktreeBounded = \(\) => retryWorktreeAdd\(/, 'epic-prepare must define the bounded epic add path via retryWorktreeAdd');
  assert.match(prepSrc, /timeoutMs:\s*worktreeAddTimeoutMs\(\)/, 'the bounded epic add must carry the preflight worktree-add budget');
  assert.equal((prepSrc.match(/addEpicWorktreeBounded\(\)/g) ?? []).length, 2, 'both git worktree add call sites (FRESH + REATTACH) route through the bounded add path');
  assert.equal((prepSrc.match(/run\(\['worktree', 'add'/g) ?? []).length, 0, 'no unbounded direct worktree add call sites remain in epic-prepare');
  assert.deepEqual(offenders, []);
});

// audit r10 A-F3: the campaign raises the merge-lock wait budget per call — campaign.ts binds
// CAMPAIGN_LOCK_WAIT_MS into every leaf phase carrying TF_MVP_MERGE_LOCK, and post-merge-gate.mjs
// takes the same floor for its own gate-lock acquisition. The budget must cover the worst hold:
// a post-merge-gate hold reaches the 30-minute phase cap (GATE_TIMEOUT_MS 25 min x up to 3
// attempts), so a waiter behind a long hold must not die on the 5-minute shared default
// (run mxpar9ze: leaf .5 timed out waiting while leaf .2 held the lock for its gate). Simulated
// at test scale with the same mechanism: budget >= hold acquires without a timeout; budget < hold
// is refused loudly.
test('a simulated long gate hold: a waiter with the raised budget acquires; a waiter below the budget is refused loudly', async (t) => {
  const mergeLockModule = path.join(mvp, 'scripts', 'merge-lock.mjs');
  const holderOf = (lockPath, holdMs) => spawn(process.execPath, ['--input-type=module', '-e',
    `import { withLock } from ${JSON.stringify(pathToFileURL(mergeLockModule).href)}; await withLock(${JSON.stringify(lockPath)}, () => new Promise((resolve) => setTimeout(resolve, ${holdMs})));`],
    { windowsHide: true });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const greenProbe = path.join(tempDir(), 'green-probe.mjs');
  fs.writeFileSync(greenProbe, 'process.exit(0);\n');
  const gateRun = (fx, lock, waitMs) => spawnSync(process.execPath, [phaseRunner, 'post-merge-gate',
    `TF_MVP_TASK_ID=${fx.taskId}`, `TF_MVP_REPO=${fx.repo}`, `TF_MVP_WORKTREE_CWD=${fx.worktree}`,
    `TF_MVP_MERGE_LOCK=${lock}`, `TF_MVP_GATE_COMMAND=node ${greenProbe}`, `TF_MVP_TEST_LOCK_WAIT_MS=${waitMs}`],
    { cwd: fx.repo, encoding: 'utf8', windowsHide: true });

  // (a) Outer phase lock — the mxpar9ze shape: a holder owns the merge lock while a gate waiter
  // carrying a budget larger than the hold proceeds instead of timing out.
  const fx = clean(t);
  const lock = path.join(fx.dir, 'lock');
  const merged = runPhase('focus-merge', fx, [`TF_MVP_MERGE_LOCK=${lock}`]);
  assert.equal(merged.status, 0, merged.stderr || merged.stdout);
  const holder = holderOf(lock, 4000);
  await sleep(300);
  const waiter = gateRun(fx, lock, 6000);
  holder.kill();
  assert.equal(waiter.status, 0, waiter.stderr || waiter.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.worktree, '.taskflow-mvp', 'post-merge-gate.json'), 'utf8')).status, 'ok',
    'a budget larger than the hold acquires without a timeout');

  // (b) The gate's own gate-lock acquisition: a budget below the hold is refused loudly, naming
  // the gate lock. Before the raise this env was ignored for the internal lock (5-minute
  // default), so the waiter proceeded — the red shape of the fix.
  const fx2 = clean(t);
  const lock2 = path.join(fx2.dir, 'lock');
  const merged2 = runPhase('focus-merge', fx2, [`TF_MVP_MERGE_LOCK=${lock2}`]);
  assert.equal(merged2.status, 0, merged2.stderr || merged2.stdout);
  const gateLock = path.join(fx2.repo, '.git', 'tf-agile-focus-worktree-gate.lock');
  const holder2 = holderOf(gateLock, 3000);
  await sleep(300);
  const refused = gateRun(fx2, lock2, 1500);
  holder2.kill();
  assert.notEqual(refused.status, 0, 'a gate-lock budget below the hold must fail the phase');
  const text = `${refused.stderr}\n${refused.stdout}`;
  assert.match(text, /timed out waiting for merge lock/);
  assert.ok(text.includes(gateLock), 'the refusal names the gate lock directory');
  assert.equal(fs.existsSync(path.join(fx2.worktree, '.taskflow-mvp', 'post-merge-gate.json')), false, 'no green artifact on a gate-lock timeout');

  // (c) The same acquisition with a budget larger than the hold proceeds: the gate runs and
  // publishes its artifact (the raised value the campaign binds; regression guard).
  const fx3 = clean(t);
  const lock3 = path.join(fx3.dir, 'lock');
  const merged3 = runPhase('focus-merge', fx3, [`TF_MVP_MERGE_LOCK=${lock3}`]);
  assert.equal(merged3.status, 0, merged3.stderr || merged3.stdout);
  const gateLock3 = path.join(fx3.repo, '.git', 'tf-agile-focus-worktree-gate.lock');
  const holder3 = holderOf(gateLock3, 2500);
  await sleep(300);
  const proceeds = gateRun(fx3, lock3, 6000);
  holder3.kill();
  assert.equal(proceeds.status, 0, proceeds.stderr || proceeds.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx3.worktree, '.taskflow-mvp', 'post-merge-gate.json'), 'utf8')).status, 'ok');
});
