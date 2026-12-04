const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function reviewExcerpt(raw) {
  const s = String(raw).replace(/\s+/g, ' ').trim();
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

/**
 * Reviewer agents sometimes return a ```json fence and prose after the object even when the prompt
 * asks for JSON only (seen live with vllm-router/qwen4-35b-a3b:high, campaigns mx8ylcm2-8f6cc3
 * and mx90xw60-1aa242). Normalize at ONE boundary instead of duplicating JSON.parse in every
 * consumer: accept bare JSON, fenced json/jsonc and the first balanced object in prose; return
 * null for anything that is not an object so each caller can fail with a named diagnostic.
 */
export function reviewObject(raw) {
  const text = String(raw);
  const fenced = /```(?:json|jsonc)?\s*\n([\s\S]*?)```/g;
  for (let m; (m = fenced.exec(text));) {
    try { const parsed = JSON.parse(m[1]); if (isObject(parsed)) return parsed; } catch { /* try next form */ }
  }
  try { const parsed = JSON.parse(text); if (isObject(parsed)) return parsed; } catch { /* try scan */ }
  const start = text.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try { const parsed = JSON.parse(text.slice(start, i + 1)); if (isObject(parsed)) return parsed; } catch { /* invalid object */ }
          break;
        }
      }
    }
  }
  return null;
}
