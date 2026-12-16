// Property-based tests for the pipeline's pure logic.
//
// Each of these modules replaced a copy of a rule that had already drifted between scripts (gates vs
// merge vs integration) or crashed a leaf in production. Examples would pin today's bug; properties
// pin the rule: a change set is a partition, a parsed command never loses a token, the suite env
// never leaks a leaf's variables, and the cycle contract is total — it either explains a rejection or
// returns a value the next phase can read.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import {
  classifyChanges, describeChangeSetProblem, inScope, normalizePath, PIPELINE_FORBIDDEN, PIPELINE_IGNORED,
} from '../docs/plans/taskflow-pilot/mvp/scripts/lib/change-set.mjs';
import { parseCommand } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/test-command.mjs';
import { suiteEnv, strippedKeys, LOCK_KEYS, LEAF_PREFIXES, RUNNER_KEYS } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/suite-env.mjs';
import { normalizeAggregate, normalizeFix } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/cycle-contract.mjs';
import { INSTALLED_HOT_PATHS, installedHotPathScope, normalizeScopePath } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/installed-hot-path.mjs';
import { gatesRunId, parseResumeCheckpoint, resumePlan } from '../docs/plans/taskflow-pilot/mvp/scripts/lib/resume-plan.mjs';

const RUNS = 300;
const segment = fc.stringMatching(/^[A-Za-z0-9._-]{1,12}$/);
const relativePath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/'));
const hint = fc.oneof(relativePath, relativePath.map((path) => `${path}/`));

test('a change set is a partition: every path lands in exactly one bucket', () => {
  fc.assert(fc.property(
    fc.array(fc.oneof(relativePath, fc.constantFrom('.beads/issues.jsonl', '.taskflow-mvp/gates.log')), { maxLength: 20 }),
    fc.array(hint, { maxLength: 4 }),
    (changed, hints) => {
      const buckets = classifyChanges({ changed, hints });
      const all = [...buckets.scoped, ...buckets.ignored, ...buckets.forbidden];
      // classifyChanges deduplicates case-insensitively on win32 (one file, two spellings),
      // so the expected partition must use the same identity — not byte-distinct paths.
      const compare = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
      const seen = new Set();
      const normalized = changed.map(normalizePath).filter(Boolean).filter((path) => {
        const key = compare(path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      assert.deepEqual([...all].sort(), normalized.sort(), 'partition must cover every unique input exactly once');
    },
  ), { numRuns: RUNS });
  // Deterministic pin for the rare generated case that made this property flaky: two spellings
  // of one Windows file are one bucket entry, not two partition members.
  assert.deepEqual(
    classifyChanges({ changed: ['A/x', 'a/x'], hints: [] }).scoped,
    process.platform === 'win32' ? ['A/x'] : ['A/x', 'a/x'],
  );
});

// pi-agile-ex4o: no scope fence exists any more — every non-ignored, non-forbidden path is
// scoped regardless of hints, and the only problem message is the forbidden one.
test('scoped paths ignore hints and the verdict matches the buckets', () => {
  // r10-C3: with the old generator the forbidden bucket was unreachable — '.taskflow-mvp' is 13
  // chars vs the 12-char segment cap, and 'node_modules' (12 chars) is drawable only with
  // ~1e-15 probability per run — so the correlation below was vacuously true. Seed roughly half
  // of the runs with a real PIPELINE_FORBIDDEN-prefixed path and count both directions of the
  // correlation, so it stays falsifiable and a vacuous regression fails loudly.
  const forbiddenPath = fc.constantFrom(...PIPELINE_FORBIDDEN)
    .chain((prefix) => segment.map((suffix) => `${prefix}${suffix}`));
  let seededRuns = 0;
  let cleanRuns = 0;
  fc.assert(fc.property(
    fc.oneof(fc.constant(undefined), forbiddenPath),
    fc.array(relativePath, { maxLength: 12 }),
    fc.array(hint, { maxLength: 4 }),
    (seeded, rest, hints) => {
      const changed = seeded === undefined ? rest : [seeded, ...rest];
      if (seeded === undefined) cleanRuns += 1;
      else seededRuns += 1;
      const buckets = classifyChanges({ changed, hints });
      for (const file of buckets.scoped) {
        // hints never constrain the change set any more; scoped membership is hint-independent.
        assert.ok(typeof file === 'string' && file.length > 0);
      }
      const problem = describeChangeSetProblem(buckets);
      const clean = buckets.forbidden.length === 0;
      assert.equal(problem === null, clean, 'a clean change set must have no problem message');
    },
  ), { numRuns: RUNS });
  assert.ok(seededRuns > 0 && cleanRuns > 0,
    `the generator must exercise both sides of the correlation (seeded: ${seededRuns}, clean: ${cleanRuns})`);
});

test('a repo-root hint covers dot paths and normalized roots', () => {
  assert.equal(inScope('.', ['./']), true, 'dot path is inside a repo-root hint');
  assert.equal(inScope('src/a.mjs', ['./']), true, 'repo-root hint covers every path');
  assert.equal(inScope('src/a.mjs', ['.']), true, 'a dot hint is the repo root');
  assert.equal(inScope('a.mjs', ['']), false, 'a literal empty hint still matches nothing');
  assert.deepEqual(classifyChanges({ changed: ['.'], hints: ['./'] }).scoped, ['.']);
});

test('pipeline metadata is bucketed by role, whatever the hint says', () => {
  fc.assert(fc.property(
    fc.constantFrom(...PIPELINE_IGNORED),
    fc.constantFrom(...PIPELINE_FORBIDDEN),
    fc.array(hint, { maxLength: 3 }),
    (ignoredPrefix, forbiddenPrefix, hints) => {
      const buckets = classifyChanges({
        changed: [`${ignoredPrefix}issues.jsonl`, `${forbiddenPrefix}gates.log`, 'src/a.mjs'],
        hints: [...hints, 'src/a.mjs', ignoredPrefix, forbiddenPrefix],
      });
      assert.deepEqual(buckets.ignored, [`${ignoredPrefix}issues.jsonl`], 'br side effect is ignored, never fatal');
      assert.deepEqual(buckets.forbidden, [`${forbiddenPrefix}gates.log`], 'leaf bookkeeping never becomes a change');
      assert.deepEqual(buckets.scoped, ['src/a.mjs']);
      assert.match(describeChangeSetProblem(buckets) ?? '', /forbidden changed file/);
    },
  ), { numRuns: RUNS });
});

test('a parsed command round-trips tokens and never drops one', () => {
  const token = fc.stringMatching(/^[A-Za-z0-9:._/=-]{1,10}$/);
  fc.assert(fc.property(fc.array(token, { minLength: 1, maxLength: 6 }), (tokens) => {
    const parsed = parseCommand(tokens.join(' '));
    assert.deepEqual(parsed.args, tokens.slice(1));
    assert.equal(parsed.args.length + 1, tokens.length);
  }), { numRuns: RUNS });
});

test('a chained command forces the shell so separators and cd never land in argv', () => {
  // Observed 2026-12-14 (browser4agent leaf gate): `cargo test && cd extension && npx ...`
  // was spawned without a shell and cargo rejected argument 'cd'.
  const chained = parseCommand('cargo test && cd extension && npx extension build --browser chrome');
  assert.equal(chained.useShell, true);
  const plain = parseCommand('npm run test:unit');
  assert.equal(plain.useShell, true); // win32 .cmd shim
  assert.equal(parseCommand('node --test tests/x.test.mjs').useShell, false);
});

test('quoting is preserved and broken quoting is reported, not swallowed', () => {
  fc.assert(fc.property(fc.string({ maxLength: 20 }), (raw) => {
    const inner = raw.replaceAll('"', '');
    const parsed = parseCommand(`node "a b${inner}" x`);
    assert.equal(parsed.args.length, 2);
    assert.equal(parsed.args[0], `a b${inner}`, 'a quoted token keeps its characters verbatim');
  }), { numRuns: RUNS });
  // Windows paths are why backslash is not an escape character.
  assert.deepEqual(parseCommand('node "C:\\a b\\test.mjs"').args, ['C:\\a b\\test.mjs']);
  for (const broken of ['node "unclosed', "node 'unclosed", '   ', '']) {
    assert.throws(() => parseCommand(broken), /quote|empty/, `"${broken}" must be rejected with a reason`);
  }
});

test('the suite never inherits a leaf variable, and everything else survives unchanged', () => {
  // r10-C2: the old generator (^[A-Z_]{1,8}$) could never draw a real env name — every strip-pattern
  // name exceeds 8 chars (TF_MVP_TEST_LOCK is 16, NODE_V8_COVERAGE is 16, NODE_TEST is 9) — so the
  // lock-keep and strip branches never executed and the property was vacuous against stripping
  // mutants (measured 2026-12-16: a LEAF_PREFIXES-strip-disabled mutant passed this property green).
  // Draw the real families instead and count branch execution, so a future generator regression
  // cannot silently re-vacuate the property.
  const suiteEnvKey = fc.oneof(
    fc.constantFrom('TF_MVP_TEST_LOCK', 'TF_MVP_TEST_LOCK_OWNER', 'TF_MVP_TEST_LOCK_WAIT_MS'),
    fc.constantFrom('TF_MVP_', 'TASKFLOW_', 'PI_TASKFLOW_')
      .chain((prefix) => fc.stringMatching(/^[A-Za-z0-9_]{1,8}$/).map((suffix) => `${prefix}${suffix}`)),
    fc.constantFrom('NODE_TEST', 'NODE_V8_COVERAGE')
      .chain((prefix) => fc.oneof(fc.constant(''), fc.stringMatching(/^[A-Z0-9_]{1,6}$/))
        .map((suffix) => `${prefix}${suffix}`)),
    fc.oneof(
      fc.stringMatching(/^[A-Z_]{1,8}$/),
      fc.constantFrom('PATH', 'HOME', 'TEMP', 'SystemRoot', 'ComSpec'),
    ),
  );
  const branches = { lock: 0, leaf: 0, runner: 0, benign: 0 };
  fc.assert(fc.property(
    fc.dictionary(suiteEnvKey, fc.string({ maxLength: 8 }), { maxKeys: 12 }),
    (generated) => {
      const env = { ...generated };
      const before = Object.entries(env).sort();
      const cleaned = suiteEnv(env);
      for (const [name, value] of Object.entries(env)) {
        if (LOCK_KEYS.test(name)) {
          branches.lock += 1;
          assert.equal(cleaned[name], value, 'the lock handshake must survive');
        } else if (LEAF_PREFIXES.test(name)) {
          branches.leaf += 1;
          assert.equal(name in cleaned, false, `${name} leaked into the suite`);
        } else if (RUNNER_KEYS.test(name)) {
          branches.runner += 1;
          assert.equal(name in cleaned, false, `${name} leaked into the suite`);
        } else {
          branches.benign += 1;
          assert.equal(cleaned[name], value, `${name} must pass through untouched`);
        }
      }
      assert.deepEqual(strippedKeys(env).sort(), Object.keys(env).filter((name) => !LOCK_KEYS.test(name) && (LEAF_PREFIXES.test(name) || RUNNER_KEYS.test(name))).sort());
      assert.deepEqual(Object.entries(env).sort(), before, 'input must not be mutated');
    },
  ), { numRuns: RUNS });
  assert.ok(branches.lock > 0 && branches.leaf > 0 && branches.runner > 0 && branches.benign > 0,
    `every branch must execute against drawn names, got ${JSON.stringify(branches)}`);
});

test('the cycle contract is total: an accepted aggregate is usable, anything else explains itself', () => {
  fc.assert(fc.property(fc.json({ maxDepth: 3 }), (text) => {
    let value;
    try { value = JSON.parse(text); } catch { value = text; }
    let result;
    try {
      result = normalizeAggregate(value);
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.ok(error.message.length > 0, 'a rejection must say what is wrong');
      return;
    }
    assert.ok(Number.isInteger(result.cycle) && result.cycle >= 1);
    assert.equal(typeof result.done, 'boolean');
    assert.ok(Array.isArray(result.blockers));
    assert.ok(result.blockers.every((entry) => typeof entry === 'string'));
  }), { numRuns: RUNS });
});

test('a missing fix report is legal; a malformed one is not', () => {
  fc.assert(fc.property(fc.json({ maxDepth: 2 }), (text) => {
    let value;
    try { value = JSON.parse(text); } catch { value = text; }
    let result;
    try {
      result = normalizeFix(value);
    } catch (error) {
      assert.ok(error.message.length > 0);
      return;
    }
    assert.equal(typeof result.summary, 'string');
    assert.ok(Array.isArray(result.filesChanged));
  }), { numRuns: RUNS });
  assert.deepEqual(normalizeFix(null), { summary: '', filesChanged: [] });
});

// The blocks below exist because mutation testing scored the properties above at 51%: the rules
// were stated loosely enough that mutants survived. Each case names the mutation it kills.

test('every rejection has a specific reason (kills message and branch mutants)', () => {
  const cases = [
    ['not json', 'cycle-aggregate is not valid JSON'],
    ['[]', 'cycle-aggregate did not return a JSON object'],
    ['null', 'cycle-aggregate did not return a JSON object'],
    ['{"done":true}', 'invalid cycle number'],
    ['{"cycle":0,"done":true}', 'invalid cycle number'],
    ['{"cycle":1.5,"done":true}', 'invalid cycle number'],
    ['{"cycle":"1","done":"yes"}', 'no boolean done status'],
    ['{"cycle":1,"done":true,"blockers":"nope"}', 'non-array blockers'],
  ];
  for (const [input, expected] of cases) {
    assert.throws(() => normalizeAggregate(input), (error) => error.message.includes(expected), `${input} must be rejected with "${expected}"`);
  }
  assert.throws(() => normalizeFix('{oops'), /not valid JSON/);
  assert.throws(() => normalizeFix('[1,2]'), /not a JSON object/);
});

test('an accepted aggregate keeps every field the next phase reads', () => {
  const normalized = normalizeAggregate({
    cycle: 2, done: false, blockers: [1, 'b'], needsAttention: 'triage', reviewedDir: 'd', blockersFile: 'f',
  });
  assert.deepEqual(normalized, {
    cycle: 2, done: false, blockers: ['1', 'b'], needsAttention: 'triage', reviewedDir: 'd', blockersFile: 'f',
  });
  const sparse = normalizeAggregate({ cycle: 1, done: true });
  assert.deepEqual(sparse, { cycle: 1, done: true, blockers: [], needsAttention: null, reviewedDir: null, blockersFile: null });
  // A JSON string and the parsed object must be interchangeable.
  assert.deepEqual(normalizeAggregate(JSON.stringify({ cycle: 3, done: true })), normalizeAggregate({ cycle: 3, done: true }));
  assert.deepEqual(normalizeFix({ summary: 's', filesChanged: [1, 'b'] }), { summary: 's', filesChanged: ['1', 'b'] });
  assert.deepEqual(normalizeFix({}), { summary: '', filesChanged: [] });
});

test('change-set normalises paths and de-duplicates (kills normalisation mutants)', () => {
  assert.equal(normalizePath('src\\a.mjs'), 'src/a.mjs');
  assert.equal(normalizePath('./src/a.mjs'), 'src/a.mjs');
  const buckets = classifyChanges({ changed: ['src/a.mjs', 'src\\a.mjs', '.\\src/a.mjs'], hints: ['src'] });
  assert.deepEqual(buckets.scoped, ['src/a.mjs']);
  // No fence exists: hints never restrict the change set (pi-agile-ex4o).
  assert.deepEqual(classifyChanges({ changed: ['a.mjs'] }), { scoped: ['a.mjs'], ignored: [], forbidden: [] });
  assert.deepEqual(classifyChanges({ changed: ['.beads/issues.jsonl', '.taskflow-mvp/x', 'node_modules/y.js', 'a.mjs'] }), {
    scoped: ['a.mjs'], ignored: ['.beads/issues.jsonl'], forbidden: ['.taskflow-mvp/x', 'node_modules/y.js'],
  });
  assert.deepEqual(classifyChanges({ changed: [], hints: ['src'] }).scoped, []);
  assert.ok(inScope('src/a.mjs', ['src']));
  assert.ok(inScope('src/a.mjs', ['src/']));
  assert.equal(inScope('srcx/a.mjs', ['src']), false, 'a prefix is not a directory');
  assert.equal(inScope('a.mjs', ['']), false, 'an empty hint matches nothing');
  assert.match(describeChangeSetProblem({ forbidden: ['x'], scoped: [], ignored: [] }), /forbidden changed file: x/);
  assert.equal(describeChangeSetProblem({ forbidden: [], scoped: ['a'], ignored: [] }), null);
});

test('change-set compares paths case-insensitively on win32 only', (t) => {
  if (process.platform !== 'win32') {
    assert.equal(inScope('docs/CAMPAIGN.md', ['docs/campaign.md']), false);
    return;
  }
  const buckets = classifyChanges({
    changed: ['docs/CAMPAIGN.md', 'docs/OTHER.md', '.BEADS/issues.jsonl'],
  });
  // Both spellings are the same file on win32 and both stay scoped: no fence remains.
  assert.deepEqual(buckets.scoped, ['docs/CAMPAIGN.md', 'docs/OTHER.md']);
  assert.deepEqual(buckets.ignored, ['.BEADS/issues.jsonl']);
});

test('the command parser reports the resolved executable and shell need', () => {
  const node = parseCommand('node --test "a b"');
  assert.equal(node.executable, 'node');
  assert.equal(node.useShell, false);
  const npm = parseCommand('npm run test:unit');
  assert.equal(npm.executable, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  assert.equal(npm.useShell, process.platform === 'win32');
  assert.deepEqual(npm.args, ['run', 'test:unit']);
  const cjs = parseCommand('gate.cmd --x');
  assert.equal(cjs.useShell, process.platform === 'win32');
  // pnpm/npx/yarn are .cmd shims too: a bare name must resolve to <name>.cmd and run through the shell,
  // otherwise spawnSync ENOENTs on Windows (and a `&&` chain needs the shell to interpret it).
  for (const name of ['pnpm', 'npx', 'yarn']) {
    const p = parseCommand(`${name} run build`);
    assert.equal(p.executable, process.platform === 'win32' ? `${name}.cmd` : name, `${name} resolves to its shim`);
    assert.equal(p.useShell, process.platform === 'win32', `${name} runs through the shell on Windows`);
  }
  const chain = parseCommand('pnpm run test:pi && pnpm run typecheck');
  assert.equal(chain.executable, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
  assert.equal(chain.useShell, process.platform === 'win32');
  assert.deepEqual(parseCommand('  node   a  ').args, ['a'], 'repeated whitespace never yields empty tokens');
  assert.throws(() => parseCommand(undefined), /empty/);
});

test('installed hot-path scope is exact for listed files and the whole extension namespace', () => {
  for (const file of INSTALLED_HOT_PATHS) {
    assert.equal(installedHotPathScope(file), file, 'a listed path is always refused as written');
    assert.ok(installedHotPathScope(`./${file.toUpperCase()}`),
      'normalization does not let a listed path escape by case or ./');
  }
  assert.equal(installedHotPathScope('extensions/pi-agile/index.ts'), 'extensions/pi-agile/index.ts');
  assert.equal(installedHotPathScope('tests/a.test.mjs'), null);
  fc.assert(fc.property(relativePath, (file) => {
    const listed = INSTALLED_HOT_PATHS.has(file.toLowerCase());
    const extension = file.toLowerCase().startsWith('extensions/pi-agile/');
    assert.equal(Boolean(installedHotPathScope(file)), listed || extension);
  }), { numRuns: RUNS });
});

test('scope normalization resolves dot segments but refuses rooted and escaping paths', () => {
  assert.equal(normalizeScopePath('./docs/../docs/x.mjs'), 'docs/x.mjs');
  assert.equal(normalizeScopePath('docs\\x.mjs'), 'docs/x.mjs');
  assert.equal(normalizeScopePath('../x.mjs'), null);
  assert.equal(normalizeScopePath('C:/x.mjs'), null);
  assert.equal(normalizeScopePath('/x.mjs'), null);
  const safePath = fc.array(fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/), { minLength: 1, maxLength: 4 })
    .map((parts) => parts.join('/'));
  fc.assert(fc.property(safePath, (file) => {
    assert.equal(normalizeScopePath(`./${file}`), file.toLowerCase());
    assert.equal(normalizeScopePath(`../${file}`), null);
  }), { numRuns: RUNS });
});

test('resume plan only resumes a fully stamped checkpoint on the same base', () => {
  assert.equal(parseResumeCheckpoint('{broken'), null);
  assert.equal(parseResumeCheckpoint(''), null);
  assert.equal(parseResumeCheckpoint('null'), null);
  assert.equal(parseResumeCheckpoint(JSON.stringify([{ runId: 'r', baseSha: 's', phase: 'gates' }])), null);
  assert.equal(parseResumeCheckpoint(JSON.stringify({ runId: 'r', baseSha: 's', phase: 'work' })), null);
  const id = fc.stringMatching(/^[a-z0-9]{1,8}$/);
  const sha = fc.stringMatching(/^[a-f0-9]{8}$/);
  const arbitraryPhase = fc.stringMatching(/^[a-z]{1,8}$/);
  fc.assert(fc.property(id, sha, arbitraryPhase, (runId, base, phase) => {
    const checkpoint = { runId, baseSha: base, phase: 'gates' };
    assert.deepEqual(parseResumeCheckpoint(JSON.stringify(checkpoint)), checkpoint);
    const withDiff = { ...checkpoint, diffSha256: 'a'.repeat(64) };
    assert.deepEqual(parseResumeCheckpoint(JSON.stringify(withDiff)), withDiff);
    assert.equal(parseResumeCheckpoint(JSON.stringify({ ...checkpoint, diffSha256: 'not-a-hash' })), null);
    const parsedPhase = parseResumeCheckpoint(JSON.stringify({ ...checkpoint, phase }));
    if (phase === 'gates') assert.deepEqual(parsedPhase, { ...checkpoint, phase });
    else assert.equal(parsedPhase, null, 'only an allowlisted phase can resume');
    for (const bad of [{ ...checkpoint, runId: 1 }, { ...checkpoint, baseSha: null }, { ...checkpoint, phase: 'bad id' }, { runId }]) {
      assert.equal(parseResumeCheckpoint(JSON.stringify(bad)), null);
    }

    assert.equal(gatesRunId(`GATES RUN ${runId}\nGATES OK`), runId);
    assert.equal(gatesRunId(`GATES RUN ${runId}\r\nGATES OK`), runId);
    assert.equal(gatesRunId(`prefix GATES RUN ${runId}\nGATES OK`), null);
    assert.equal(gatesRunId(`RUN ${runId}\nGATES OK`), null);

    const gatesLog = `GATES RUN ${runId}\nGATES OK`;
    const reviewGate = { runId, initialPass: true, blockers: [] };
    const baseArgs = { checkpoint, gatesLog, reviewGate, mainSha: base };
    const resumed = resumePlan(baseArgs);
    assert.equal(resumed.verdict, 'resume at gates');
    assert.equal(resumed.runId, runId);
    assert.equal(resumed.phase, 'gates');
    assert.equal(resumed.baseSha, base);
    assert.deepEqual(resumed.reviewGate, reviewGate);
    assert.equal(resumePlan({ ...baseArgs, checkpoint: null }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, mainSha: '' }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, checkpoint: { ...checkpoint, baseSha: `${base}00` } }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, gatesLog: `GATES RUN other\nGATES OK` }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, gatesLog: `GATES RUN ${runId}\nGATES FAIL` }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, gatesLog: `GATES OK` }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, runId: 'other' } }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, initialPass: false } }).verdict, 'full');
    assert.equal(resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, blockers: ['x'] } }).verdict, 'full');
    const malformedBlockers = fc.constantFrom('blocked', {}, 1, true, null);
    fc.assert(fc.property(malformedBlockers, (blockers) => {
      const result = resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, blockers } });
      assert.equal(result.verdict, 'full', `malformed blockers ${JSON.stringify(blockers)} must fail closed`);
    }), { numRuns: RUNS });
    fc.assert(fc.property(fc.array(fc.anything(), { minLength: 1, maxLength: 5 }), (blockers) => {
      assert.equal(resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, blockers } }).verdict, 'full', 'non-empty blockers must fail closed');
    }), { numRuns: RUNS });
    fc.assert(fc.property(fc.constant([]), (blockers) => {
      assert.equal(resumePlan({ ...baseArgs, reviewGate: { ...reviewGate, blockers } }).verdict, 'resume at gates', 'empty blockers allow stamped resume');
    }), { numRuns: RUNS });
  }), { numRuns: RUNS });
});

test('suite-env keeps the lock family and strips the leaf family', () => {
  const base = {
    PATH: '/bin', TF_MVP_TASK_ID: 'x', TF_MVP_TEST_COMMAND: 'npm test',
    TF_MVP_TEST_LOCK: '/l', TF_MVP_TEST_LOCK_OWNER: 't', TF_MVP_TEST_LOCK_WAIT_MS: '5',
    TASKFLOW_DETACHED_RUNNER: '1', PI_TASKFLOW_PI_ENTRY: '/cli.js', PI_MODEL: 'm', HOME: '/h',
  };
  assert.deepEqual(suiteEnv(base), {
    PATH: '/bin', TF_MVP_TEST_LOCK: '/l', TF_MVP_TEST_LOCK_OWNER: 't', TF_MVP_TEST_LOCK_WAIT_MS: '5', PI_MODEL: 'm', HOME: '/h',
  });
  assert.deepEqual(strippedKeys(base).sort(), ['PI_TASKFLOW_PI_ENTRY', 'TASKFLOW_DETACHED_RUNNER', 'TF_MVP_TASK_ID', 'TF_MVP_TEST_COMMAND']);
  // Similar-looking names are not the lock family.
  assert.equal('TF_MVP_TEST_LOCKED' in suiteEnv({ TF_MVP_TEST_LOCKED: '1' }), false);
  assert.equal(suiteEnv({ XTASKFLOW_Y: '1' }).XTASKFLOW_Y, '1', 'the prefix is anchored');
  assert.deepEqual(suiteEnv({}), {});
});

test('a quoted multi-word token reaches the child as one argument through the shell path', () => {
  // r8-F14 / r9-C5: shell-mode joining used to regroup 'npm run "test unit"' — the quoted
  // token arrived as two separate arguments. The chain form forces useShell on every platform.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbt-quote-'));
  try {
    const child = path.join(dir, 'argv.cjs');
    const argvFile = path.join(dir, 'argv.json');
    fs.writeFileSync(child, `require('node:fs').writeFileSync(process.env.ARGV_FILE, JSON.stringify(process.argv.slice(2)))`);
    const parsed = parseCommand(`node ${child} run "test unit" && echo done`);
    assert.equal(parsed.useShell, true, 'the chain forces the shell path');
    const result = spawnSync(parsed.executable, parsed.args, { encoding: 'utf8', shell: parsed.useShell, env: { ...process.env, ARGV_FILE: argvFile } });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(argvFile, 'utf8')), ['run', 'test unit'], 'the quoted token survives parse and spawn intact');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
