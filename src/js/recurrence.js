/*
 * WillDo — Recurrence date calculation & atomic completion clone helpers.
 * Pure local calendar arithmetic (uses local YYYY-MM-DD formatting only).
 */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatLocalDateLocal(date) {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoLocal(iso) {
  if (typeof iso !== 'string' || !ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return { y, m, d, dt };
}

function daysInMonth(year, month1Based) {
  return new Date(year, month1Based, 0, 12, 0, 0, 0).getDate();
}

export const VALID_RECURRENCES = new Set(['none', 'daily', 'weekdays', 'weekly', 'monthly']);

export const RECURRENCE_LABELS = {
  none: 'Tekrarlama yok',
  daily: 'Her gün',
  weekdays: 'Hafta içi',
  weekly: 'Her hafta',
  monthly: 'Her ay',
};

/**
 * Computes the next due date (YYYY-MM-DD) for a recurring task.
 * Uses baseDate = (!due || due < todayIso) ? todayIso : due.
 * - daily: +1 day
 * - weekdays: next weekday (Fri/Sat/Sun -> Mon)
 * - weekly: +7 days
 * - monthly: +1 month with month-end clamping (Jan 31 -> Feb 28/29)
 */
export function computeNextDue(due, recurrence, todayIso) {
  if (!VALID_RECURRENCES.has(recurrence) || recurrence === 'none') {
    return { nextDue: null };
  }

  const parsedToday = parseIsoLocal(todayIso) ?? parseIsoLocal(formatLocalDateLocal(new Date()));
  const parsedDue = parseIsoLocal(due);
  const baseIso = !parsedDue || due < formatLocalDateLocal(parsedToday.dt)
    ? formatLocalDateLocal(parsedToday.dt)
    : due;
  const base = parseIsoLocal(baseIso);

  if (recurrence === 'daily') {
    const next = new Date(base.y, base.m - 1, base.d + 1, 12, 0, 0, 0);
    return { nextDue: formatLocalDateLocal(next) };
  }

  if (recurrence === 'weekdays') {
    const next = new Date(base.y, base.m - 1, base.d + 1, 12, 0, 0, 0);
    const dow = next.getDay(); // 0=Sun, 6=Sat
    if (dow === 6) next.setDate(next.getDate() + 2); // Sat -> Mon
    else if (dow === 0) next.setDate(next.getDate() + 1); // Sun -> Mon
    return { nextDue: formatLocalDateLocal(next) };
  }

  if (recurrence === 'weekly') {
    const next = new Date(base.y, base.m - 1, base.d + 7, 12, 0, 0, 0);
    return { nextDue: formatLocalDateLocal(next) };
  }

  if (recurrence === 'monthly') {
    let nextYear = base.y;
    let nextMonth = base.m + 1;
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    const maxDay = daysInMonth(nextYear, nextMonth);
    const clampedDay = Math.min(base.d, maxDay);
    const next = new Date(nextYear, nextMonth - 1, clampedDay, 12, 0, 0, 0);
    return { nextDue: formatLocalDateLocal(next) };
  }

  return { nextDue: null };
}

/**
 * Builds the fresh active clone of a completed recurring task.
 * Preserves dueTime, priority, flagged, listId, recurrence, tags, estimateMin, bucket, timeBlock, order, notes, title.
 * Clears dependsOn, increments streakCount (avoiding double count on same day), and resets completion/subtasks.
 */
export function buildRecurringClone(task, nextDue, uidFn, todayIso = null) {
  const newId = uidFn('t');
  const subtasks = Array.isArray(task.subtasks)
    ? task.subtasks.map((s) => ({
        id: uidFn('st'),
        title: s.title,
        done: false,
      }))
    : [];

  const parsedToday = parseIsoLocal(todayIso);
  const effectiveToday = parsedToday ? todayIso : formatLocalDateLocal(new Date());
  const prevStreakRaw = Number(task.streakCount ?? 0);
  const prevStreak =
    Number.isFinite(prevStreakRaw) && prevStreakRaw >= 0
      ? Math.min(100_000, Math.round(prevStreakRaw))
      : 0;
  const nextStreak =
    task.lastStreakDate === effectiveToday ? prevStreak : Math.min(100_000, prevStreak + 1);

  const timeBlock =
    task.timeBlock && typeof task.timeBlock === 'object' && !Array.isArray(task.timeBlock)
      ? { startMin: task.timeBlock.startMin, durationMin: task.timeBlock.durationMin }
      : null;

  const now = Date.now();
  return {
    id: newId,
    title: task.title,
    notes: task.notes || '',
    due: nextDue || '',
    dueTime: task.dueTime || '',
    snoozedUntil: null,
    notifiedAt: null,
    priority: task.priority || 'none',
    flagged: Boolean(task.flagged),
    listId: task.listId,
    completed: false,
    completedAt: null,
    recurrence: task.recurrence,
    tags: Array.isArray(task.tags) ? [...task.tags] : [],
    estimateMin: task.estimateMin ?? null,
    dependsOn: null,
    bucket: task.bucket === 'fridge' ? 'fridge' : 'active',
    timeBlock,
    streakCount: nextStreak,
    lastStreakDate: effectiveToday,
    order: typeof task.order === 'number' && Number.isFinite(task.order) ? task.order : 0,
    subtasks,
    createdAt: now,
    updatedAt: now,
  };
}
