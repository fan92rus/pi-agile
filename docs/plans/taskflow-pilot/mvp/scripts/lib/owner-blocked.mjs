export const OWNER_BLOCKED_FORM = 'OWNER_BLOCKED(<artifact>): <criterion>';

/** Parse explicit owner-supplied artifact dependencies from acceptance text. */
export function parseOwnerBlocked(acceptance) {
  const items = [];
  const lines = String(acceptance ?? '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/^\s*OWNER_BLOCKED\b/.test(line)) continue;
    const match = /^\s*OWNER_BLOCKED\(([^()]+)\):\s*(\S(?:.*\S)?)\s*$/.exec(line);
    if (!match) throw new Error(`line ${index + 1}: malformed owner-blocked marker; expected ${OWNER_BLOCKED_FORM}`);
    const artifact = match[1].trim();
    const criterion = match[2].trim();
    if (!artifact || !criterion) throw new Error(`line ${index + 1}: malformed owner-blocked marker; expected ${OWNER_BLOCKED_FORM}`);
    items.push({ artifact, criterion });
  }
  return items;
}
