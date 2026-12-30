/*
 * WillDo — Schema v2 Definitions, Local Date Helpers, Validation & v1->v2 Migration.
 */

import { normalizeTagList } from './tags.js';
import { VALID_RECURRENCES } from './recurrence.js';
import { STARTER_TEMPLATES, normalizeTemplates } from './templates.js';

export const SCHEMA_VERSION = 2;
export const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const VALID_SKINS = new Set(['apple-hig', 'windows-fluent', 'paper-ink']);
export const VALID_THEME_MODES = new Set(['system', 'light', 'dark']);
export const VALID_DENSITIES = new Set(['comfortable', 'compact']);
export const VALID_FOCUS_PROFILES = new Set(['25-5', '50-10', '15-3', 'custom']);
export const VALID_SYNC_INTERVAL_MODES = ['balanced', 'fast', 'manual'];
export const VALID_BUCKETS = ['active', 'fridge'];

export const COLOR_TOKENS = [
  { id: 'accent', label: 'Mavi', css: 'var(--accent)' },
  { id: 'green', label: 'Yeşil', css: 'var(--green)' },
  { id: 'orange', label: 'Turuncu', css: 'var(--orange)' },
  { id: 'red', label: 'Kırmızı', css: 'var(--red)' },
  { id: 'gray', label: 'Gri', css: 'var(--gray)' },
];

export const VALID_COLOR_IDS = new Set(COLOR_TOKENS.map((c) => c.id));
export const VALID_PRIORITIES = new Set(['none', 'low', 'medium', 'high']);

export const PRIORITY_LABELS = {
  none: '',
  low: 'Düşük',
  medium: 'Orta',
  high: 'Yüksek',
};

export const SMART_VIEWS = [
  { id: 'home', label: 'Ana Sayfa', icon: 'home' },
  { id: 'today', label: 'Bugün', icon: 'sun' },
  { id: 'scheduled', label: 'Planlı', icon: 'calendar' },
  { id: 'flagged', label: 'Önemli', icon: 'flag' },
  { id: 'matrix', label: 'Matris', icon: 'window' },
  { id: 'all', label: 'Tümü', icon: 'inbox' },
  { id: 'fridge', label: 'Buzdolabı', icon: 'inbox' },
  { id: 'completed', label: 'Tamamlanan', icon: 'check-circle' },
];

export const LIST_TEMPLATES = [
  {
    id: 'personal',
    label: 'Kişisel',
    desc: 'Günlük işler ve alışveriş',
    lists: [
      { id: 'personal', name: 'Kişisel', color: 'accent', order: 0 },
      { id: 'shopping', name: 'Alışveriş', color: 'orange', order: 10 },
    ],
  },
  {
    id: 'work',
    label: 'İş ve Projeler',
    desc: 'Kişisel + İş ve Projeler',
    lists: [
      { id: 'personal', name: 'Kişisel', color: 'accent', order: 0 },
      { id: 'work', name: 'İş ve Projeler', color: 'green', order: 10 },
    ],
  },
  {
    id: 'school',
    label: 'Okul',
    desc: 'Dersler, ödevler ve sınavlar',
    lists: [
      { id: 'school', name: 'Dersler', color: 'accent', order: 0 },
      { id: 'exams', name: 'Ödev & Sınav', color: 'red', order: 10 },
      { id: 'personal', name: 'Kişisel', color: 'gray', order: 20 },
    ],
  },
  {
    id: 'empty',
    label: 'Boş başla',
    desc: 'Tek bir varsayılan liste',
    lists: [
      { id: 'personal', name: 'Görevlerim', color: 'accent', order: 0 },
    ],
  },
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function formatLocalDate(date) {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isoOffset(days) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
}

export function isValidIsoDate(iso) {
  if (typeof iso !== 'string' || !ISO_DATE_RE.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

export function isValidTime(val) {
  return typeof val === 'string' && TIME_RE.test(val);
}

export function uid(prefix = 'id') {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeTimestampMs(val, fallback = 0) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n);
}

export function emptyTombstones() {
  return { tasks: {}, lists: {}, templates: {} };
}

export function pruneTombstones(rawTombstones, nowMs = Date.now()) {
  const safeNow = normalizeTimestampMs(nowMs, Date.now());
  const cutoff = Math.max(0, safeNow - TOMBSTONE_MAX_AGE_MS);
  const src = rawTombstones && typeof rawTombstones === 'object' && !Array.isArray(rawTombstones)
    ? rawTombstones
    : {};
  const result = emptyTombstones();
  for (const kind of ['tasks', 'lists', 'templates']) {
    const map = src[kind];
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [rawId, rawTs] of Object.entries(map)) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id) continue;
      if (rawTs === null || rawTs === undefined || rawTs === '' || typeof rawTs === 'boolean') continue;
      const n = Number(rawTs);
      if (!Number.isFinite(n) || n < 0) continue;
      const ts = Math.round(n);
      if (ts >= cutoff) {
        result[kind][id] = ts;
      }
    }
  }
  return result;
}

export function normalizeEstimateMin(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return null;
  return clampInt(n, 1, 1440, 1);
}

export function normalizeTimeBlock(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  const startRaw = Number(val.startMin);
  if (!Number.isFinite(startRaw)) return null;
  const durRaw = Number(val.durationMin);
  const startMin = clampInt(startRaw, 0, 1410, 0);
  const durationMin = Number.isFinite(durRaw) ? clampInt(durRaw, 15, 480, 60) : 60;
  return { startMin, durationMin };
}

export function hasDependencyCycle(tasks, taskId, candidateDependsOnId) {
  const fromId = typeof taskId === 'string' ? taskId.trim() : '';
  const targetId = typeof candidateDependsOnId === 'string' ? candidateDependsOnId.trim() : '';
  if (!fromId || !targetId) return false;
  if (fromId === targetId) return true;

  const depMap = new Map();
  if (Array.isArray(tasks)) {
    for (const t of tasks) {
      if (t && typeof t.id === 'string' && typeof t.dependsOn === 'string' && t.dependsOn.trim()) {
        depMap.set(t.id, t.dependsOn.trim());
      }
    }
  }

  const visited = new Set();
  let current = targetId;
  while (current) {
    if (current === fromId) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    current = depMap.get(current) || null;
  }
  return false;
}

export function defaultSettings() {
  return {
    skin: 'apple-hig',
    themeMode: 'system',
    density: 'comfortable',
    dailyCapacityMin: 360,
    focusQuietMode: true,
    focusProfile: '25-5',
    syncIntervalMode: 'balanced',
    autostart: false,
    minimizeToTray: true,
    notificationsEnabled: true,
    checkUpdatesOnStartup: true,
    globalShortcut: 'CommandOrControl+Shift+Space',
    pomodoroMinutes: 25,
    breakMinutes: 5,
  };
}

export function buildSampleTasks(lists) {
  const firstId = lists[0]?.id ?? 'personal';
  const secondId = lists[1]?.id ?? firstId;
  const now = Date.now();
  return [
    {
      id: 't_sample_1',
      title: 'Haftalık planı gözden geçir',
      notes: 'Öncelikli üç hedefi belirleyip takvime yerleştir.',
      due: isoOffset(0),
      dueTime: '',
      snoozedUntil: null,
      notifiedAt: null,
      priority: 'high',
      flagged: true,
      listId: firstId,
      completed: false,
      completedAt: null,
      recurrence: 'weekly',
      tags: ['planlama', 'haftalık'],
      estimateMin: 45,
      dependsOn: null,
      bucket: 'active',
      timeBlock: null,
      streakCount: 0,
      lastStreakDate: null,
      order: 0,
      subtasks: [
        { id: 'st_s1', title: 'Önceki haftadan kalanları temizle', done: true },
        { id: 'st_s2', title: 'Bugün için en fazla 3 ana iş seç', done: false },
      ],
      createdAt: now - 500000,
      updatedAt: now - 500000,
    },
    {
      id: 't_sample_2',
      title: 'WillDo arayüzünü açık ve koyu temada incele',
      notes: 'Klavye odağını ve hızlı görev ekleme kısayolunu dene.',
      due: isoOffset(0),
      dueTime: '',
      snoozedUntil: null,
      notifiedAt: null,
      priority: 'medium',
      flagged: false,
      listId: secondId,
      completed: false,
      completedAt: null,
      recurrence: 'none',
      tags: ['willdo'],
      estimateMin: 30,
      dependsOn: null,
      bucket: 'active',
      timeBlock: null,
      streakCount: 0,
      lastStreakDate: null,
      order: 10,
      subtasks: [
        { id: 'st_s3', title: 'Odak sayacını başlat', done: false },
      ],
      createdAt: now - 400000,
      updatedAt: now - 400000,
    },
    {
      id: 't_sample_3',
      title: 'Toplantı özet notlarını paylaş',
      notes: 'Karar alınan maddeleri kısa madde hâlinde ilet.',
      due: isoOffset(1),
      dueTime: '',
      snoozedUntil: null,
      notifiedAt: null,
      priority: 'medium',
      flagged: false,
      listId: secondId,
      completed: false,
      completedAt: null,
      recurrence: 'none',
      tags: ['iş'],
      estimateMin: 20,
      dependsOn: null,
      bucket: 'active',
      timeBlock: null,
      streakCount: 0,
      lastStreakDate: null,
      order: 20,
      subtasks: [],
      createdAt: now - 300000,
      updatedAt: now - 300000,
    },
    {
      id: 't_sample_4',
      title: 'Eski indirmeler klasörünü düzenle',
      notes: 'Gereksiz kurulum dosyaları temizlendi.',
      due: isoOffset(-1),
      dueTime: '',
      snoozedUntil: null,
      notifiedAt: null,
      priority: 'none',
      flagged: false,
      listId: firstId,
      completed: true,
      completedAt: new Date(now - 86400000).toISOString(),
      recurrence: 'none',
      tags: ['düzen'],
      estimateMin: null,
      dependsOn: null,
      bucket: 'active',
      timeBlock: null,
      streakCount: 0,
      lastStreakDate: null,
      order: 30,
      subtasks: [],
      createdAt: now - 100000,
      updatedAt: now - 100000,
    },
  ];
}

export function defaultState({ includeSamples = true, onboardingCompleted = false } = {}) {
  const lists = [
    { id: 'personal', name: 'Kişisel', color: 'accent', order: 0, updatedAt: 0 },
    { id: 'work', name: 'İş ve Projeler', color: 'green', order: 10, updatedAt: 0 },
  ];
  return {
    schemaVersion: SCHEMA_VERSION,
    settingsUpdatedAt: 0,
    tombstones: emptyTombstones(),
    onboarding: {
      completed: onboardingCompleted,
      userName: '',
    },
    settings: defaultSettings(),
    lists,
    tasks: includeSamples ? buildSampleTasks(lists) : [],
    focusSessions: [],
    templates: STARTER_TEMPLATES.map((t) => ({
      ...t,
      tags: [...t.tags],
      subtasks: t.subtasks.map((st) => ({ ...st })),
      updatedAt: normalizeTimestampMs(t.updatedAt, 0),
    })),
  };
}

export function createTemplateLists(templateId) {
  const tpl = LIST_TEMPLATES.find((t) => t.id === templateId) ?? LIST_TEMPLATES[1];
  const now = Date.now();
  return tpl.lists.map((l) => ({ ...l, updatedAt: now }));
}

function normalizeIsoTimestamp(val) {
  if (typeof val !== 'string' || !val.trim()) return null;
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object') return defaultState();

  const rawLists = Array.isArray(parsed.lists) ? parsed.lists : [];
  const seenListIds = new Set();
  const lists = [];
  rawLists.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return;
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('list');
    if (seenListIds.has(id)) id = uid('list');
    seenListIds.add(id);
    const color = typeof raw.color === 'string' && VALID_COLOR_IDS.has(raw.color) ? raw.color : 'accent';
    const order =
      typeof raw.order === 'number' && Number.isFinite(raw.order) ? Math.round(raw.order) : idx * 10;
    const updatedAt = normalizeTimestampMs(raw.updatedAt, normalizeTimestampMs(raw.createdAt, 0));
    lists.push({ id, name, color, order, updatedAt });
  });

  if (lists.length === 0) {
    lists.push(
      { id: 'personal', name: 'Kişisel', color: 'accent', order: 0, updatedAt: 0 },
      { id: 'work', name: 'İş ve Projeler', color: 'green', order: 10, updatedAt: 0 },
    );
    seenListIds.add('personal');
    seenListIds.add('work');
  }

  lists.sort((a, b) => a.order - b.order);

  const fallbackListId = lists[0].id;
  const rawTasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
  const seenTaskIds = new Set();
  const tasks = [];
  rawTasks.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) return;
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('t');
    if (seenTaskIds.has(id)) id = uid('t');
    seenTaskIds.add(id);

    const seenSubIds = new Set();
    const subtasks = [];
    if (Array.isArray(raw.subtasks)) {
      for (const s of raw.subtasks) {
        if (!s || typeof s !== 'object') continue;
        const stTitle = typeof s.title === 'string' ? s.title.trim() : '';
        if (!stTitle) continue;
        let stId = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : uid('st');
        if (seenSubIds.has(stId)) stId = uid('st');
        seenSubIds.add(stId);
        const done = Boolean(s.done ?? s.completed);
        subtasks.push({ id: stId, title: stTitle, done });
      }
    }

    const due = isValidIsoDate(raw.due) ? raw.due : '';
    const dueTime = isValidTime(raw.dueTime) ? raw.dueTime : '';
    const priority =
      typeof raw.priority === 'string' && VALID_PRIORITIES.has(raw.priority) ? raw.priority : 'none';
    const recurrence =
      typeof raw.recurrence === 'string' && VALID_RECURRENCES.has(raw.recurrence) ? raw.recurrence : 'none';
    const listId =
      typeof raw.listId === 'string' && seenListIds.has(raw.listId) ? raw.listId : fallbackListId;
    const completed = Boolean(raw.completed);
    const createdAt = normalizeTimestampMs(raw.createdAt, Date.now());
    const updatedAt = normalizeTimestampMs(raw.updatedAt, createdAt);
    const order =
      typeof raw.order === 'number' && Number.isFinite(raw.order) ? Math.round(raw.order) : idx * 10;
    const rawDependsOn = typeof raw.dependsOn === 'string' ? raw.dependsOn.trim() : '';
    const dependsOn = rawDependsOn && rawDependsOn !== id ? rawDependsOn : null;
    const bucket =
      typeof raw.bucket === 'string' && VALID_BUCKETS.includes(raw.bucket) ? raw.bucket : 'active';
    const timeBlock = normalizeTimeBlock(raw.timeBlock);
    const streakCount = clampInt(raw.streakCount, 0, 100_000, 0);
    const lastStreakDate = isValidIsoDate(raw.lastStreakDate) ? raw.lastStreakDate : null;

    tasks.push({
      id,
      title,
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      due,
      dueTime,
      snoozedUntil: normalizeIsoTimestamp(raw.snoozedUntil),
      notifiedAt: normalizeIsoTimestamp(raw.notifiedAt),
      priority,
      flagged: Boolean(raw.flagged),
      listId,
      completed,
      completedAt: completed ? normalizeIsoTimestamp(raw.completedAt) : null,
      recurrence,
      tags: normalizeTagList(raw.tags),
      estimateMin: normalizeEstimateMin(raw.estimateMin),
      dependsOn,
      bucket,
      timeBlock,
      streakCount,
      lastStreakDate,
      order,
      subtasks,
      createdAt,
      updatedAt,
    });
  });

  const rawOnboarding = parsed.onboarding && typeof parsed.onboarding === 'object' ? parsed.onboarding : {};
  const onboarding = {
    completed: Boolean(rawOnboarding.completed),
    userName: typeof rawOnboarding.userName === 'string' ? rawOnboarding.userName.trim().slice(0, 60) : '',
  };

  const defaults = defaultSettings();
  const rawSettings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
  const rawSkin = typeof rawSettings.skin === 'string' ? rawSettings.skin.trim() : '';
  const rawThemeMode = typeof rawSettings.themeMode === 'string' ? rawSettings.themeMode.trim() : '';
  const rawDensity = typeof rawSettings.density === 'string' ? rawSettings.density.trim() : '';
  const rawProfile = typeof rawSettings.focusProfile === 'string' ? rawSettings.focusProfile.trim() : '';
  const rawSyncInterval = typeof rawSettings.syncIntervalMode === 'string' ? rawSettings.syncIntervalMode.trim() : '';
  const settings = {
    skin: VALID_SKINS.has(rawSkin) ? rawSkin : defaults.skin,
    themeMode: VALID_THEME_MODES.has(rawThemeMode) ? rawThemeMode : defaults.themeMode,
    density: VALID_DENSITIES.has(rawDensity) ? rawDensity : defaults.density,
    dailyCapacityMin: clampInt(rawSettings.dailyCapacityMin, 30, 960, defaults.dailyCapacityMin),
    focusQuietMode:
      rawSettings.focusQuietMode === undefined
        ? defaults.focusQuietMode
        : Boolean(rawSettings.focusQuietMode),
    focusProfile: VALID_FOCUS_PROFILES.has(rawProfile) ? rawProfile : defaults.focusProfile,
    syncIntervalMode: VALID_SYNC_INTERVAL_MODES.includes(rawSyncInterval)
      ? rawSyncInterval
      : defaults.syncIntervalMode,
    autostart: Boolean(rawSettings.autostart ?? defaults.autostart),
    minimizeToTray: rawSettings.minimizeToTray === undefined ? defaults.minimizeToTray : Boolean(rawSettings.minimizeToTray),
    notificationsEnabled:
      rawSettings.notificationsEnabled === undefined
        ? defaults.notificationsEnabled
        : Boolean(rawSettings.notificationsEnabled),
    checkUpdatesOnStartup:
      rawSettings.checkUpdatesOnStartup === undefined
        ? defaults.checkUpdatesOnStartup
        : Boolean(rawSettings.checkUpdatesOnStartup),
    globalShortcut:
      typeof rawSettings.globalShortcut === 'string' && rawSettings.globalShortcut.trim()
        ? rawSettings.globalShortcut.trim()
        : defaults.globalShortcut,
    pomodoroMinutes: clampInt(rawSettings.pomodoroMinutes, 5, 90, defaults.pomodoroMinutes),
    breakMinutes: clampInt(rawSettings.breakMinutes, 1, 30, defaults.breakMinutes),
  };

  const focusSessions = [];
  const seenSessionIds = new Set();
  if (Array.isArray(parsed.focusSessions)) {
    for (const raw of parsed.focusSessions) {
      if (!raw || typeof raw !== 'object') continue;
      let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('fs');
      if (seenSessionIds.has(id)) id = uid('fs');
      seenSessionIds.add(id);
      const startedAt =
        typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : Date.now();
      const endedAt = normalizeTimestampMs(raw.endedAt, null);
      const durationMin = clampInt(raw.durationMin, 1, 180, settings.pomodoroMinutes);
      const taskId = typeof raw.taskId === 'string' && raw.taskId.trim() ? raw.taskId.trim() : null;
      focusSessions.push({
        id,
        taskId,
        startedAt,
        endedAt,
        durationMin,
        completed: raw.completed === undefined ? true : Boolean(raw.completed),
      });
    }
  }

  const templates = Array.isArray(parsed.templates)
    ? normalizeTemplates(parsed.templates).map((tpl, idx) => {
        const rawMatch = parsed.templates.find((r) => r && r.id === tpl.id) ?? parsed.templates[idx];
        return {
          ...tpl,
          updatedAt: normalizeTimestampMs(
            tpl.updatedAt ?? rawMatch?.updatedAt,
            normalizeTimestampMs(rawMatch?.createdAt, 0),
          ),
        };
      })
    : [];

  return {
    schemaVersion: SCHEMA_VERSION,
    settingsUpdatedAt: normalizeTimestampMs(parsed.settingsUpdatedAt, 0),
    tombstones: pruneTombstones(parsed.tombstones),
    onboarding,
    settings,
    lists,
    tasks,
    focusSessions,
    templates,
  };
}

/**
 * Migrates a legacy v1 WillDo state ({ lists, tasks }) to Schema v2.
 * Preserves all lists, tasks, and subtasks; sets schemaVersion = 2 and marks onboarding completed
 * so existing users aren't interrupted unnecessarily (wizard remains re-openable in Settings).
 */
export function normalizeV1ToV2(v1Parsed) {
  if (!v1Parsed || typeof v1Parsed !== 'object') return defaultState();
  const normalized = normalizeState({
    ...v1Parsed,
    schemaVersion: SCHEMA_VERSION,
    onboarding: {
      completed: true,
      userName: '',
    },
    settings: defaultSettings(),
    focusSessions: [],
  });
  return normalized;
}
