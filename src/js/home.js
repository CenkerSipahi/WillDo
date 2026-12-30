/*
 * WillDo — Home Overview Screen
 * Responsive executive summary with KPI cards, capacity bar, top priority tasks,
 * compact Eisenhower matrix preview, list pills, and quick links.
 */

import { PRIORITY_LABELS, formatLocalDate, isValidIsoDate } from './schema.js';
import { formatEstimate } from './nlp.js';
import { classifyQuadrant } from './matrix.js';
import { el, formatDue, getColorCss, makeIcon } from './dom.js';

const PRIORITY_RANK = { high: 3, medium: 2, low: 1, none: 0 };

const MINI_QUADRANTS = [
  { id: 'q1', label: 'Hemen Yap', tone: 'danger' },
  { id: 'q2', label: 'Planla', tone: 'accent' },
  { id: 'q3', label: 'Devret', tone: 'warn' },
  { id: 'q4', label: 'Beklet', tone: 'neutral' },
];

function isFridge(task) {
  return task?.bucket === 'fridge';
}

function sortPriorityTasks(tasks) {
  return tasks.slice().sort((a, b) => {
    if (Boolean(a.flagged) !== Boolean(b.flagged)) return a.flagged ? -1 : 1;
    const pa = PRIORITY_RANK[a.priority] ?? 0;
    const pb = PRIORITY_RANK[b.priority] ?? 0;
    if (pa !== pb) return pb - pa;
    if (a.due && b.due && a.due !== b.due) return a.due < b.due ? -1 : 1;
    if (a.due && !b.due) return -1;
    if (!a.due && b.due) return 1;
    const ao = Number.isFinite(a.order) ? a.order : 0;
    const bo = Number.isFinite(b.order) ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return (b.createdAt ?? 0) - (a.createdAt ?? 0);
  });
}

function computeFallbackCounts(tasks, today) {
  const weekCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const counts = {
    today: 0,
    overdue: 0,
    flagged: 0,
    weekCompleted: 0,
    scheduled: 0,
    fridge: 0,
    completed: 0,
    byList: new Map(),
  };
  for (const t of tasks) {
    if (!t) continue;
    if (t.completed) {
      counts.completed += 1;
      const doneMs = t.completedAt ? Date.parse(t.completedAt) : NaN;
      if (Number.isFinite(doneMs) && doneMs >= weekCutoff) counts.weekCompleted += 1;
      continue;
    }
    if (isFridge(t)) {
      counts.fridge += 1;
      continue;
    }
    if (t.listId) counts.byList.set(t.listId, (counts.byList.get(t.listId) ?? 0) + 1);
    if (t.due) {
      counts.scheduled += 1;
      if (t.due <= today) counts.today += 1;
      if (t.due < today) counts.overdue += 1;
    }
    if (t.flagged) counts.flagged += 1;
  }
  return counts;
}

export function renderHomeView(
  container,
  {
    state,
    counts: passedCounts,
    todayIso,
    onSelectView,
    onOpenTask,
    onToggleComplete,
    onNewTask,
    onOpenMatrix,
  } = {},
) {
  if (!container || !state) return;
  container.textContent = '';

  const today = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const lists = Array.isArray(state.lists) ? state.lists : [];
  const listsById = new Map(lists.map((l) => [l.id, l]));
  const counts = passedCounts || computeFallbackCounts(tasks, today);

  // 1. 4 Clickable KPI cards
  const kpiSpecs = [
    {
      label: 'Bugün',
      value: counts.today ?? 0,
      tone: 'accent',
      view: 'today',
      icon: 'sun',
    },
    {
      label: 'Gecikmiş',
      value: counts.overdue ?? 0,
      tone: (counts.overdue ?? 0) > 0 ? 'danger' : 'neutral',
      view: 'today',
      icon: 'clock',
    },
    {
      label: 'Önemli',
      value: counts.flagged ?? 0,
      tone: 'warn',
      view: 'flagged',
      icon: 'flag',
    },
    {
      label: 'Bu Hafta',
      value: counts.weekCompleted ?? 0,
      tone: 'ok',
      view: 'completed',
      icon: 'check-circle',
    },
  ];

  const kpiGrid = el(
    'div',
    { class: 'home-kpi-grid', role: 'group', 'aria-label': 'Özet göstergeler' },
    kpiSpecs.map((spec) =>
      el(
        'button',
        {
          type: 'button',
          class: `home-kpi-card home-kpi-card--${spec.tone}`,
          onclick: () => onSelectView?.(spec.view),
        },
        [
          el('span', { class: 'home-kpi-head' }, [
            makeIcon(spec.icon, 'icon--xs'),
            el('span', { text: spec.label }),
          ]),
          el('span', { class: 'home-kpi-value t-tabular', text: String(spec.value) }),
        ],
      ),
    ),
  );
  container.appendChild(kpiGrid);

  // 2. Compact Daily Capacity Bar (only when today has open tasks)
  const todayOpenTasks = tasks.filter(
    (t) => t && !t.completed && !isFridge(t) && Boolean(t.due) && t.due <= today,
  );
  if (todayOpenTasks.length > 0) {
    const estimatedMin = todayOpenTasks.reduce((sum, t) => {
      const n = Number(t.estimateMin);
      return sum + (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
    }, 0);
    const capacityMin = Math.max(30, Math.min(960, Number(state.settings?.dailyCapacityMin) || 360));
    const ratio = capacityMin > 0 ? estimatedMin / capacityMin : 0;
    const pct = Math.round(ratio * 100);
    const widthPct = Math.min(100, Math.max(0, pct));
    const capLabel = formatEstimate(capacityMin) || `${capacityMin} dk`;
    const estLabel = estimatedMin > 0 ? formatEstimate(estimatedMin) : '0 dk';

    const fill = el('div', {
      class: `capacity-fill${ratio > 1 ? ' capacity-fill--over' : ratio >= 0.85 ? ' capacity-fill--warn' : ''}`,
      style: `width:${widthPct}%`,
    });

    container.appendChild(
      el('section', { class: 'home-capacity', 'aria-label': 'Günlük kapasite' }, [
        el('div', { class: 'capacity-header' }, [
          el('span', { class: 'capacity-label', text: 'Günlük kapasite' }),
          el('span', {
            class: 'capacity-value t-tabular',
            text: estimatedMin > 0 ? `${estLabel} / ${capLabel} (%${pct})` : `0 dk / ${capLabel}`,
          }),
        ]),
        el(
          'div',
          {
            class: 'capacity-track',
            role: 'progressbar',
            'aria-label': 'Günlük kapasite doluluk oranı',
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'aria-valuenow': String(widthPct),
          },
          [fill],
        ),
      ]),
    );
  }

  // 3. Responsive 2-column layout
  const leftCol = el('div', { class: 'home-col' });
  const rightCol = el('div', { class: 'home-col' });

  // Left: Priority tasks for today
  const topTasks = sortPriorityTasks(todayOpenTasks).slice(0, 5);
  const priorityCard = el('section', { class: 'home-card', 'aria-label': 'Bugün öncelikli görevler' }, [
    el('header', { class: 'home-card-header' }, [
      el('h2', { class: 't-headline', text: 'Bugün Öncelikli' }),
      el('button', {
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Tümünü gör',
        onclick: () => onSelectView?.('today'),
      }),
    ]),
  ]);

  if (topTasks.length === 0) {
    priorityCard.appendChild(
      el('div', { class: 'home-empty' }, [
        el('p', { class: 't-subhead t-secondary', text: 'Bugün için açık görev yok.' }),
        el('button', {
          type: 'button',
          class: 'btn btn--tinted btn--compact',
          text: 'Görev ekle',
          onclick: () => onNewTask?.(),
        }),
      ]),
    );
  } else {
    const listEl = el(
      'div',
      { class: 'home-task-list' },
      topTasks.map((task) => {
        const dueMeta = task.due ? formatDue(task.due, task.dueTime) : null;
        const listObj = listsById.get(task.listId);
        const metaParts = [];
        if (dueMeta) {
          metaParts.push(
            el('span', {
              class:
                dueMeta.tone === 'danger'
                  ? 'meta-date meta-date--danger'
                  : dueMeta.tone === 'warn'
                    ? 'meta-date meta-date--warn'
                    : 'meta-date',
              text: dueMeta.label,
            }),
          );
        }
        if (task.priority && task.priority !== 'none') {
          const pClass =
            task.priority === 'high'
              ? 'pill-badge pill-badge--danger'
              : task.priority === 'medium'
                ? 'pill-badge pill-badge--warn'
                : 'pill-badge';
          metaParts.push(el('span', { class: pClass, text: PRIORITY_LABELS[task.priority] }));
        }
        if (listObj) {
          metaParts.push(el('span', { class: 't-caption-1 t-secondary', text: listObj.name }));
        }

        return el('div', { class: 'home-task-row' }, [
          el(
            'button',
            {
              type: 'button',
              class: 'task-check',
              role: 'checkbox',
              'aria-checked': String(Boolean(task.completed)),
              'aria-label': `"${task.title}" görevini tamamla`,
              onclick: (e) => {
                e.stopPropagation();
                onToggleComplete?.(task.id);
              },
            },
            [el('span', { class: 'task-check-circle' }, task.completed ? [makeIcon('check', 'icon--sm')] : [])],
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'home-task-open',
              onclick: () => onOpenTask?.(task.id),
            },
            [
              el('span', { class: 'home-task-title', text: task.title }),
              metaParts.length > 0 ? el('span', { class: 'home-task-meta' }, metaParts) : null,
            ],
          ),
        ]);
      }),
    );
    priorityCard.appendChild(listEl);
  }
  leftCol.appendChild(priorityCard);

  // Left: Lists pills card
  const listCard = el('section', { class: 'home-card', 'aria-label': 'Listeler' }, [
    el('header', { class: 'home-card-header' }, [
      el('h2', { class: 't-headline', text: 'Listeler' }),
      el('span', { class: 't-footnote t-secondary t-tabular', text: `${lists.length}` }),
    ]),
    el(
      'div',
      { class: 'home-list-pills' },
      lists.map((list) => {
        const activeCount = counts.byList instanceof Map ? (counts.byList.get(list.id) ?? 0) : 0;
        return el(
          'button',
          {
            type: 'button',
            class: 'home-list-pill',
            onclick: () => onSelectView?.(`list:${list.id}`),
          },
          [
            el('span', {
              class: 'list-dot',
              style: `background:${getColorCss(list.color)}`,
              'aria-hidden': 'true',
            }),
            el('span', { class: 'home-list-pill-name', text: list.name }),
            el('span', { class: 'home-list-pill-count t-tabular', text: String(activeCount) }),
          ],
        );
      }),
    ),
  ]);
  leftCol.appendChild(listCard);

  // Right: Compact Eisenhower Matrix preview
  const quadCounts = { q1: 0, q2: 0, q3: 0, q4: 0 };
  for (const task of tasks) {
    if (!task || task.completed || isFridge(task)) continue;
    const q = classifyQuadrant(task, today);
    quadCounts[q] = (quadCounts[q] ?? 0) + 1;
  }

  const matrixCard = el('section', { class: 'home-card', 'aria-label': 'Öncelik matrisi' }, [
    el('header', { class: 'home-card-header' }, [
      el('button', {
        type: 'button',
        class: 'home-card-title-btn t-headline',
        text: 'Öncelik Matrisi',
        onclick: () => onOpenMatrix?.(),
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Aç',
        onclick: () => onOpenMatrix?.(),
      }),
    ]),
    el(
      'div',
      { class: 'home-mini-matrix' },
      MINI_QUADRANTS.map((q) =>
        el(
          'button',
          {
            type: 'button',
            class: `home-quadrant-tile home-quadrant-tile--${q.tone}`,
            onclick: () => onOpenMatrix?.(),
          },
          [
            el('span', { class: 'home-quadrant-label', text: q.label }),
            el('span', { class: 'home-quadrant-count t-tabular', text: String(quadCounts[q.id] ?? 0) }),
          ],
        ),
      ),
    ),
  ]);
  rightCol.appendChild(matrixCard);

  // Right: Quick Links card
  const quickLinks = [
    { id: 'scheduled', label: 'Planlı', icon: 'calendar', count: counts.scheduled ?? 0 },
    { id: 'fridge', label: 'Buzdolabı', icon: 'inbox', count: counts.fridge ?? 0 },
    { id: 'completed', label: 'Tamamlanan', icon: 'check-circle', count: counts.completed ?? 0 },
  ];

  const quickCard = el('section', { class: 'home-card', 'aria-label': 'Hızlı geçiş' }, [
    el('header', { class: 'home-card-header' }, [
      el('h2', { class: 't-headline', text: 'Hızlı Geçiş' }),
    ]),
    el(
      'div',
      { class: 'home-quick-links' },
      quickLinks.map((link) =>
        el(
          'button',
          {
            type: 'button',
            class: 'home-quick-link',
            onclick: () => onSelectView?.(link.id),
          },
          [
            el('span', { class: 'home-quick-link-left' }, [
              makeIcon(link.icon, 'icon--sm'),
              el('span', { text: link.label }),
            ]),
            el('span', { class: 'sidebar-count', text: String(link.count) }),
          ],
        ),
      ),
    ),
  ]);
  rightCol.appendChild(quickCard);

  container.appendChild(el('div', { class: 'home-columns' }, [leftCol, rightCol]));
}
