/*
 * WillDo — Turkish Unicode-aware #tag parsing & normalization helpers.
 */

export const MAX_TAGS = 12;
export const MAX_TAG_LENGTH = 32;

const TAG_TOKEN_RE = /(^|\s)#([\p{L}\p{N}_-]{1,32})(?=[\s,.;:!?]|$)/gu;

export function normalizeTag(raw) {
  if (typeof raw !== 'string') return '';
  const stripped = raw.trim().replace(/^#+/, '').trim();
  if (!stripped) return '';
  const lowered = stripped.toLocaleLowerCase('tr').slice(0, MAX_TAG_LENGTH);
  // Keep Unicode letters, digits, underscore, and hyphen only
  const cleaned = lowered.replace(/[^\p{L}\p{N}_-]+/gu, '');
  return cleaned.slice(0, MAX_TAG_LENGTH);
}

export function normalizeTagList(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const tag = normalizeTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/**
 * Extracts inline #etiket tokens from a task title (e.g. "Rapor yaz #iş #acil_1").
 * If the entire input consists solely of tags, preserves the original trimmed text as cleanTitle.
 */
export function extractTagsFromText(text) {
  if (typeof text !== 'string') return { cleanTitle: '', tags: [] };
  const original = text.trim();
  if (!original) return { cleanTitle: '', tags: [] };

  const found = [];
  const seen = new Set();
  TAG_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = TAG_TOKEN_RE.exec(original)) !== null) {
    const tag = normalizeTag(match[2]);
    if (tag && !seen.has(tag) && found.length < MAX_TAGS) {
      seen.add(tag);
      found.push(tag);
    }
  }

  if (found.length === 0) {
    return { cleanTitle: original, tags: [] };
  }

  const stripped = original
    .replace(TAG_TOKEN_RE, '$1')
    .replace(/(^|\s)[,.;:]+(?=\s|$)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    cleanTitle: stripped || original,
    tags: found,
  };
}

export function mergeTags(existing, incoming) {
  return normalizeTagList([...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]);
}

export function collectAllTags(tasks) {
  const counts = new Map();
  for (const task of tasks) {
    if (!Array.isArray(task.tags)) continue;
    for (const raw of task.tags) {
      const tag = normalizeTag(raw);
      if (!tag) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + (task.completed ? 0 : 1));
    }
  }
  return [...counts.entries()]
    .map(([tag, activeCount]) => ({ tag, activeCount }))
    .sort((a, b) => a.tag.localeCompare(b.tag, 'tr'));
}
