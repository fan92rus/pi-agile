#!/usr/bin/env node
/** Deterministic gate for the prelaunch plan stage. No br, no git, no agent calls. */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { codeFields, guardrailConflict } from '../mvp/scripts/inline-leaf.mjs';
import { INSTALLED_HOT_PATHS, normalizeRepoRelativePath } from '../mvp/scripts/lib/installed-hot-path.mjs';

const FORBIDDEN_PREFIXES = ['.beads/', '.taskflow-mvp/'];

function firstField(description, pattern) {
  const line = String(description).split(/\r?\n/).find((entry) => pattern.test(entry));
  return line ? line.replace(pattern, '').trim() : '';
}

// The Files:/Файлы: register is read locally (firstField) since pi-agile-gnvm removed
// it from the shared codeFields parser; a body carrying both spellings is ambiguous.
function duplicateFilesProblem(body, prefix) {
  const count = String(body).split(/\r?\n/).filter((line) => /^[ \t]*(?:Files:|Файлы:)/i.test(line)).length;
  return count > 1 ? `${prefix}: duplicate Files field` : null;
}

function canonicalFilesHint(raw, repo, errors) {
  const canonical = [];
  for (const entry of String(raw).split(',').map((item) => item.trim()).filter(Boolean)) {
    const normalized = normalizeRepoRelativePath(entry);
    if (!normalized) { errors.push(`amendment: absolute or escaping path ${entry}`); continue; }
    const repoReal = fs.realpathSync.native(repo);
    const target = path.resolve(repoReal, normalized);
    let existing = target;
    const suffix = [];
    while (!fs.existsSync(existing)) {
      suffix.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
    const resolvedTarget = path.resolve(fs.realpathSync.native(existing), ...suffix);
    const relative = path.relative(repoReal, resolvedTarget).replaceAll('\\', '/');
    if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) {
      errors.push(`amendment: path escapes repo ${entry}`);
      continue;
    }
    const lower = relative.toLowerCase();
    if (FORBIDDEN_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      errors.push(`amendment: forbidden path ${entry}`);
      continue;
    }
    if (INSTALLED_HOT_PATHS.has(lower) || lower.startsWith('extensions/pi-agile/')) {
      errors.push(`amendment: installed hot-path scope ${entry}`);
      continue;
    }
    if (!fs.existsSync(target) && !fs.existsSync(path.dirname(target))) {
      errors.push(`amendment: parent directory does not exist for ${entry}`);
      continue;
    }
    canonical.push(relative);
  }
  return [...new Set(canonical)].join(',');
}

function isVerifiableCheck(check, repo) {
  const value = check.trim();
  if (/[\r\n;&|`$<>]/.test(value)) return false;
  if (/^node\s+--test(?:\s+\S.*)?$/.test(value)
    || /^npm\s+run\s+[A-Za-z0-9:_-]+(?:\s+\S.*)?$/.test(value)) return true;
  const reference = /^([A-Za-z0-9._/-]+):([1-9]\d*)$/.exec(value);
  if (!reference) return false;
  const target = path.resolve(repo, reference[1]);
  return fs.existsSync(target) && fs.statSync(target).isFile()
    && Number(reference[2]) <= fs.readFileSync(target, 'utf8').split(/\r?\n/).length;
}

function asList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${field} must be an array of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

/**
 * @param {{plan: object, original?: string, repo?: string}} input
 * @returns {{version:number, analysis:string, criteria:Array<{criterion:string,check:string}>,
 *   filesHint:string, acceptance:string, tests:string[], risks:string[],
 *   amendment:{changed:boolean, filesHint:string, acceptance:string}, sha256:string}}
 */
export function validatePlanSpec({ plan, original = '', repo = process.cwd() }) {
  const errors = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('plan must be a JSON object');
  const analysis = String(plan.analysis ?? '').trim();
  if (!analysis) errors.push('analysis is empty');

  const criteria = Array.isArray(plan.criteria) ? plan.criteria : [];
  if (!criteria.length) errors.push('criteria is empty');
  const cleanCriteria = [];
  criteria.forEach((item, index) => {
    if (!item || typeof item !== 'object'
      || typeof item.criterion !== 'string' || !item.criterion.trim()
      || typeof item.check !== 'string' || !item.check.trim()) {
      errors.push(`criteria[${index}] needs non-empty criterion and check`);
      return;
    }
    const check = item.check.trim();
    if (!isVerifiableCheck(check, repo)) errors.push(`criteria[${index}].check must be a runnable test command or path:line reference`);
    cleanCriteria.push({ criterion: item.criterion.trim(), check });
  });

  let tests = [];
  let risks = [];
  try { tests = asList(plan.tests, 'tests'); } catch (error) { errors.push(error.message); }
  try { risks = asList(plan.risks, 'risks'); } catch (error) { errors.push(error.message); }

  const originalFields = codeFields(String(original));
  errors.push(...originalFields.fieldProblems.map((problem) => `original: ${problem}`));
  const dupOriginal = duplicateFilesProblem(original, 'original');
  if (dupOriginal) errors.push(dupOriginal);
  const originalFilesHint = firstField(original, /^\s*(?:Files:|Файлы:)/i);
  const originalAcceptance = firstField(original, /^\s*acceptance:/i);
  const amendment = plan.amendment && typeof plan.amendment === 'object' ? plan.amendment : {};
  const rawFilesHint = String(amendment.filesHint ?? originalFilesHint ?? '').trim();
  const acceptance = String(amendment.acceptance ?? originalAcceptance ?? originalFields.acceptance ?? '').trim();
  // Files is optional: an empty hint means the planner derives the file set from the issue.
  if (!acceptance) errors.push('amendment: acceptance is empty');
  const filesHint = rawFilesHint ? canonicalFilesHint(rawFilesHint, repo, errors) : '';
  const amendedFields = codeFields(`${filesHint ? `Files: ${filesHint}\n` : ''}Acceptance: ${acceptance}`);
  errors.push(...amendedFields.fieldProblems.map((problem) => `amendment: ${problem}`));
  const dupAmended = duplicateFilesProblem(`${filesHint ? `Files: ${filesHint}\n` : ''}Acceptance: ${acceptance}`, 'amendment');
  if (dupAmended) errors.push(dupAmended);

  const conflict = guardrailConflict(acceptance);
  if (conflict) errors.push(`amendment: acceptance contradicts guardrail rule (${conflict.rule}): ${conflict.text}`);

  if (errors.length) throw new Error(`PLAN SPEC INVALID: ${errors.join('; ')}`);

  const changed = filesHint !== originalFilesHint || acceptance !== originalAcceptance;
  const canonical = {
    version: 1,
    analysis,
    criteria: cleanCriteria,
    filesHint,
    acceptance: amendedFields.acceptance,
    tests,
    risks,
    amendment: { changed, filesHint, acceptance: amendedFields.acceptance },
  };
  canonical.sha256 = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  return canonical;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [repo, planFile, originalFile] = process.argv.slice(2);
  if (!repo || !planFile) {
    console.error('usage: node plan-spec.mjs <repo> <plan.json> [original-description.txt]');
    process.exit(1);
  }
  try {
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    const original = originalFile ? fs.readFileSync(originalFile, 'utf8') : '';
    const canonical = validatePlanSpec({ plan, repo, original });
    process.stdout.write(`${JSON.stringify(canonical, null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
