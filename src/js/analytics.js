/*
 * WillDo — Local-Date Productivity Heatmap & Weekly Report Analytics
 * Zero dependencies; uses local calendar dates exclusively (no UTC slicing).
 */

import { formatLocalDate, isValidIsoDate } from './schema.js';
import { el, makeIcon } from './dom.js';

function shiftIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return formatLocalDate(new Date(y, m - 1, d + days, 12, 0, 0, 0));
}

function localDateFromTimestamp(value) {
  if (value === null || value === undefined || value === '') return '';
  let ms = NaN;
  if (typeof value === 'number' && Number.isFinite(value)) {
    ms = value;
  } else if (typeof value === 'string') {
    ms = Date.parse(value);
  }
  if (!Number.isFinite(ms)) return '';
  return formatLocalDate(new Date(ms));
}

function scoreToLevel(score) {
  if (score <= 0) return 0;
  if (score < 2) return 1;
  if (score < 4) return 2;
  if (score < 7) return 3;
  return 4;
}

function formatDayTooltip(iso, tasksDone, focusMin) {
  const [y, m, d] = iso.split('-').map(Number);
  const label = new Date(y, m - 1, d, 12, 0, 0, 0).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  if (tasksDone === 0 && focusMin === 0) return `${label}: Etkinlik yok`;
  const parts = [];
  if (tasksDone > 0) parts.push(`${tasksDone} görev`);
  if (focusMin > 0) parts.push(`${focusMin} dk odak`);
  return `${label}: ${parts.join(', ')}`;
}

function formatShortDateTr(iso) {
  if (!isValidIsoDate(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'short',
  });
}

/**
 * Computes daily heatmap metrics across the trailing `weeks * 7` local calendar days.
 * @param {Array} tasks
 * @param {Array} focusSessions
 * @param {string} [todayIso]
 * @param {number} [weeks=26]
 */
export function computeHeatmapData(
  tasks = [],
  focusSessions = [],
  todayIso = formatLocalDate(new Date()),
  weeks = 26,
) {
  const endIso = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const safeWeeks = Math.max(1, Math.min(104, Math.round(Number(weeks) || 26)));
  const totalDays = safeWeeks * 7;
  const startIso = shiftIso(endIso, -(totalDays - 1));

  const taskCounts = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task?.completed || !task.completedAt) continue;
    const dateIso = localDateFromTimestamp(task.completedAt);
    if (!dateIso || dateIso < startIso || dateIso > endIso) continue;
    taskCounts.set(dateIso, (taskCounts.get(dateIso) ?? 0) + 1);
  }

  const focusCounts = new Map();
  for (const session of Array.isArray(focusSessions) ? focusSessions : []) {
    if (!session || session.completed === false) continue;
    const dateIso = localDateFromTimestamp(session.startedAt ?? session.endedAt);
    if (!dateIso || dateIso < startIso || dateIso > endIso) continue;
    const min = Number(session.durationMin);
    if (!Number.isFinite(min) || min <= 0) continue;
    focusCounts.set(dateIso, (focusCounts.get(dateIso) ?? 0) + Math.round(min));
  }

  const days = [];
  let totalTasks = 0;
  let totalFocusMin = 0;
  let activeDays = 0;
  let bestStreak = 0;
  let currentStreak = 0;

  for (let i = 0; i < totalDays; i += 1) {
    const dateIso = shiftIso(startIso, i);
    const tasksDone = taskCounts.get(dateIso) ?? 0;
    const focusMin = focusCounts.get(dateIso) ?? 0;
    const score = Math.round((tasksDone + focusMin / 25) * 100) / 100;
    const level = scoreToLevel(score);

    days.push({ dateIso, tasksDone, focusMin, score, level });
    totalTasks += tasksDone;
    totalFocusMin += focusMin;

    if (score > 0) {
      activeDays += 1;
      currentStreak += 1;
      if (currentStreak > bestStreak) bestStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  return { days, totalTasks, totalFocusMin, activeDays, bestStreak };
}

/**
 * Computes a trailing 7-day weekly productivity summary (inclusive of `todayIso`).
 * @param {Array} tasks
 * @param {Array} focusSessions
 * @param {string} [todayIso]
 */
export function computeWeeklyReport(
  tasks = [],
  focusSessions = [],
  todayIso = formatLocalDate(new Date()),
) {
  const endIso = isValidIsoDate(todayIso) ? todayIso : formatLocalDate(new Date());
  const startIso = shiftIso(endIso, -6);

  let completedCount = 0;
  let overdueCount = 0;
  const tagCounts = new Map();
  const streaks = [];

  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task) continue;
    if (task.completed && task.completedAt) {
      const doneIso = localDateFromTimestamp(task.completedAt);
      if (doneIso && doneIso >= startIso && doneIso <= endIso) {
        completedCount += 1;
        if (Array.isArray(task.tags)) {
          for (const tag of task.tags) {
            if (typeof tag === 'string' && tag.trim()) {
              const key = tag.trim();
              tagCounts.set(key, (tagCounts.get(key) ?? 0) + 1);
            }
          }
        }
      }
    } else if (!task.completed && task.bucket !== 'fridge' && isValidIsoDate(task.due) && task.due < endIso) {
      overdueCount += 1;
    }

    const streakCount = Number(task.streakCount ?? 0);
    if (Number.isFinite(streakCount) && streakCount > 0 && typeof task.title === 'string') {
      streaks.push({ title: task.title, streakCount: Math.round(streakCount) });
    }
  }

  let focusMinutes = 0;
  let focusSessionsCount = 0;
  for (const session of Array.isArray(focusSessions) ? focusSessions : []) {
    if (!session || session.completed === false) continue;
    const dateIso = localDateFromTimestamp(session.startedAt ?? session.endedAt);
    if (!dateIso || dateIso < startIso || dateIso > endIso) continue;
    const min = Number(session.durationMin);
    if (!Number.isFinite(min) || min <= 0) continue;
    focusMinutes += Math.round(min);
    focusSessionsCount += 1;
  }

  const topTags = [...tagCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'tr'))
    .slice(0, 5);

  const topStreaks = streaks
    .sort((a, b) => b.streakCount - a.streakCount || a.title.localeCompare(b.title, 'tr'))
    .slice(0, 5);

  return {
    startIso,
    endIso,
    completedCount,
    focusMinutes,
    focusSessionsCount,
    overdueCount,
    topTags,
    topStreaks,
  };
}

/**
 * Renders an accessible contribution-style heatmap using `--heat-0..4` tokens.
 * @param {HTMLElement} container
 * @param {{ days: Array, totalTasks: number, totalFocusMin: number, activeDays: number, bestStreak: number }} data
 */
export function renderHeatmap(container, data) {
  if (!container) return;
  container.textContent = '';

  const days = Array.isArray(data?.days) ? data.days : [];
  const totalTasks = Number(data?.totalTasks ?? 0);
  const totalFocusMin = Number(data?.totalFocusMin ?? 0);
  const activeDays = Number(data?.activeDays ?? 0);
  const bestStreak = Number(data?.bestStreak ?? 0);

  const summaryText = `Etkinlik ısı haritası: ${activeDays} aktif gün, ${totalTasks} tamamlanan görev, ${totalFocusMin} dakika odak, en iyi seri ${bestStreak} gün.`;

  const gridEl = el('div', { class: 'heatmap-grid' });
  for (let i = 0; i < days.length; i += 7) {
    const weekCol = el('div', { class: 'heatmap-week' });
    const slice = days.slice(i, i + 7);
    for (const day of slice) {
      const level = Math.max(0, Math.min(4, Math.round(Number(day.level) || 0)));
      const tooltip = formatDayTooltip(day.dateIso, day.tasksDone, day.focusMin);
      weekCol.appendChild(
        el('span', {
          class: `heatmap-cell heatmap-cell--${level}`,
          'data-level': String(level),
          'data-date': day.dateIso,
          title: tooltip,
        }),
      );
    }
    gridEl.appendChild(weekCol);
  }

  const legend = el('div', { class: 'heatmap-legend', 'aria-hidden': 'true' }, [
    el('span', { class: 't-caption-2 t-secondary', text: 'Az' }),
    ...[0, 1, 2, 3, 4].map((lv) => el('span', { class: `heatmap-cell heatmap-cell--${lv}` })),
    el('span', { class: 't-caption-2 t-secondary', text: 'Çok' }),
  ]);

  const statsRow = el('div', { class: 'heatmap-summary' }, [
    el('span', { class: 't-footnote t-secondary t-tabular', text: `${activeDays} aktif gün` }),
    el('span', { class: 't-footnote t-secondary t-tabular', text: `${totalTasks} görev` }),
    el('span', { class: 't-footnote t-secondary t-tabular', text: `${totalFocusMin} dk odak` }),
    el('span', { class: 't-footnote t-secondary t-tabular', text: `En iyi seri: ${bestStreak} gün` }),
  ]);

  const root = el(
    'div',
    {
      class: 'heatmap-wrap',
      role: 'img',
      'aria-label': summaryText,
    },
    [
      el('div', { class: 'heatmap-scroll' }, [gridEl]),
      el('div', { class: 'heatmap-footer' }, [statsRow, legend]),
    ],
  );

  container.appendChild(root);
}

/**
 * Renders the weekly productivity report card (zero emojis, crisp SVG icons).
 * @param {HTMLElement} container
 * @param {object} report
 */
export function renderWeeklyReport(container, report) {
  if (!container) return;
  container.textContent = '';

  const rangeText =
    report?.startIso && report?.endIso
      ? `${formatShortDateTr(report.startIso)} – ${formatShortDateTr(report.endIso)}`
      : 'Son 7 gün';

  const makeKpi = (iconName, label, value, toneClass = '') =>
    el('div', { class: `weekly-kpi ${toneClass}`.trim() }, [
      el('div', { class: 'weekly-kpi-head' }, [
        makeIcon(iconName, 'icon--sm'),
        el('span', { class: 't-caption-1 t-secondary', text: label }),
      ]),
      el('span', { class: 'weekly-kpi-value t-tabular', text: String(value) }),
    ]);

  const kpiGrid = el('div', { class: 'weekly-kpi-grid' }, [
    makeKpi('check-circle', 'Tamamlanan', report?.completedCount ?? 0, 'weekly-kpi--ok'),
    makeKpi('timer', 'Odak süresi', `${report?.focusMinutes ?? 0} dk`, 'weekly-kpi--accent'),
    makeKpi('clock', 'Odak seansı', report?.focusSessionsCount ?? 0),
    makeKpi(
      'flag',
      'Geciken',
      report?.overdueCount ?? 0,
      (report?.overdueCount ?? 0) > 0 ? 'weekly-kpi--danger' : '',
    ),
  ]);

  const topTags = Array.isArray(report?.topTags) ? report.topTags : [];
  const tagsSection = el('section', { class: 'weekly-section' }, [
    el('h3', { class: 'weekly-section-title' }, [
      makeIcon('tag', 'icon--sm'),
      el('span', { text: 'Öne çıkan etiketler' }),
    ]),
    topTags.length > 0
      ? el(
          'div',
          { class: 'weekly-tag-list' },
          topTags.map((item) =>
            el('span', { class: 'weekly-tag-pill t-tabular' }, [
              el('span', { text: `#${item.tag}` }),
              el('span', { class: 'weekly-tag-count', text: String(item.count) }),
            ]),
          ),
        )
      : el('p', { class: 't-footnote t-secondary weekly-empty', text: 'Bu hafta etiketli görev tamamlanmadı.' }),
  ]);

  const topStreaks = Array.isArray(report?.topStreaks) ? report.topStreaks : [];
  const streaksSection = el('section', { class: 'weekly-section' }, [
    el('h3', { class: 'weekly-section-title' }, [
      makeIcon('repeat', 'icon--sm'),
      el('span', { text: 'En güçlü seriler' }),
    ]),
    topStreaks.length > 0
      ? el(
          'ul',
          { class: 'weekly-streak-list' },
          topStreaks.map((item) =>
            el('li', { class: 'weekly-streak-item' }, [
              el('span', { class: 'weekly-streak-title', text: item.title }),
              el('span', { class: 'streak-badge t-tabular', text: `${item.streakCount} seri` }),
            ]),
          ),
        )
      : el('p', { class: 't-footnote t-secondary weekly-empty', text: 'Aktif tekrar serisi bulunmuyor.' }),
  ]);

  container.appendChild(
    el('div', { class: 'weekly-report' }, [
      el('div', { class: 'weekly-header' }, [
        el('span', { class: 't-headline', text: 'Haftalık özet' }),
        el('span', { class: 't-footnote t-secondary t-tabular', text: rangeText }),
      ]),
      kpiGrid,
      el('div', { class: 'weekly-sections-grid' }, [tagsSection, streaksSection]),
    ]),
  );
}
