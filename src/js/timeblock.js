/*
 * WillDo — Daily Time-Blocking Schedule Panel (07:00–23:00)
 * Supports drag-drop + accessible click-to-assign slot selector for keyboard & touch users.
 */

import { formatLocalDate, isValidIsoDate } from './schema.js';
import { formatEstimate } from './nlp.js';
import { el, makeIcon } from './dom.js';

const TIMEBLOCK_MIME = 'application/x-willdo-timeblock-task';
const START_HOUR = 7;
const END_HOUR = 23;

const SLOTS = [];
for (let h = START_HOUR; h <= END_HOUR; h += 1) {
  SLOTS.push(`${String(h).padStart(2, '0')}:00`);
}

function getSlotForTask(task) {
  const raw = typeof task?.timeBlock === 'string' && task.timeBlock ? task.timeBlock : task?.dueTime;
  if (typeof raw !== 'string') return '';
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  if (!match) return '';
  const hour = Number(match[1]);
  if (hour < START_HOUR || hour > END_HOUR) return '';
  return `${match[1]}:00`;
}

/**
 * Renders the hourly time-blocking schedule for today's tasks (07:00–23:00).
 * @param {HTMLElement} container
 * @param {{
 *   tasks: Array,
 *   todayIso?: string,
 *   onAssignBlock?: (taskId: string, timeSlot: string) => void,
 *   onClearBlock?: (taskId: string) => void,
 *   onStartFocus?: (taskId: string) => void,
 *   onOpenTask?: (taskId: string) => void,
 * }} options
 */
export function renderTimeBlockPanel(
  container,
  {
    tasks = [],
    todayIso = formatLocalDate(new Date()),
    onAssignBlock,
    onClearBlock,
    onStartFocus,
    onOpenTask,
  } = {},
) {
  if (!container) return;
  container.textContent = '';

  const anchor = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const todayTasks = (Array.isArray(tasks) ? tasks : []).filter(
    (t) => t && !t.completed && t.due && isValidIsoDate(t.due) && t.due <= anchor,
  );

  const bySlot = new Map(SLOTS.map((s) => [s, []]));
  const unscheduled = [];

  for (const task of todayTasks) {
    const slot = getSlotForTask(task);
    if (slot && bySlot.has(slot)) {
      bySlot.get(slot).push(task);
    } else {
      unscheduled.push(task);
    }
  }

  // Unscheduled chip strip with drag-and-drop + accessible slot picker
  const chipStrip = el(
    'div',
    { class: 'timeblock-unscheduled', 'aria-label': 'Planlanmamış bugünkü görevler' },
    [
      el('div', { class: 'timeblock-strip-header' }, [
        el('span', { class: 't-caption-1 t-secondary', text: 'Planlanmamış görevler' }),
        el('span', { class: 't-caption-1 t-secondary t-tabular', text: `${unscheduled.length}` }),
      ]),
      unscheduled.length > 0
        ? el(
            'div',
            { class: 'timeblock-chips' },
            unscheduled.map((task) => {
              const slotPicker = el(
                'select',
                {
                  class: 'timeblock-slot-picker',
                  'aria-label': `${task.title} için saat seç`,
                  onchange: (e) => {
                    const slot = e.currentTarget.value;
                    if (slot) onAssignBlock?.(task.id, slot);
                  },
                },
                [
                  el('option', { value: '', text: 'Saat…' }),
                  ...SLOTS.map((slot) => el('option', { value: slot, text: slot })),
                ],
              );

              const chip = el(
                'div',
                {
                  class: 'timeblock-chip',
                  draggable: 'true',
                  'data-task-id': task.id,
                  ondragstart: (e) => {
                    e.dataTransfer?.setData(TIMEBLOCK_MIME, task.id);
                    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                    chip.classList.add('is-dragging');
                  },
                  ondragend: () => {
                    chip.classList.remove('is-dragging');
                  },
                },
                [
                  el('button', {
                    type: 'button',
                    class: 'timeblock-chip-title',
                    text: task.title,
                    onclick: () => onOpenTask?.(task.id),
                  }),
                  slotPicker,
                ],
              );
              return chip;
            }),
          )
        : el('p', {
            class: 't-footnote t-secondary timeblock-empty-strip',
            text: 'Bugünkü tüm görevler saat bloklarına yerleştirildi.',
          }),
    ],
  );

  // Hourly rows 07:00 - 23:00
  const scheduleEl = el(
    'div',
    { class: 'timeblock-grid', role: 'list', 'aria-label': 'Günlük saat blokları' },
    SLOTS.map((slot) => {
      const assigned = bySlot.get(slot) ?? [];

      const lane = el(
        'div',
        { class: 'timeblock-lane' },
        assigned.map((task) => {
          const durationLabel = `~${formatEstimate(task.estimateMin || 60)}`;
          return el('div', { class: 'timeblock-block', 'data-task-id': task.id }, [
            el('button', {
              type: 'button',
              class: 'timeblock-block-main',
              onclick: () => onOpenTask?.(task.id),
            }, [
              el('span', { class: 'timeblock-block-title', text: task.title }),
              el('span', { class: 'timeblock-block-duration t-tabular', text: durationLabel }),
            ]),
            el('div', { class: 'timeblock-block-actions' }, [
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--plain btn--compact timeblock-focus-btn',
                  'aria-label': `${task.title} için odak başlat`,
                  onclick: (e) => {
                    e.stopPropagation();
                    onStartFocus?.(task.id);
                  },
                },
                [makeIcon('timer', 'icon--xs'), el('span', { text: 'Odaklan' })],
              ),
              el(
                'button',
                {
                  type: 'button',
                  class: 'timeblock-clear-btn',
                  'aria-label': `${task.title} görevini saat bloğundan kaldır`,
                  onclick: (e) => {
                    e.stopPropagation();
                    onClearBlock?.(task.id);
                  },
                },
                [makeIcon('x', 'icon--xs')],
              ),
            ]),
          ]);
        }),
      );

      const row = el(
        'div',
        {
          class: `timeblock-row ${assigned.length > 0 ? 'has-blocks' : ''}`.trim(),
          role: 'listitem',
          'data-slot': slot,
          ondragover: (e) => {
            if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(TIMEBLOCK_MIME)) {
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
              row.classList.add('is-drop-over');
            }
          },
          ondragleave: (e) => {
            if (!row.contains(e.relatedTarget)) {
              row.classList.remove('is-drop-over');
            }
          },
          ondrop: (e) => {
            const taskId = e.dataTransfer?.getData(TIMEBLOCK_MIME);
            row.classList.remove('is-drop-over');
            if (!taskId) return;
            e.preventDefault();
            onAssignBlock?.(taskId, slot);
          },
        },
        [
          el('div', { class: 'timeblock-hour t-tabular', text: slot }),
          lane,
        ],
      );
      return row;
    }),
  );

  container.appendChild(
    el('section', { class: 'timeblock-panel' }, [
      el('header', { class: 'timeblock-header' }, [
        el('div', { class: 'timeblock-title-wrap' }, [
          makeIcon('clock', 'icon--sm'),
          el('h2', { class: 't-headline', text: 'Günlük zaman blokları' }),
        ]),
        el('span', { class: 't-caption-1 t-secondary t-tabular', text: '07:00 – 23:00' }),
      ]),
      chipStrip,
      scheduleEl,
    ]),
  );
}
