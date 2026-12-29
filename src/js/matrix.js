/*
 * WillDo — Eisenhower Priority Matrix View
 * Supports HTML5 drag-drop between quadrants + accessible per-task move select menu.
 */

import { formatLocalDate, isValidIsoDate } from './schema.js';
import { el, formatDue, getColorCss, makeIcon } from './dom.js';

const MATRIX_MIME = 'application/x-willdo-matrix-task';

const QUADRANTS = [
  { id: 'q1', title: 'Hemen Yap', subtitle: 'Acil ve Önemli', tone: 'danger' },
  { id: 'q2', title: 'Planla', subtitle: 'Önemli, Acil Değil', tone: 'accent' },
  { id: 'q3', title: 'Devret / Hızlandır', subtitle: 'Acil, Önemsiz', tone: 'warn' },
  { id: 'q4', title: 'Beklet / Ele', subtitle: 'Acil Değil, Önemsiz', tone: 'neutral' },
];

function shiftIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return formatLocalDate(new Date(y, m - 1, d + days, 12, 0, 0, 0));
}

function lookupList(listsById, listId) {
  if (!listsById || !listId) return null;
  if (listsById instanceof Map) return listsById.get(listId) ?? null;
  return listsById[listId] ?? null;
}

/**
 * Classifies a task into an Eisenhower matrix quadrant ('q1' | 'q2' | 'q3' | 'q4').
 * Urgent: due <= todayIso + 2 days
 * Important: flagged || priority === 'high' || priority === 'medium'
 * @param {object} task
 * @param {string} [todayIso]
 * @returns {'q1'|'q2'|'q3'|'q4'}
 */
export function classifyQuadrant(task, todayIso = formatLocalDate(new Date())) {
  const anchor = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const urgentLimit = shiftIso(anchor, 2);
  const urgent = Boolean(task?.due && isValidIsoDate(task.due) && task.due <= urgentLimit);
  const important = Boolean(
    task?.flagged || task?.priority === 'high' || task?.priority === 'medium',
  );

  if (urgent && important) return 'q1';
  if (!urgent && important) return 'q2';
  if (urgent && !important) return 'q3';
  return 'q4';
}

/**
 * Renders a responsive 2x2 Eisenhower matrix grid with drag-drop and keyboard move controls.
 * @param {HTMLElement} container
 * @param {{
 *   tasks: Array,
 *   todayIso?: string,
 *   listsById?: Map|Record<string, object>,
 *   onOpenTask?: (taskId: string) => void,
 *   onMoveQuadrant?: (taskId: string, quadrant: 'q1'|'q2'|'q3'|'q4') => void,
 *   onToggleComplete?: (taskId: string) => void,
 * }} options
 */
export function renderMatrixView(
  container,
  {
    tasks = [],
    todayIso = formatLocalDate(new Date()),
    listsById = new Map(),
    onOpenTask,
    onMoveQuadrant,
    onToggleComplete,
  } = {},
) {
  if (!container) return;
  container.textContent = '';

  const anchor = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const buckets = { q1: [], q2: [], q3: [], q4: [] };
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.completed) continue;
    buckets[classifyQuadrant(task, anchor)].push(task);
  }

  const grid = el('div', { class: 'matrix-grid', role: 'region', 'aria-label': 'Öncelik matrisi' });

  for (const quad of QUADRANTS) {
    const items = buckets[quad.id];

    const listEl = el(
      'div',
      { class: 'matrix-list' },
      items.length > 0
        ? items.map((task) => {
            const listObj = lookupList(listsById, task.listId);
            const dueMeta = task.due ? formatDue(task.due, task.dueTime) : null;

            const selectEl = el(
              'select',
              {
                class: 'matrix-move-select',
                'aria-label': `${task.title} görevini başka kadrana taşı`,
                onchange: (e) => {
                  const targetQ = e.currentTarget.value;
                  if (targetQ && targetQ !== quad.id) {
                    onMoveQuadrant?.(task.id, targetQ);
                  }
                },
              },
              QUADRANTS.map((optionQ) => {
                const opt = el('option', { value: optionQ.id, text: optionQ.title });
                if (optionQ.id === quad.id) opt.selected = true;
                return opt;
              }),
            );

            const checkBtn = el(
              'button',
              {
                type: 'button',
                class: 'matrix-check-btn',
                role: 'checkbox',
                'aria-checked': 'false',
                'aria-label': `${task.title} görevini tamamla`,
                onclick: (e) => {
                  e.stopPropagation();
                  onToggleComplete?.(task.id);
                },
              },
              [el('span', { class: 'matrix-check-circle' }, [makeIcon('check', 'icon--xs')])],
            );

            const metaBits = [];
            if (dueMeta) {
              metaBits.push(
                el('span', {
                  class: `matrix-meta-pill matrix-meta-pill--${dueMeta.tone}`,
                  text: dueMeta.label,
                }),
              );
            }
            if (listObj) {
              const dot = el('span', { class: 'list-dot' });
              dot.style.background = getColorCss(listObj.color);
              metaBits.push(
                el('span', { class: 'matrix-meta-list' }, [
                  dot,
                  el('span', { text: listObj.name }),
                ]),
              );
            }

            const openBtn = el(
              'button',
              {
                type: 'button',
                class: 'matrix-task-open',
                onclick: () => onOpenTask?.(task.id),
              },
              [
                el('span', { class: 'matrix-task-title', text: task.title }),
                metaBits.length > 0 ? el('span', { class: 'matrix-task-meta' }, metaBits) : null,
              ],
            );

            const card = el(
              'article',
              {
                class: 'matrix-item',
                draggable: 'true',
                'data-task-id': task.id,
                'data-quadrant': quad.id,
                ondragstart: (e) => {
                  e.dataTransfer?.setData(MATRIX_MIME, task.id);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  card.classList.add('is-dragging');
                },
                ondragend: () => {
                  card.classList.remove('is-dragging');
                },
              },
              [
                el('div', { class: 'matrix-item-main' }, [checkBtn, openBtn]),
                el('div', { class: 'matrix-item-footer' }, [selectEl]),
              ],
            );
            return card;
          })
        : [el('p', { class: 'matrix-empty t-footnote t-secondary', text: 'Bu kadranda görev yok.' })],
    );

    const section = el(
      'section',
      {
        class: `matrix-quadrant matrix-quadrant--${quad.id} matrix-quadrant--${quad.tone}`,
        'data-quadrant': quad.id,
        'aria-label': `${quad.title}: ${quad.subtitle}`,
        ondragover: (e) => {
          if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(MATRIX_MIME)) {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            section.classList.add('is-drop-over');
          }
        },
        ondragleave: (e) => {
          if (!section.contains(e.relatedTarget)) {
            section.classList.remove('is-drop-over');
          }
        },
        ondrop: (e) => {
          const taskId = e.dataTransfer?.getData(MATRIX_MIME);
          section.classList.remove('is-drop-over');
          if (!taskId) return;
          e.preventDefault();
          onMoveQuadrant?.(taskId, quad.id);
        },
      },
      [
        el('header', { class: 'matrix-quadrant-header' }, [
          el('div', { class: 'matrix-quadrant-titles' }, [
            el('h3', { class: 'matrix-quadrant-title', text: quad.title }),
            el('span', { class: 't-caption-1 t-secondary', text: quad.subtitle }),
          ]),
          el('span', { class: 'matrix-quadrant-count t-tabular', text: String(items.length) }),
        ]),
        listEl,
      ],
    );

    grid.appendChild(section);
  }

  container.appendChild(grid);
}
