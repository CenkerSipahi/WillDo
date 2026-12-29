/*
 * WillDo — Clean GitHub-Flavored Markdown Daily Summary Generator.
 */

import { formatEstimate } from './nlp.js';
import { isoOffset, PRIORITY_LABELS } from './schema.js';

function cleanInlineText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim();
}

function getListName(listsById, listId) {
  if (!listsById || !listId) return '';
  const entry =
    listsById instanceof Map ? listsById.get(listId) : listsById[listId];
  if (typeof entry === 'string') return cleanInlineText(entry);
  if (entry && typeof entry.name === 'string') return cleanInlineText(entry.name);
  return '';
}

export function formatTasksAsMarkdown({
  title = 'Günlük Özet',
  dateIso = isoOffset(0),
  tasks = [],
  listsById = new Map(),
  includeCompleted = true,
} = {}) {
  const safeTitle = cleanInlineText(title) || 'Günlük Özet';
  const safeDate = cleanInlineText(dateIso) || isoOffset(0);
  const lines = [`## ${safeTitle} — ${safeDate}`, ''];

  const items = (Array.isArray(tasks) ? tasks : []).filter(
    (task) => task && typeof task === 'object' && (includeCompleted || !task.completed),
  );

  if (items.length === 0) {
    lines.push('_Bu görünümde görev yok._');
    return lines.join('\n');
  }

  for (const task of items) {
    const taskTitle = cleanInlineText(task.title);
    if (!taskTitle) continue;

    const mark = task.completed ? 'x' : ' ';
    const metaParts = [];

    if (task.due) {
      metaParts.push(task.dueTime ? `${task.due} ${task.dueTime}` : task.due);
    } else if (task.dueTime) {
      metaParts.push(task.dueTime);
    }

    const est = formatEstimate(task.estimateMin);
    if (est) metaParts.push(`~${est}`);

    if (task.priority && task.priority !== 'none' && PRIORITY_LABELS[task.priority]) {
      metaParts.push(PRIORITY_LABELS[task.priority]);
    }

    const listName = getListName(listsById, task.listId);
    if (listName) metaParts.push(listName);

    const tagParts = Array.isArray(task.tags)
      ? task.tags
          .map((t) => cleanInlineText(t).replace(/^#+/, ''))
          .filter(Boolean)
          .map((t) => `#${t}`)
      : [];

    let line = `- [${mark}] ${taskTitle}`;
    if (metaParts.length > 0) line += ` *(${metaParts.join(' · ')})*`;
    if (tagParts.length > 0) line += ` ${tagParts.join(' ')}`;
    lines.push(line);

    if (Array.isArray(task.subtasks)) {
      for (const st of task.subtasks) {
        const stTitle = cleanInlineText(st?.title);
        if (!stTitle) continue;
        const stMark = st?.done || st?.completed ? 'x' : ' ';
        lines.push(`  - [${stMark}] ${stTitle}`);
      }
    }
  }

  return lines.join('\n');
}

export async function copyMarkdown(text) {
  const payload = typeof text === 'string' ? text : String(text ?? '');
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(payload);
      return true;
    } catch {
      // Fallback below
    }
  }

  if (typeof document === 'undefined' || !document.body) return false;
  const textarea = document.createElement('textarea');
  textarea.value = payload;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.select();
    textarea.setSelectionRange(0, payload.length);
    ok = typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}
