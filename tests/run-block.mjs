// tests/run-block.mjs — run one block (or the whole gate) with its pinned concurrency.
//
// Usage: node tests/run-block.mjs <integration|meta|pbt|unit|gate>
//   gate  = every test file except the integration block — byte-for-byte the file set
//           `npm run test:unit` runs, so this is the gate-equivalent for local targeting.
//
// The file list comes from tests/blocks.mjs (single source of truth); this module only resolves it
// and spawns `node --test`. It never invents a membership rule of its own.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { BLOCK_ORDER, CONCURRENCY, filesOf, gateFiles } from './blocks.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHICH = process.argv[2];
const VALID = [...BLOCK_ORDER, 'gate'];

if (!WHICH || !VALID.includes(WHICH)) {
  process.stderr.write(`usage: node tests/run-block.mjs <${VALID.join('|')}>\n`);
  process.exit(2);
}

// `gate` runs the whole non-integration union at the gate's own concurrency (4, matching test:unit).
const files = WHICH === 'gate' ? gateFiles() : filesOf(WHICH);
const concurrency = WHICH === 'gate' ? 4 : CONCURRENCY[WHICH];

if (files.length === 0) {
  process.stderr.write(`block "${WHICH}" resolved to zero test files\n`);
  process.exit(2);
}

const result = spawnSync(
  process.execPath,
  ['--test', `--test-concurrency=${concurrency}`, ...files],
  { cwd: repoRoot, stdio: 'inherit' },
);

process.exit(result.status ?? 1);