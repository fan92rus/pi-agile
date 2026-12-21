#!/usr/bin/env node
/** Apply an approved prelaunch plan to br through the single br boundary. No agent calls. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runBr } from '../mvp/scripts/lib/br-boundary.mjs';
import { codeFields } from '../mvp/scripts/inline-leaf.mjs';
import { validatePlanSpec } from './plan-spec.mjs';

const fail = (message) => { throw new Error(`plan-apply: ${message}`); };

function shownDescription(raw) {
  const parsed = JSON.parse(raw);
  const row = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!row || typeof row.description !== 'string') fail('br show returned no description');
  return row.description;
}

function replaceFirst(text, pattern, replacement, field) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let replaced = false;
  const lines = text.split(/\r?\n/).map((line) => {
    if (!replaced && pattern.test(line)) {
      replaced = true;
      return replacement;
    }
    return line;
  });
  if (!replaced) fail(`original description has no ${field} field`);
  return lines.join(eol);
}

export function buildAmendedDescription(original, canonical) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const filesLine = /^[ \t]*(?:Files:|Файлы:)/i;
  const filesAnywhere = /^[ \t]*(?:Files:|Файлы:)/im;
  let body = original;
  if (canonical.filesHint) {
    // A declared hint replaces the first field; a duplicate field still fails codeFields below.
    body = filesAnywhere.test(body)
      ? replaceFirst(body, filesLine, `Files: ${canonical.filesHint}`, 'Files')
      : `Files: ${canonical.filesHint}${eol}${body}`;
  } else {
    // No declared hint: drop any old field instead of leaving a stale fence in the br body.
    body = body.split(/\r?\n/).filter((line) => !filesLine.test(line)).join(eol);
  }
  body = replaceFirst(body, /^\s*acceptance:/i, `Acceptance: ${canonical.acceptance}`, 'acceptance');
  const fields = codeFields(body);
  if (fields.fieldProblems?.length) {
    fail(`amended body invalid: ${fields.fieldProblems.join('; ')}`);
  }
  // Files:/Файлы: duplicate detection lives here (pi-agile-gnvm: codeFields no longer
  // parses the Files: register, plan-amendment is its only remaining reader).
  const filesLines = body.split(/\r?\n/).filter((line) => /^[ \t]*(?:Files:|Файлы:)/i.test(line)).length;
  if (filesLines > 1) fail('amended body invalid: duplicate Files field');
  return body;
}

export function applyPlan({ repo, leafId, planFile, execute = true }) {
  if (!repo || !leafId || !planFile) fail('usage: node plan-apply.mjs <repo> <leafId> <plan.json>');
  let plan;
  try { plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); } catch (error) { fail(`invalid plan.json: ${error.message}`); }
  let shown;
  try {
    shown = runBr(['show', leafId, '--json'], { repo, normalize: false });
  } catch (error) { fail(`br show failed: ${error.message}`); }
  const original = shownDescription(shown.stdout);
  let canonical;
  try { canonical = validatePlanSpec({ plan, repo, original }); }
  catch (error) { fail(error.message); }
  if (plan.sha256 !== canonical.sha256) fail(`plan sha256 mismatch: ${plan.sha256} != ${canonical.sha256}`);
  if (!canonical.amendment.changed) return { applied: false, reason: 'no-op' };

  const body = buildAmendedDescription(original, canonical);
  const bodyFile = path.join(os.tmpdir(), `plan-apply-${process.pid}-${Date.now()}.md`);
  fs.writeFileSync(bodyFile, body, 'utf8');
  try {
    if (execute) runBr(['update', leafId, '--description-file', bodyFile], { repo, normalize: false });
  } finally {
    fs.rmSync(bodyFile, { force: true });
  }
  return { applied: true, filesHint: canonical.filesHint, acceptance: canonical.acceptance };
}

if (process.argv[1] && process.argv[1].endsWith('plan-apply.mjs')) {
  try {
    const [repo, leafId, planFile] = process.argv.slice(2);
    const result = applyPlan({ repo, leafId, planFile });
    process.stdout.write(`${result.applied ? 'PLAN APPLY OK' : 'PLAN APPLY NO-OP'}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
