/*
 * WillDo v0.2.3 — Main Window Orchestrator (ES Module, zero bundler)
 */

import {
  COLOR_TOKENS,
  PRIORITY_LABELS,
  SMART_VIEWS,
  clampInt,
  hasDependencyCycle,
  isValidIsoDate,
  isValidTime,
  isoOffset,
  normalizeEstimateMin,
  normalizeState,
  uid,
} from './schema.js';
import { SKINS, THEME_MODES, applyDensity, applySkin, applyThemeMode, getNextThemeMode } from './skin.js';
import { collectAllTags, mergeTags, normalizeTag, normalizeTagList } from './tags.js';
import { formatEstimate, parseQuickInput } from './nlp.js';
import { RECURRENCE_LABELS, buildRecurringClone, computeNextDue } from './recurrence.js';
import { createVoiceDictation, isVoiceSupported } from './voice.js';
import { attachTaskSwipe } from './swipe.js';
import { renderHomeView } from './home.js';
import { renderMatrixView } from './matrix.js';
import { renderTimeBlockPanel } from './timeblock.js';
import {
  checkForUpdates,
  downloadAndInstallUpdate,
  exportData,
  getPlatformInfo,
  getWindowState,
  importData,
  isDesktop,
  listenEvent,
  loadInitialState,
  onWindowResized,
  openQuickAddWindow,
  openReleasePage,
  reloadDesktopState,
  saveStateToStorage,
  setAlwaysOnTop,
  setFocusQuietActive,
  setReminderAction,
  triggerAndroidApkInstall,
  windowClose,
  windowMinimize,
  windowToggleMaximize,
} from './storage.js';
import { createSyncManager } from './sync.js';
import {
  attachSidebarDropTarget,
  attachTaskDragHandlers,
  moveTaskByOffset,
  reorderTasksInList,
} from './dnd.js';
import { createReminderManager, playNotificationChime } from './reminders.js';
import { createFocusTimer } from './timer.js';
import { createOnboardingWizard } from './onboarding.js';
import { createSettingsDialog } from './settings.js';
import { createCommandPalette } from './palette.js';
import { createRolloverDialog } from './rollover.js';
import {
  MAX_TEMPLATES,
  createTemplatesDialog,
  instantiateTemplate,
  taskToTemplate,
} from './templates.js';
import { createBulkController } from './bulk.js';
import {
  announce,
  bindRadioGroupKeys,
  bindSafeBackdropClose,
  el,
  formatDue,
  getColorCss,
  installWebViewHardening,
  makeIcon,
} from './dom.js';

const MAX_HISTORY = 20;
const MAX_NAV_HISTORY = 30;
const UNDO_HIDE_MS = 6000;
const SEARCH_RENDER_DEBOUNCE_MS = 120;
const SEARCH_ANNOUNCE_MS = 300;
const PERSIST_COALESCE_MS = 150;

let state = null;
let currentView = 'home';
const navHistory = [];
let lastBackExitPromptAt = 0;
let searchQuery = '';
let selectedTags = []; // AND-logic multi-tag filter
let editingTaskId = null;
let draftSubtasks = [];
let draftTags = [];
let draftPriority = 'none';
let draftFlagged = false;
let draftListColor = 'accent';

const undoStack = [];
const redoStack = [];
let undoTimer = null;
let undoPaused = false;
let searchRenderTimer = null;
let searchAnnounceTimer = null;
let pendingPersistTimer = null;
let pendingPersistNeedsSync = false;
let pendingDialogFocus = null;
let dialogFocusOverride = null;
let storageErrorAnnounced = false;

let reminderManager = null;
let focusTimer = null;
let onboardingWizard = null;
let settingsDialog = null;
let commandPalette = null;
let rolloverDialog = null;
let templatesDialog = null;
let bulkController = null;
let syncManager = null;
let isMobile = false;
let isAlwaysOnTop = false;
let latestReleaseUrl = '';
let latestUpdateInfo = null;
let cachedAndroidApkFile = '';
let updateBusy = false;
let activeSettingsUpdateTextCb = null;
let hideLockedTasks = false;
let showTimeBlock = false;
let voiceController = null;
let voiceBaseText = '';
let swipeCleanups = [];

const SVG_NS_APP = 'http://www.w3.org/2000/svg';

function makeCustomSvg(sizeClass, draw) {
  const svg = document.createElementNS(SVG_NS_APP, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', sizeClass ? `icon ${sizeClass}` : 'icon');
  const add = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS_APP, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  };
  draw(add);
  return svg;
}

function makeViewIcon(viewId, fallbackIcon) {
  if (viewId === 'matrix') {
    return makeCustomSvg('', (add) => {
      add('rect', { x: 3, y: 3, width: 8, height: 8, rx: 1.5 });
      add('rect', { x: 13, y: 3, width: 8, height: 8, rx: 1.5 });
      add('rect', { x: 3, y: 13, width: 8, height: 8, rx: 1.5 });
      add('rect', { x: 13, y: 13, width: 8, height: 8, rx: 1.5 });
    });
  }
  if (viewId === 'fridge') {
    return makeCustomSvg('', (add) => {
      add('line', { x1: 12, y1: 2, x2: 12, y2: 22 });
      add('line', { x1: 2, y1: 12, x2: 22, y2: 12 });
      add('line', { x1: 4.93, y1: 4.93, x2: 19.07, y2: 19.07 });
      add('line', { x1: 19.07, y1: 4.93, x2: 4.93, y2: 19.07 });
    });
  }
  return makeIcon(fallbackIcon);
}

function makeMiniIcon(kind) {
  if (kind === 'lock') {
    return makeCustomSvg('icon--xs', (add) => {
      add('rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 });
      add('path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' });
    });
  }
  if (kind === 'streak') {
    return makeCustomSvg('icon--xs', (add) => {
      add('path', { d: 'M12 2c.6 3.2-1.8 4.9-2.8 6.8-.9 1.6-1.2 3.1-1.2 4.2a4 4 0 0 0 8 0c0-2.6-1.6-5-3-7 .1 2-1.1 3.1-1.1 3.1' });
    });
  }
  return makeIcon(kind, 'icon--xs');
}

function isFridgeTask(task) {
  return task?.bucket === 'fridge';
}

function getLockingPrerequisite(task) {
  if (!task?.dependsOn) return null;
  const prereq = state?.tasks?.find((t) => t.id === task.dependsOn);
  if (prereq && !prereq.completed) return prereq;
  return null;
}

function minutesToHHMM(totalMin) {
  const safe = clampInt(totalMin, 0, 1410, 540);
  const hh = String(Math.floor(safe / 60)).padStart(2, '0');
  const mm = String(safe % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function hhmmToMinutes(str) {
  if (typeof str !== 'string') return 540;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(str.trim());
  if (!m) return 540;
  return clampInt(Number(m[1]) * 60 + Number(m[2]), 0, 1410, 540);
}

function isTouchSwipeEnabled() {
  if (isMobile || document.documentElement.classList.contains('is-mobile')) return true;
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches);
}

function clearSwipeListeners() {
  for (const fn of swipeCleanups) {
    try {
      fn();
    } catch {
      // Ignore cleanup errors
    }
  }
  swipeCleanups = [];
}

function computeNextStreakForCompletion(task, todayIso) {
  const prevRaw = Number(task?.streakCount ?? 0);
  const prev = Number.isFinite(prevRaw) && prevRaw >= 0 ? Math.min(100_000, Math.round(prevRaw)) : 0;
  if (task?.lastStreakDate === todayIso) return prev;
  return Math.min(100_000, prev + 1);
}

function announceUnlockedDependents(completedTaskId) {
  const unlocked = (state?.tasks || []).filter(
    (t) => !t.completed && t.dependsOn === completedTaskId,
  );
  if (unlocked.length === 0) return;
  if (unlocked.length === 1) {
    announce(`${unlocked[0].title} görevinin kilidi açıldı!`);
  } else {
    announce(`${unlocked.map((t) => t.title).join(', ')} görevlerinin kilidi açıldı!`);
  }
}

function stampUpdated(item, ts = Date.now()) {
  if (item && typeof item === 'object') {
    item.updatedAt = ts;
  }
  return item;
}

function ensureTombstones() {
  if (!state.tombstones || typeof state.tombstones !== 'object') {
    state.tombstones = { tasks: {}, lists: {}, templates: {} };
  }
  for (const kind of ['tasks', 'lists', 'templates']) {
    if (!state.tombstones[kind] || typeof state.tombstones[kind] !== 'object') {
      state.tombstones[kind] = {};
    }
  }
  return state.tombstones;
}

function recordTombstone(kind, id, ts = Date.now()) {
  if (!id) return;
  ensureTombstones()[kind][id] = ts;
}

function clearTombstone(kind, id) {
  if (!id || !state?.tombstones?.[kind]) return;
  delete state.tombstones[kind][id];
}

function sharedSettingsSnapshot(s) {
  return JSON.stringify({
    skin: s?.settings?.skin,
    density: s?.settings?.density,
    focusProfile: s?.settings?.focusProfile,
    focusQuietMode: s?.settings?.focusQuietMode,
    syncIntervalMode: s?.settings?.syncIntervalMode,
    userName: s?.onboarding?.userName,
  });
}

function stampSettingsUpdated(ts = Date.now()) {
  state.settingsUpdatedAt = ts;
}

function formatLastSyncLabel(lastSyncAt) {
  if (!lastSyncAt) return 'Henüz eşitlenmedi';
  const d = typeof lastSyncAt === 'number' ? new Date(lastSyncAt) : new Date(String(lastSyncAt));
  if (Number.isNaN(d.getTime())) return 'Henüz eşitlenmedi';
  return d.toLocaleString('tr-TR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function updateSyncButton(status) {
  const btn = document.getElementById('btn-sync-now');
  if (!btn) return;
  const connected = Boolean(status?.connected);
  btn.hidden = !connected;
  if (!connected) {
    btn.classList.remove('is-syncing');
    btn.removeAttribute('aria-busy');
    return;
  }
  const syncing = Boolean(status?.syncing);
  btn.classList.toggle('is-syncing', syncing);
  btn.setAttribute('aria-busy', String(syncing));
  btn.disabled = syncing;
  const tip = syncing
    ? 'Eşitleniyor…'
    : `Şimdi eşitle — Son eşitleme: ${formatLastSyncLabel(status?.lastSyncAt)}`;
  btn.setAttribute('title', tip);
  btn.setAttribute('aria-label', 'Şimdi eşitle');
}

function updateSidebarThemeButton() {
  const btn = document.getElementById('btn-sidebar-theme');
  const iconHost = document.getElementById('sidebar-theme-icon');
  const labelEl = document.getElementById('sidebar-theme-label');
  if (!btn || !state?.settings) return;
  const mode = state.settings.themeMode || 'system';
  const meta = THEME_MODES.find((m) => m.id === mode) ?? THEME_MODES[0];
  const label = `Tema: ${meta.label}`;
  const iconName = mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'monitor';
  if (iconHost) {
    iconHost.textContent = '';
    iconHost.appendChild(makeIcon(iconName));
  }
  if (labelEl) labelEl.textContent = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}

function applyAppearance() {
  if (!state?.settings) return;
  applySkin(state.settings.skin);
  applyThemeMode(state.settings.themeMode);
  applyDensity(state.settings.density);
  updateSidebarThemeButton();
}

function cloneDataSlice() {
  const slice = {
    lists: state.lists,
    tasks: state.tasks,
    templates: state.templates,
    tombstones: ensureTombstones(),
  };
  if (typeof structuredClone === 'function') {
    return structuredClone(slice);
  }
  return JSON.parse(JSON.stringify(slice));
}

function applyDataSlice(slice) {
  const copy = (val) => (typeof structuredClone === 'function' ? structuredClone(val) : JSON.parse(JSON.stringify(val)));
  state.lists = copy(slice.lists);
  state.tasks = copy(slice.tasks);
  state.templates = copy(slice.templates);
  state.tombstones = slice.tombstones ? copy(slice.tombstones) : { tasks: {}, lists: {}, templates: {} };
}

function getOverdueTasks() {
  const today = isoOffset(0);
  const listsById = new Map((state?.lists || []).map((l) => [l.id, l.name]));
  return (state?.tasks || [])
    .filter((t) => !t.completed && !isFridgeTask(t) && Boolean(t.due) && t.due < today)
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : (a.order ?? 0) - (b.order ?? 0)))
    .map((t) => ({
      ...t,
      listName: listsById.get(t.listId) || '',
    }));
}

function renderRolloverBanner() {
  const banner = document.getElementById('rollover-banner');
  const titleEl = document.getElementById('rollover-banner-title');
  if (!banner || !titleEl) return;

  if (currentView !== 'today') {
    banner.hidden = true;
    return;
  }

  const overdue = getOverdueTasks();
  if (overdue.length === 0) {
    banner.hidden = true;
    return;
  }

  titleEl.textContent = `Dünden kalan ${overdue.length} gecikmiş görev var`;
  banner.hidden = false;
}

function syncSelectModeButton() {
  const btn = document.getElementById('btn-select-mode');
  if (!btn) return;
  const active = Boolean(bulkController?.isSelectionMode());
  btn.setAttribute('aria-pressed', String(active));
  btn.textContent = active ? 'Seçimi bitir' : 'Seç';
}

function cloneItem(val) {
  return typeof structuredClone === 'function' ? structuredClone(val) : JSON.parse(JSON.stringify(val));
}

function executeRolloverAction(action, taskId = null) {
  const today = isoOffset(0);
  const tomorrow = isoOffset(1);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let message = '';
  let undoFn = null;
  let redoFn = null;

  if (action === 'moveAllToday') {
    const targets = state.tasks.filter((t) => !t.completed && !isFridgeTask(t) && Boolean(t.due) && t.due < today);
    if (targets.length === 0) return;
    const beforeItems = targets.map((t) => ({
      id: t.id,
      due: t.due,
      notifiedAt: t.notifiedAt,
      snoozedUntil: t.snoozedUntil,
    }));
    for (const t of targets) {
      t.due = today;
      t.notifiedAt = null;
      t.snoozedUntil = null;
      stampUpdated(t, now);
    }
    message = `${targets.length} gecikmiş görev bugüne alındı.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const prev of beforeItems) {
        const target = state.tasks.find((t) => t.id === prev.id);
        if (target) {
          target.due = prev.due;
          target.notifiedAt = prev.notifiedAt;
          target.snoozedUntil = prev.snoozedUntil;
          stampUpdated(target, undoNow);
        }
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const prev of beforeItems) {
        const target = state.tasks.find((t) => t.id === prev.id);
        if (target) {
          target.due = today;
          target.notifiedAt = null;
          target.snoozedUntil = null;
          stampUpdated(target, redoNow);
        }
      }
    };
  } else {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (action === 'today' || action === 'tomorrow') {
      const nextDue = action === 'today' ? today : tomorrow;
      const prev = {
        due: task.due,
        notifiedAt: task.notifiedAt,
        snoozedUntil: task.snoozedUntil,
      };
      task.due = nextDue;
      task.notifiedAt = null;
      task.snoozedUntil = null;
      stampUpdated(task, now);
      message = action === 'today' ? `"${task.title}" bugüne alındı.` : `"${task.title}" yarına ertelendi.`;
      undoFn = () => {
        const target = state.tasks.find((t) => t.id === taskId);
        if (target) {
          target.due = prev.due;
          target.notifiedAt = prev.notifiedAt;
          target.snoozedUntil = prev.snoozedUntil;
          stampUpdated(target, Date.now());
        }
      };
      redoFn = () => {
        const target = state.tasks.find((t) => t.id === taskId);
        if (target) {
          target.due = nextDue;
          target.notifiedAt = null;
          target.snoozedUntil = null;
          stampUpdated(target, Date.now());
        }
      };
    } else if (action === 'complete') {
      const prev = {
        completed: task.completed,
        completedAt: task.completedAt,
        snoozedUntil: task.snoozedUntil,
        streakCount: task.streakCount ?? 0,
        lastStreakDate: task.lastStreakDate ?? null,
      };
      let spawnedClone = null;
      if (!task.completed && task.recurrence && task.recurrence !== 'none') {
        const { nextDue } = computeNextDue(task.due, task.recurrence, today);
        spawnedClone = buildRecurringClone(task, nextDue, uid, today);
        spawnedClone.estimateMin = task.estimateMin ?? null;
        stampUpdated(spawnedClone, now);
        task.streakCount = spawnedClone.streakCount;
        task.lastStreakDate = today;
      }
      task.completed = true;
      task.completedAt = nowIso;
      task.snoozedUntil = null;
      stampUpdated(task, now);
      reminderManager?.removeTask(task.id);
      if (spawnedClone) state.tasks.unshift(spawnedClone);
      const cloneSnapshot = spawnedClone ? cloneItem(spawnedClone) : null;
      const nextStreakVal = task.streakCount;
      const nextStreakDateVal = task.lastStreakDate;
      message = spawnedClone
        ? `"${task.title}" tamamlandı ve sonraki (${spawnedClone.due}) oluşturuldu.`
        : `"${task.title}" tamamlandı.`;
      undoFn = () => {
        const undoNow = Date.now();
        const target = state.tasks.find((t) => t.id === taskId);
        if (target) {
          target.completed = prev.completed;
          target.completedAt = prev.completedAt;
          target.snoozedUntil = prev.snoozedUntil;
          target.streakCount = prev.streakCount;
          target.lastStreakDate = prev.lastStreakDate;
          stampUpdated(target, undoNow);
        }
        if (cloneSnapshot) {
          const cloneIdx = state.tasks.findIndex((t) => t.id === cloneSnapshot.id);
          if (cloneIdx !== -1) state.tasks.splice(cloneIdx, 1);
          recordTombstone('tasks', cloneSnapshot.id, undoNow);
        }
      };
      redoFn = () => {
        const redoNow = Date.now();
        const target = state.tasks.find((t) => t.id === taskId);
        if (target) {
          target.completed = true;
          target.completedAt = nowIso;
          target.snoozedUntil = null;
          target.streakCount = nextStreakVal;
          target.lastStreakDate = nextStreakDateVal;
          stampUpdated(target, redoNow);
          reminderManager?.removeTask(target.id);
        }
        if (cloneSnapshot) {
          clearTombstone('tasks', cloneSnapshot.id);
          const restored = cloneItem(cloneSnapshot);
          stampUpdated(restored, redoNow);
          if (!state.tasks.some((t) => t.id === restored.id)) {
            state.tasks.unshift(restored);
          }
        }
      };
      announceUnlockedDependents(task.id);
    } else if (action === 'delete') {
      const idx = state.tasks.findIndex((t) => t.id === taskId);
      const removed = idx !== -1 ? cloneItem(state.tasks[idx]) : cloneItem(task);
      if (idx !== -1) state.tasks.splice(idx, 1);
      recordTombstone('tasks', removed.id, now);
      reminderManager?.removeTask(removed.id);
      message = `"${removed.title}" silindi.`;
      undoFn = () => {
        const undoNow = Date.now();
        clearTombstone('tasks', removed.id);
        const restored = cloneItem(removed);
        stampUpdated(restored, undoNow);
        if (!state.tasks.some((t) => t.id === restored.id)) {
          state.tasks.splice(Math.min(idx === -1 ? 0 : idx, state.tasks.length), 0, restored);
        }
      };
      redoFn = () => {
        const redoNow = Date.now();
        const curIdx = state.tasks.findIndex((t) => t.id === removed.id);
        if (curIdx !== -1) state.tasks.splice(curIdx, 1);
        recordTombstone('tasks', removed.id, redoNow);
        reminderManager?.removeTask(removed.id);
      };
    } else {
      return;
    }
  }

  persistState();
  focusTimer?.refreshTaskLabel();
  render();
  pushHistory({
    message,
    undo: undoFn,
    redo: redoFn,
  });
}

function executeBulkAction(action, ids, payload) {
  const idSet = new Set(ids);
  const targets = state.tasks.filter((t) => idSet.has(t.id));
  if (targets.length === 0) return;

  const today = isoOffset(0);
  const tomorrow = isoOffset(1);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let message = '';
  let undoFn = null;
  let redoFn = null;

  if (action === 'today' || action === 'tomorrow') {
    const nextDue = action === 'today' ? today : tomorrow;
    const beforeItems = targets.map((t) => ({
      id: t.id,
      due: t.due,
      notifiedAt: t.notifiedAt,
      snoozedUntil: t.snoozedUntil,
    }));
    for (const t of targets) {
      t.due = nextDue;
      t.notifiedAt = null;
      t.snoozedUntil = null;
      stampUpdated(t, now);
    }
    message =
      action === 'today'
        ? `${targets.length} görev bugüne alındı.`
        : `${targets.length} görev yarına ertelendi.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.due = prev.due;
          t.notifiedAt = prev.notifiedAt;
          t.snoozedUntil = prev.snoozedUntil;
          stampUpdated(t, undoNow);
        }
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.due = nextDue;
          t.notifiedAt = null;
          t.snoozedUntil = null;
          stampUpdated(t, redoNow);
        }
      }
    };
  } else if (action === 'move') {
    const dest = state.lists.find((l) => l.id === payload);
    if (!dest) return;
    const beforeItems = targets.map((t) => ({ id: t.id, listId: t.listId }));
    for (const t of targets) {
      t.listId = dest.id;
      stampUpdated(t, now);
    }
    message = `${targets.length} görev "${dest.name}" listesine taşındı.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.listId = prev.listId;
          stampUpdated(t, undoNow);
        }
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.listId = dest.id;
          stampUpdated(t, redoNow);
        }
      }
    };
  } else if (action === 'tag') {
    const tag = normalizeTag(payload);
    if (!tag) return;
    const beforeItems = targets.map((t) => ({ id: t.id, tags: [...(t.tags || [])] }));
    for (const t of targets) {
      t.tags = mergeTags(t.tags, [tag]);
      stampUpdated(t, now);
    }
    message = `${targets.length} göreve #${tag} etiketi eklendi.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.tags = [...prev.tags];
          stampUpdated(t, undoNow);
        }
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.tags = mergeTags(t.tags, [tag]);
          stampUpdated(t, redoNow);
        }
      }
    };
  } else if (action === 'complete') {
    const beforeItems = [];
    const clones = [];
    for (const t of targets) {
      if (t.completed) continue;
      beforeItems.push({
        id: t.id,
        completed: t.completed,
        completedAt: t.completedAt,
        snoozedUntil: t.snoozedUntil,
        streakCount: t.streakCount ?? 0,
        lastStreakDate: t.lastStreakDate ?? null,
        nextStreakCount: t.streakCount ?? 0,
        nextLastStreakDate: t.lastStreakDate ?? null,
      });
      const rec = beforeItems[beforeItems.length - 1];
      if (t.recurrence && t.recurrence !== 'none') {
        const { nextDue } = computeNextDue(t.due, t.recurrence, today);
        const clone = buildRecurringClone(t, nextDue, uid, today);
        clone.estimateMin = t.estimateMin ?? null;
        stampUpdated(clone, now);
        t.streakCount = clone.streakCount;
        t.lastStreakDate = today;
        rec.nextStreakCount = clone.streakCount;
        rec.nextLastStreakDate = today;
        clones.push(clone);
      }
      t.completed = true;
      t.completedAt = nowIso;
      t.snoozedUntil = null;
      stampUpdated(t, now);
      reminderManager?.removeTask(t.id);
    }
    if (clones.length > 0) {
      state.tasks.unshift(...clones);
    }
    for (const prev of beforeItems) {
      announceUnlockedDependents(prev.id);
    }
    const cloneSnapshots = clones.map((c) => cloneItem(c));
    message = `${targets.length} görev tamamlandı.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.completed = prev.completed;
          t.completedAt = prev.completedAt;
          t.snoozedUntil = prev.snoozedUntil;
          t.streakCount = prev.streakCount;
          t.lastStreakDate = prev.lastStreakDate;
          stampUpdated(t, undoNow);
        }
      }
      for (const clone of cloneSnapshots) {
        const cloneIdx = state.tasks.findIndex((x) => x.id === clone.id);
        if (cloneIdx !== -1) state.tasks.splice(cloneIdx, 1);
        recordTombstone('tasks', clone.id, undoNow);
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const prev of beforeItems) {
        const t = state.tasks.find((x) => x.id === prev.id);
        if (t) {
          t.completed = true;
          t.completedAt = nowIso;
          t.snoozedUntil = null;
          t.streakCount = prev.nextStreakCount;
          t.lastStreakDate = prev.nextLastStreakDate;
          stampUpdated(t, redoNow);
          reminderManager?.removeTask(t.id);
        }
      }
      const missingClones = [];
      for (const clone of cloneSnapshots) {
        clearTombstone('tasks', clone.id);
        if (!state.tasks.some((x) => x.id === clone.id)) {
          const restored = cloneItem(clone);
          stampUpdated(restored, redoNow);
          missingClones.push(restored);
        }
      }
      if (missingClones.length > 0) {
        state.tasks.unshift(...missingClones);
      }
    };
  } else if (action === 'delete') {
    const beforeItems = state.tasks
      .map((t, idx) => (idSet.has(t.id) ? { idx, task: cloneItem(t) } : null))
      .filter(Boolean);
    state.tasks = state.tasks.filter((t) => !idSet.has(t.id));
    for (const entry of beforeItems) {
      recordTombstone('tasks', entry.task.id, now);
      reminderManager?.removeTask(entry.task.id);
    }
    message = `${targets.length} görev silindi.`;
    undoFn = () => {
      const undoNow = Date.now();
      for (const entry of beforeItems) {
        clearTombstone('tasks', entry.task.id);
        const restored = cloneItem(entry.task);
        stampUpdated(restored, undoNow);
        if (!state.tasks.some((x) => x.id === restored.id)) {
          state.tasks.splice(Math.min(entry.idx, state.tasks.length), 0, restored);
        }
      }
    };
    redoFn = () => {
      const redoNow = Date.now();
      for (const entry of beforeItems) {
        const curIdx = state.tasks.findIndex((x) => x.id === entry.task.id);
        if (curIdx !== -1) state.tasks.splice(curIdx, 1);
        recordTombstone('tasks', entry.task.id, redoNow);
        reminderManager?.removeTask(entry.task.id);
      }
    };
  } else {
    return;
  }

  bulkController?.clear();
  persistState();
  focusTimer?.refreshTaskLabel();
  render();
  pushHistory({
    message,
    undo: undoFn,
    redo: redoFn,
  });
}

function anyDialogOpen() {
  return Boolean(document.querySelector('dialog[open]'));
}

/* ---------- Persistence ---------- */
let saveChain = Promise.resolve();

function writeSnapshotToStorage(skipSync = false) {
  const warningEl = document.getElementById('storage-warning');
  const snapshot = state;
  saveChain = saveChain
    .then(() => saveStateToStorage(snapshot))
    .then(() => {
      storageErrorAnnounced = false;
      if (warningEl) warningEl.hidden = true;
    })
    .catch(() => {
      if (warningEl) warningEl.hidden = false;
      if (!storageErrorAnnounced) {
        storageErrorAnnounced = true;
        announce('Uyarı: Değişiklikler depolama alanına kaydedilemedi.');
      }
    });
  if (!skipSync) {
    syncManager?.schedulePush();
  }
  return saveChain;
}

function flushPersistNow({ skipSync = false } = {}) {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
    const needsSync = pendingPersistNeedsSync;
    pendingPersistNeedsSync = false;
    return writeSnapshotToStorage(skipSync || !needsSync);
  }
  return saveChain;
}

function persistState({ skipSync = false, immediate = false } = {}) {
  if (!skipSync) {
    pendingPersistNeedsSync = true;
  }
  if (immediate) {
    if (pendingPersistTimer !== null) {
      clearTimeout(pendingPersistTimer);
      pendingPersistTimer = null;
    }
    const needsSync = pendingPersistNeedsSync;
    pendingPersistNeedsSync = false;
    return writeSnapshotToStorage(!needsSync);
  }
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
  }
  pendingPersistTimer = setTimeout(() => {
    pendingPersistTimer = null;
    const needsSync = pendingPersistNeedsSync;
    pendingPersistNeedsSync = false;
    writeSnapshotToStorage(!needsSync);
  }, PERSIST_COALESCE_MS);
  return saveChain;
}

function applySyncedData(remoteData) {
  if (!remoteData || typeof remoteData !== 'object') return saveChain;
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
    pendingPersistNeedsSync = false;
  }
  saveChain = saveChain
    .then(() => {
      state = normalizeState(remoteData);
      syncManager?.setIntervalMode(state.settings.syncIntervalMode);
      applyAppearance();
      focusTimer?.syncSettings();
      render();
      settingsDialog?.refreshSync();
    })
    .catch(() => {
      // Keep current state on unexpected normalization failure
    });
  return saveChain;
}

function clearSearchTimers() {
  if (searchRenderTimer !== null) {
    clearTimeout(searchRenderTimer);
    searchRenderTimer = null;
  }
  if (searchAnnounceTimer !== null) {
    clearTimeout(searchAnnounceTimer);
    searchAnnounceTimer = null;
  }
}

function showInfoNotice(message, tone = 'info') {
  const elBanner = document.getElementById('app-notice');
  const textEl = document.getElementById('app-notice-text');
  if (!elBanner || !textEl) return;
  elBanner.className = `notice-banner${tone === 'warn' ? ' notice-banner--warn' : ' notice-banner--info'}`;
  textEl.textContent = message;
  elBanner.hidden = false;
}

/* ---------- Desktop Window Frame & Update Banner ---------- */
function applyMaximizedState(maximized) {
  const isMax = Boolean(maximized);
  document.documentElement.classList.toggle('is-maximized', isMax);
  const maxBtn = document.getElementById('btn-win-max');
  if (maxBtn) {
    const label = isMax ? 'Eski boyutuna döndür' : 'Ekranı kapla';
    maxBtn.setAttribute('aria-label', label);
    maxBtn.setAttribute('title', label);
  }
}

function applyPinState(pinned) {
  isAlwaysOnTop = Boolean(pinned);
  const pinBtn = document.getElementById('btn-pin-window');
  if (pinBtn) {
    pinBtn.setAttribute('aria-pressed', String(isAlwaysOnTop));
    const label = isAlwaysOnTop ? 'Her zaman üstte (açık)' : 'Her zaman üstte';
    pinBtn.setAttribute('aria-label', label);
    pinBtn.setAttribute('title', label);
  }
}

async function togglePinWindow() {
  if (!isDesktop()) return;
  try {
    const res = await setAlwaysOnTop(!isAlwaysOnTop);
    applyPinState(res?.alwaysOnTop ?? !isAlwaysOnTop);
    announce(isAlwaysOnTop ? 'Pencere her zaman üstte sabitlendi.' : 'Her zaman üstte kapatıldı.');
  } catch {
    announce('Her zaman üstte ayarı değiştirilemedi.');
  }
}

function setUpdateProgressUi({ visible = false, percent = 0, label = '' } = {}) {
  const row = document.getElementById('update-banner-progress');
  const track = document.getElementById('update-progress-track');
  const fill = document.getElementById('update-progress-fill');
  const labelEl = document.getElementById('update-progress-label');
  if (row) row.hidden = !visible;
  const hasPct = typeof percent === 'number' && Number.isFinite(percent);
  const clamped = hasPct ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  if (track) {
    if (percent === null || percent === undefined) {
      track.removeAttribute('aria-valuenow');
    } else if (hasPct) {
      track.setAttribute('aria-valuenow', String(clamped));
    } else {
      track.removeAttribute('aria-valuenow');
    }
  }
  if (fill) {
    fill.style.width = `${clamped}%`;
  }
  if (labelEl) {
    labelEl.textContent = label || '';
  }
}

function showUpdateBanner(info) {
  const banner = document.getElementById('update-banner');
  const textEl = document.getElementById('update-banner-text');
  const dlBtn = document.getElementById('btn-update-download');
  const relBtn = document.getElementById('btn-update-releases');
  if (!banner || !textEl) return;
  if (
    latestUpdateInfo?.assetName &&
    info?.assetName &&
    latestUpdateInfo.assetName !== info.assetName
  ) {
    cachedAndroidApkFile = '';
  } else if (
    latestUpdateInfo?.latestVersion &&
    info?.latestVersion &&
    latestUpdateInfo.latestVersion !== info.latestVersion
  ) {
    cachedAndroidApkFile = '';
  }
  latestUpdateInfo = info || null;
  latestReleaseUrl = info?.releaseUrl || '';
  if (updateBusy) {
    if (relBtn) relBtn.hidden = !info?.canInstallInApp;
    banner.hidden = false;
    return;
  }
  const ver = info?.latestVersion ? `v${String(info.latestVersion).replace(/^v/i, '')}` : 'yeni sürüm';
  textEl.textContent = `Yeni sürüm mevcut: ${ver}`;
  if (info?.canInstallInApp) {
    if (dlBtn) dlBtn.textContent = cachedAndroidApkFile && isMobile ? 'Kurulumu Başlat' : 'Güncelle';
    if (relBtn) relBtn.hidden = false;
  } else {
    if (dlBtn) dlBtn.textContent = 'Releases';
    if (relBtn) relBtn.hidden = true;
  }
  setUpdateProgressUi({ visible: false, percent: 0, label: '' });
  banner.hidden = false;
}

async function runInAppUpdate(info, { onStatus } = {}) {
  if (updateBusy) return { ok: false, status: 'busy' };
  if (cachedAndroidApkFile && info?.assetName && cachedAndroidApkFile !== info.assetName) {
    cachedAndroidApkFile = '';
  }
  const textEl = document.getElementById('update-banner-text');
  const dlBtn = document.getElementById('btn-update-download');
  const notify = (msg) => {
    if (typeof onStatus === 'function') onStatus(msg);
  };
  const permissionGuide =
    "Ayarlarda 'Bu kaynaktan izin ver' seçeneğini açıp geri dönün, ardından 'Kurulumu Başlat'a dokunun.";

  if (cachedAndroidApkFile && isMobile) {
    const retryStatus = triggerAndroidApkInstall(cachedAndroidApkFile);
    if (retryStatus === 'launched') {
      const msg = 'Kurulum penceresi açıldı.';
      if (textEl) textEl.textContent = msg;
      notify(msg);
      announce(msg);
      return { ok: true, status: 'launched' };
    }
    if (retryStatus === 'needs_permission') {
      if (dlBtn) dlBtn.textContent = 'Kurulumu Başlat';
      if (textEl) textEl.textContent = permissionGuide;
      notify(permissionGuide);
      announce(permissionGuide);
      return { ok: false, status: 'needs_permission' };
    }
    cachedAndroidApkFile = '';
  }

  updateBusy = true;
  activeSettingsUpdateTextCb = typeof onStatus === 'function' ? onStatus : null;
  if (dlBtn) dlBtn.disabled = true;
  const startLabel = '%0 · Hazırlanıyor…';
  setUpdateProgressUi({ visible: true, percent: 0, label: startLabel });
  notify(startLabel);

  try {
    const res = await downloadAndInstallUpdate(info || {});
    if (res?.status === 'launched') {
      cachedAndroidApkFile = '';
      if (dlBtn) dlBtn.textContent = 'Güncelle';
      const msg = 'Kurulum penceresi açıldı.';
      if (textEl) textEl.textContent = msg;
      notify(msg);
      announce(msg);
      setTimeout(() => {
        if (!updateBusy) {
          setUpdateProgressUi({ visible: false, percent: 0, label: '' });
        }
      }, 1500);
      return res;
    }
    if (res?.status === 'needs_permission') {
      cachedAndroidApkFile = res.fileName || '';
      if (dlBtn) dlBtn.textContent = 'Kurulumu Başlat';
      setUpdateProgressUi({ visible: false, percent: 0, label: '' });
      if (textEl) textEl.textContent = permissionGuide;
      notify(permissionGuide);
      announce(permissionGuide);
      return res;
    }
    setUpdateProgressUi({ visible: false, percent: 0, label: '' });
    if (dlBtn) dlBtn.textContent = 'Güncelle';
    const errMsg = res?.error || 'Güncelleme indirilemedi.';
    if (textEl) textEl.textContent = errMsg;
    showInfoNotice(errMsg, 'warn');
    notify(errMsg);
    announce(errMsg);
    return res;
  } catch {
    setUpdateProgressUi({ visible: false, percent: 0, label: '' });
    if (dlBtn) dlBtn.textContent = 'Güncelle';
    const errMsg = 'Güncelleme indirilemedi.';
    if (textEl) textEl.textContent = errMsg;
    showInfoNotice(errMsg, 'warn');
    notify(errMsg);
    announce(errMsg);
    return { ok: false, status: 'error', error: errMsg };
  } finally {
    if (dlBtn) dlBtn.disabled = false;
    updateBusy = false;
    activeSettingsUpdateTextCb = null;
  }
}

async function runUpdateCheck({ quiet = false } = {}) {
  if (!isDesktop()) return;
  try {
    const res = await checkForUpdates();
    if (res?.updateAvailable) {
      showUpdateBanner(res);
      if (!quiet) {
        const ver = res.latestVersion ? `v${String(res.latestVersion).replace(/^v/i, '')}` : 'yeni sürüm';
        announce(`Yeni sürüm mevcut: ${ver}`);
      }
      return;
    }
    if (!quiet) {
      if (res?.error) {
        showInfoNotice(res.error, 'warn');
      } else {
        const cur = res?.currentVersion ? `v${String(res.currentVersion).replace(/^v/i, '')}` : 'v0.2.3';
        showInfoNotice(`Güncel sürümdesiniz (${cur}).`, 'info');
      }
    }
  } catch {
    if (!quiet) {
      showInfoNotice('Güncellemeler şu anda kontrol edilemedi.', 'warn');
    }
  }
}

/* ---------- Focus Management ---------- */
function captureTriggerFocus() {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  if (active.dataset?.taskId && active.dataset?.taskAction) {
    return { type: 'task', taskId: active.dataset.taskId, action: active.dataset.taskAction };
  }
  if (active.dataset?.sidebarView) {
    return { type: 'sidebar', viewKey: active.dataset.sidebarView };
  }
  if (active.dataset?.view) {
    return { type: 'tab', viewKey: active.dataset.view };
  }
  if (active.id) {
    return { type: 'id', id: active.id };
  }
  return null;
}

function getVisibleTaskRowIndex(taskId) {
  const rows = [...document.querySelectorAll('#view-body .list-row[data-task-id]')];
  return rows.findIndex((row) => row.dataset.taskId === taskId);
}

function focusFallbackHeading() {
  const heading = document.getElementById('view-title');
  if (heading) heading.focus();
}

function focusTaskControl(taskId, action = 'open', fallbackIndex = -1) {
  const selector = `#view-body [data-task-id="${CSS.escape(taskId)}"][data-task-action="${CSS.escape(action)}"]`;
  const match = document.querySelector(selector);
  if (match) {
    match.focus();
    return true;
  }
  const rows = [...document.querySelectorAll('#view-body .list-row[data-task-id]')];
  if (rows.length > 0 && fallbackIndex >= 0) {
    const targetRow = rows[Math.min(fallbackIndex, rows.length - 1)];
    const btn =
      targetRow.querySelector(`[data-task-action="${CSS.escape(action)}"]`) ||
      targetRow.querySelector('[data-task-action="open"]');
    if (btn) {
      btn.focus();
      return true;
    }
  }
  focusFallbackHeading();
  return false;
}

function restoreFocusTarget(target) {
  if (!target) {
    focusFallbackHeading();
    return;
  }
  if (target.type === 'task') {
    focusTaskControl(target.taskId, target.action, target.rowIndex ?? -1);
    return;
  }
  if (target.type === 'sidebar') {
    const node = document.querySelector(`aside.sidebar [data-sidebar-view="${CSS.escape(target.viewKey)}"]`);
    if (node) {
      node.focus();
      return;
    }
  }
  if (target.type === 'tab') {
    const tab = document.querySelector(`#mobile-tabbar [data-view="${CSS.escape(target.viewKey)}"]`);
    if (tab && tab.offsetParent !== null) {
      tab.focus();
      return;
    }
  }
  if (target.type === 'id') {
    const node = document.getElementById(target.id);
    if (node && !node.hidden && node.offsetParent !== null) {
      node.focus();
      return;
    }
  }
  focusFallbackHeading();
}

/* ---------- Filtering & Ordering ---------- */
function matchesSearch(task) {
  const q = searchQuery.trim().toLocaleLowerCase('tr');
  if (!q) return true;
  const inTitle = task.title.toLocaleLowerCase('tr').includes(q);
  const inNotes = (task.notes || '').toLocaleLowerCase('tr').includes(q);
  const inSubs = (task.subtasks || []).some((s) => s.title.toLocaleLowerCase('tr').includes(q));
  const inTags = (task.tags || []).some((tag) => `#${tag}`.includes(q) || tag.includes(q));
  return inTitle || inNotes || inSubs || inTags;
}

function matchesSelectedTags(task) {
  if (selectedTags.length === 0) return true;
  const taskTags = new Set(normalizeTagList(task.tags));
  return selectedTags.every((t) => taskTags.has(t));
}

function matchesView(task, viewId) {
  const today = isoOffset(0);
  if (viewId === 'home') return false;
  if (viewId === 'today') return !task.completed && !isFridgeTask(task) && Boolean(task.due) && task.due <= today;
  if (viewId === 'scheduled') return !task.completed && !isFridgeTask(task) && Boolean(task.due);
  if (viewId === 'flagged') return !task.completed && !isFridgeTask(task) && task.flagged;
  if (viewId === 'matrix') return !task.completed && !isFridgeTask(task);
  if (viewId === 'all') return !task.completed && !isFridgeTask(task);
  if (viewId === 'fridge') return !task.completed && isFridgeTask(task);
  if (viewId === 'completed') return task.completed;
  if (viewId.startsWith('list:')) return task.listId === viewId.slice(5) && (!isFridgeTask(task) || task.completed);
  return true;
}

function computeViewCounts(tasks) {
  const today = isoOffset(0);
  const weekCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const counts = {
    home: 0,
    today: 0,
    scheduled: 0,
    flagged: 0,
    matrix: 0,
    all: 0,
    fridge: 0,
    completed: 0,
    overdue: 0,
    weekCompleted: 0,
    byList: new Map(),
  };

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t) continue;
    if (t.completed) {
      counts.completed += 1;
      const doneMs = t.completedAt ? Date.parse(t.completedAt) : NaN;
      if (Number.isFinite(doneMs) && doneMs >= weekCutoff) {
        counts.weekCompleted += 1;
      }
      continue;
    }
    if (isFridgeTask(t)) {
      counts.fridge += 1;
      continue;
    }
    counts.all += 1;
    counts.matrix += 1;
    if (t.listId) {
      counts.byList.set(t.listId, (counts.byList.get(t.listId) ?? 0) + 1);
    }
    if (t.flagged) counts.flagged += 1;
    if (t.due) {
      counts.scheduled += 1;
      if (t.due <= today) counts.today += 1;
      if (t.due < today) counts.overdue += 1;
    }
  }
  return counts;
}

function isTaskVisibleInCurrentView(task) {
  if (!matchesView(task, currentView) || !matchesSearch(task) || !matchesSelectedTags(task)) {
    return false;
  }
  if (
    hideLockedTasks &&
    (currentView === 'all' || currentView === 'today') &&
    !task.completed &&
    getLockingPrerequisite(task)
  ) {
    return false;
  }
  return true;
}

function countForSmartView(viewId) {
  return state.tasks.filter((t) => matchesView(t, viewId)).length;
}

function canReorderActiveTasks() {
  return (
    currentView !== 'home' &&
    currentView !== 'lists' &&
    currentView !== 'completed' &&
    currentView !== 'matrix' &&
    searchQuery.trim().length === 0 &&
    selectedTags.length === 0
  );
}

function sortActiveTasks(list) {
  return list.slice().sort((a, b) => {
    const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : 0;
    const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : 0;
    if (ao !== bo) return ao - bo;
    if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
    if (a.due && b.due && a.due !== b.due) return a.due < b.due ? -1 : 1;
    if (a.due && !b.due) return -1;
    if (!a.due && b.due) return 1;
    return b.createdAt - a.createdAt;
  });
}

function sortCompletedTasks(list) {
  return list.slice().sort((a, b) => {
    const ta = a.completedAt ? Date.parse(a.completedAt) : a.createdAt;
    const tb = b.completedAt ? Date.parse(b.completedAt) : b.createdAt;
    return tb - ta;
  });
}

function getViewTasks() {
  const filtered = state.tasks.filter((t) => isTaskVisibleInCurrentView(t));
  const active = sortActiveTasks(filtered.filter((t) => !t.completed));
  const completed = sortCompletedTasks(filtered.filter((t) => t.completed));
  return [...active, ...completed];
}

function getViewTitle() {
  if (currentView === 'lists') return 'Listeler';
  const smart = SMART_VIEWS.find((v) => v.id === currentView);
  if (smart) return smart.label;
  if (currentView.startsWith('list:')) {
    return state.lists.find((l) => l.id === currentView.slice(5))?.name ?? 'Liste';
  }
  return 'Görevler';
}

/* ---------- Render Helpers ---------- */
function renderSidebar(counts) {
  const smartNav = document.getElementById('sidebar-smart-nav');
  const customNav = document.getElementById('sidebar-custom-nav');
  smartNav.innerHTML = '';
  customNav.innerHTML = '';

  for (const v of SMART_VIEWS) {
    const countVal = v.id === 'home' ? null : (counts ? (counts[v.id] ?? 0) : countForSmartView(v.id));
    smartNav.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: 'sidebar-item',
          'data-sidebar-view': v.id,
          'aria-current': currentView === v.id ? 'page' : undefined,
          onclick: () => selectView(v.id, { type: 'sidebar', viewKey: v.id }),
        },
        [
          el('span', { class: 'sidebar-item-left' }, [
            makeViewIcon(v.id, v.icon),
            el('span', { class: 'sidebar-item-name', text: v.label }),
          ]),
          countVal !== null ? el('span', { class: 'sidebar-count', text: String(countVal) }) : null,
        ],
      ),
    );
  }

  for (const list of state.lists) {
    const count = counts?.byList
      ? (counts.byList.get(list.id) ?? 0)
      : state.tasks.filter((t) => !t.completed && !isFridgeTask(t) && t.listId === list.id).length;
    const viewKey = `list:${list.id}`;
    const btn = el(
      'button',
      {
        type: 'button',
        class: 'sidebar-item',
        'data-sidebar-view': viewKey,
        'aria-current': currentView === viewKey ? 'page' : undefined,
        onclick: () => selectView(viewKey, { type: 'sidebar', viewKey }),
      },
      [
        el('span', { class: 'sidebar-item-left' }, [
          el('span', {
            class: 'list-dot',
            style: `background:${getColorCss(list.color)}`,
            'aria-hidden': 'true',
          }),
          el('span', { class: 'sidebar-item-name', text: list.name }),
        ]),
        el('span', { class: 'sidebar-count', text: String(count) }),
      ],
    );
    attachSidebarDropTarget(btn, list.id, (taskId, targetListId) => moveTaskToList(taskId, targetListId));
    customNav.appendChild(btn);
  }
}

function renderMobileTabs() {
  const tabs = document.querySelectorAll('#mobile-tabbar .tab');
  for (const tab of tabs) {
    const v = tab.getAttribute('data-view');
    const active =
      v === currentView ||
      (v === 'lists' &&
        (currentView === 'flagged' ||
          currentView === 'all' ||
          currentView === 'matrix' ||
          currentView === 'fridge' ||
          currentView.startsWith('list:')));
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function renderTagFilterBar() {
  const bar = document.getElementById('tag-filter-bar');
  if (!bar) return;
  bar.innerHTML = '';

  if (currentView === 'lists' || currentView === 'home') {
    bar.hidden = true;
    return;
  }

  const allTags = collectAllTags(state.tasks);
  if (allTags.length === 0 && selectedTags.length === 0) {
    bar.hidden = true;
    return;
  }

  bar.hidden = false;
  bar.appendChild(el('span', { class: 'tag-filter-label', text: 'Etiketler:' }));

  const tagSet = new Set(allTags.map((x) => x.tag));
  for (const activeTag of selectedTags) {
    if (!tagSet.has(activeTag)) {
      allTags.push({ tag: activeTag, activeCount: 0 });
    }
  }

  for (const item of allTags) {
    const pressed = selectedTags.includes(item.tag);
    bar.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: 'tag-filter-btn',
          'data-tag-chip': item.tag,
          'aria-pressed': String(pressed),
          onclick: () => {
            if (pressed) {
              selectedTags = selectedTags.filter((t) => t !== item.tag);
            } else {
              selectedTags = [...selectedTags, item.tag];
            }
            render();
            const nextBtn = document.querySelector(
              `#tag-filter-bar [data-tag-chip="${CSS.escape(item.tag)}"]`,
            );
            if (nextBtn && nextBtn.offsetParent !== null) {
              nextBtn.focus();
            } else {
              focusFallbackHeading();
            }
            announce(
              selectedTags.length === 0
                ? 'Etiket filtresi temizlendi.'
                : `Etiket filtresi: ${selectedTags.map((t) => `#${t}`).join(', ')}`,
            );
          },
        },
        [
          el('span', { text: `#${item.tag}` }),
          item.activeCount > 0
            ? el('span', { class: 't-caption-2 t-tabular', text: String(item.activeCount) })
            : null,
        ],
      ),
    );
  }

  if (selectedTags.length > 0) {
    bar.appendChild(
      el('button', {
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Filtreyi temizle',
        onclick: () => {
          selectedTags = [];
          render();
          const searchInput = document.getElementById('search-input');
          if (searchInput && !searchInput.hidden && searchInput.offsetParent !== null) {
            searchInput.focus();
          } else {
            focusFallbackHeading();
          }
          announce('Etiket filtresi temizlendi.');
        },
      }),
    );
  }
}

function buildTaskRow(task, activeOrderedRef = null) {
  const list = state.lists.find((l) => l.id === task.listId);
  const dueInfo = formatDue(task.due, task.dueTime);
  const subsTotal = task.subtasks?.length ?? 0;
  const subsDone = task.subtasks?.filter((s) => s.done).length ?? 0;

  const titleId = `task-title-${task.id}`;
  const notesId = `task-notes-${task.id}`;
  const metaId = `task-meta-${task.id}`;
  const describedByIds = [];

  const metaItems = [];
  if (dueInfo && !task.completed) {
    const dateClass =
      dueInfo.tone === 'danger'
        ? 'meta-date meta-date--danger'
        : dueInfo.tone === 'warn'
          ? 'meta-date meta-date--warn'
          : 'meta-date';
    metaItems.push(el('span', { class: dateClass }, [makeIcon('calendar', 'icon--xs'), dueInfo.label]));
  }
  if (task.recurrence && task.recurrence !== 'none' && !task.completed) {
    metaItems.push(
      el('span', { class: 'pill-badge' }, [
        makeIcon('repeat', 'icon--xs'),
        RECURRENCE_LABELS[task.recurrence] || task.recurrence,
      ]),
    );
  }
  if (task.recurrence && task.recurrence !== 'none' && Number(task.streakCount) > 0) {
    metaItems.push(
      el('span', { class: 'streak-badge t-tabular' }, [
        makeMiniIcon('streak'),
        el('span', { text: `Seri: ${task.streakCount}` }),
      ]),
    );
  }
  const lockedBy = !task.completed ? getLockingPrerequisite(task) : null;
  if (lockedBy) {
    metaItems.push(
      el('span', { class: 'locked-badge' }, [
        makeMiniIcon('lock'),
        el('span', { text: `Kilitli: ${lockedBy.title}` }),
      ]),
    );
  }
  if (task.priority && task.priority !== 'none') {
    const pTone =
      task.priority === 'high'
        ? 'pill-badge pill-badge--danger'
        : task.priority === 'medium'
          ? 'pill-badge pill-badge--warn'
          : 'pill-badge';
    metaItems.push(el('span', { class: pTone, text: `Öncelik: ${PRIORITY_LABELS[task.priority]}` }));
  }
  if (subsTotal > 0) {
    metaItems.push(
      el('span', {
        class: subsDone === subsTotal ? 'pill-badge pill-badge--ok' : 'pill-badge',
        text: `${subsDone}/${subsTotal} alt görev`,
      }),
    );
  }
  const estLabel = formatEstimate(task.estimateMin);
  if (estLabel) {
    metaItems.push(
      el('span', { class: 'meta-estimate' }, [
        makeIcon('clock', 'icon--xs'),
        el('span', { text: `~${estLabel}` }),
      ]),
    );
  }
  if (Array.isArray(task.tags) && task.tags.length > 0) {
    for (const tag of task.tags) {
      metaItems.push(el('span', { class: 'pill-badge pill-badge--accent', text: `#${tag}` }));
    }
  }
  if (list && !currentView.startsWith('list:')) {
    metaItems.push(el('span', { text: list.name }));
  }

  if (task.notes) describedByIds.push(notesId);
  if (metaItems.length > 0) describedByIds.push(metaId);

  const checkBtn = el(
    'button',
    {
      type: 'button',
      class: 'task-check',
      role: 'checkbox',
      'data-task-id': task.id,
      'data-task-action': 'check',
      'aria-checked': String(task.completed),
      'aria-label': task.completed ? `"${task.title}" görevini yeniden aç` : `"${task.title}" görevini tamamla`,
      onclick: () => toggleTaskCompleted(task.id),
    },
    [
      el('span', { class: 'task-check-circle' }, task.completed ? [makeIcon('check', 'icon--sm')] : []),
    ],
  );

  const isSelected = Boolean(bulkController?.has(task.id));
  const showSelectCb = Boolean(bulkController?.isSelectionMode()) || isSelected;
  const selectCb = showSelectCb
    ? el('label', { class: 'task-select-cb', onclick: (e) => e.stopPropagation() }, [
        el('input', {
          type: 'checkbox',
          checked: isSelected,
          'aria-label': `"${task.title}" görevini seç`,
          onchange: () => {
            bulkController?.toggle(task.id);
          },
        }),
      ])
    : null;

  const openBtn = el(
    'button',
    {
      type: 'button',
      class: 'task-open',
      'data-task-id': task.id,
      'data-task-action': 'open',
      'aria-labelledby': titleId,
      'aria-describedby': describedByIds.length > 0 ? describedByIds.join(' ') : undefined,
      onclick: (e) => {
        if (bulkController?.handleItemClick(task.id, e)) return;
        openTaskDialog(task.id);
      },
    },
    [
      el('span', { id: titleId, class: 'task-title', text: task.title }),
      task.notes ? el('span', { id: notesId, class: 'task-note-preview', text: task.notes }) : null,
      metaItems.length > 0 ? el('span', { id: metaId, class: 'task-meta' }, metaItems) : null,
    ],
  );

  const actions = [];
  if (!task.completed) {
    actions.push(
      el(
        'button',
        {
          type: 'button',
          class: 'task-focus-btn',
          'data-task-id': task.id,
          'data-task-action': 'focus',
          'aria-label': `"${task.title}" için odak sayacını başlat`,
          onclick: () => focusTimer.openForTask(task.id),
        },
        [makeIcon('timer', 'icon--sm')],
      ),
    );
  }

  actions.push(
    el(
      'button',
      {
        type: 'button',
        class: 'task-star',
        'data-task-id': task.id,
        'data-task-action': 'star',
        'aria-pressed': String(Boolean(task.flagged)),
        'aria-label': task.flagged
          ? `"${task.title}" önem işaretini kaldır`
          : `"${task.title}" görevini önemli işaretle`,
        onclick: () => toggleTaskFlagged(task.id),
      },
      [makeIcon(task.flagged ? 'flag-filled' : 'flag', 'icon--sm')],
    ),
  );

  const row = el(
    'div',
    {
      class: `list-row task-row${task.completed ? ' task-row--done' : ''}${isSelected ? ' is-selected' : ''}`,
      'data-task-id': task.id,
      'data-locked': lockedBy ? 'true' : undefined,
    },
    [selectCb, checkBtn, openBtn, el('div', { class: 'task-row-actions' }, actions)],
  );

  if (!task.completed && activeOrderedRef) {
    attachTaskDragHandlers(row, task, {
      canReorder: canReorderActiveTasks,
      onReorder: (draggedId, targetId, position) => {
        const prevOrders = new Map(activeOrderedRef.map((t) => [t.id, t.order]));
        if (!reorderTasksInList(activeOrderedRef, draggedId, targetId, position)) return;
        const now = Date.now();
        for (const t of activeOrderedRef) {
          if (prevOrders.get(t.id) !== t.order) stampUpdated(t, now);
        }
        persistState();
        render();
        const moved = state.tasks.find((t) => t.id === draggedId);
        if (moved) {
          focusTaskControl(moved.id, 'open');
          announce(`"${moved.title}" görevi yeniden sıralandı.`);
        }
      },
      onMoveKey: (taskId, delta) => {
        const prevOrders = new Map(activeOrderedRef.map((t) => [t.id, t.order]));
        const res = moveTaskByOffset(activeOrderedRef, taskId, delta);
        if (!res.moved) return;
        const now = Date.now();
        for (const t of activeOrderedRef) {
          if (prevOrders.get(t.id) !== t.order) stampUpdated(t, now);
        }
        persistState();
        render();
        const moved = state.tasks.find((t) => t.id === taskId);
        focusTaskControl(taskId, 'open', res.newIndex);
        if (moved) {
          announce(`"${moved.title}" ${res.newIndex + 1}. sıraya taşındı (${res.total} görev).`);
        }
      },
    });
  }

  if (!task.completed && isTouchSwipeEnabled()) {
    const swipeWrap = el('div', { class: 'list-row-swipe-wrap' }, [row]);
    const cleanup = attachTaskSwipe(swipeWrap, {
      onComplete: () => toggleTaskCompleted(task.id),
      onSnooze: (preset) => snoozeTaskByPreset(task.id, preset),
      disabled: Boolean(bulkController?.isSelectionMode()),
    });
    swipeCleanups.push(cleanup);
    return swipeWrap;
  }

  return row;
}

function renderListsHub(container) {
  const grid = el('div', { class: 'summary-grid' });
  for (const v of SMART_VIEWS.filter((x) => x.id !== 'completed' && x.id !== 'home')) {
    grid.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: 'summary-card',
          onclick: () => selectView(v.id),
        },
        [
          el('div', { class: 'summary-card-top' }, [
            el('span', { class: 't-accent' }, [makeViewIcon(v.id, v.icon)]),
            el('span', { class: 'summary-card-count', text: String(countForSmartView(v.id)) }),
          ]),
          el('span', { class: 't-headline', text: v.label }),
        ],
      ),
    );
  }
  container.appendChild(grid);

  container.appendChild(
    el('div', { class: 'list-section-header' }, [
      el('span', { text: 'Listeler' }),
      el('button', {
        id: 'btn-new-list-hub',
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Liste ekle',
        onclick: () => openListDialog(),
      }),
    ]),
  );

  const listBox = el('div', { class: 'list' });
  for (const list of state.lists) {
    const count = state.tasks.filter((t) => !t.completed && !isFridgeTask(t) && t.listId === list.id).length;
    listBox.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: 'list-row list-row--compact',
          onclick: () => selectView(`list:${list.id}`),
        },
        [
          el('span', { class: 'sidebar-item-left' }, [
            el('span', {
              class: 'list-dot',
              style: `background:${getColorCss(list.color)}`,
              'aria-hidden': 'true',
            }),
            el('span', { class: 't-body', text: list.name }),
          ]),
          el('span', { class: 'sidebar-count', text: String(count) }),
        ],
      ),
    );
  }
  container.appendChild(listBox);
}

function renderEmptyState(container) {
  const isFiltered = searchQuery.trim().length > 0 || selectedTags.length > 0;
  const title = isFiltered
    ? 'Eşleşen görev bulunamadı'
    : currentView === 'completed'
      ? 'Henüz tamamlanan görev yok'
      : 'Bu listede görev yok';
  const desc = isFiltered
    ? 'Farklı bir arama kelimesi deneyin veya filtreleri temizleyin.'
    : currentView === 'completed'
      ? 'Tamamlanan görevler burada listelenir.'
      : 'Yukarıdaki alandan (#etiket yazarak da ekleyebilirsiniz) veya "Yeni görev" düğmesinden ilk görev eklenebilir.';

  const actions = isFiltered
    ? [
        el('button', {
          type: 'button',
          class: 'btn btn--tinted',
          text: 'Filtreleri temizle',
          onclick: () => {
            clearSearchTimers();
            searchQuery = '';
            selectedTags = [];
            const searchInput = document.getElementById('search-input');
            searchInput.value = '';
            render();
            searchInput.focus();
            announce('Tüm filtreler temizlendi.');
          },
        }),
      ]
    : currentView !== 'completed'
      ? [
          el('button', {
            type: 'button',
            class: 'btn btn--tinted',
            text: 'Yeni görev oluştur',
            onclick: () => openTaskDialog(null),
          }),
        ]
      : [];

  container.appendChild(
    el('div', { class: 'empty-state' }, [
      el('div', { class: 'empty-icon' }, [makeIcon(currentView === 'completed' ? 'check-circle' : 'inbox')]),
      el('h2', { class: 't-title-3', text: title }),
      el('p', { class: 't-subhead t-secondary', text: desc, style: 'max-width:42ch;' }),
      ...actions,
    ]),
  );
}

function render() {
  if (!state) return;
  clearSwipeListeners();
  const counts = computeViewCounts(state.tasks);
  renderSidebar(counts);
  renderMobileTabs();
  renderTagFilterBar();

  const title = getViewTitle();
  document.getElementById('view-title').textContent = title;
  document.getElementById('toolbar-view-title').textContent = title;
  document.title = `${title} — WillDo`;

  const quickForm = document.getElementById('quick-add-form');
  const deleteListBtn = document.getElementById('btn-delete-list');
  const selectModeBtn = document.getElementById('btn-select-mode');
  const timeblockBtn = document.getElementById('btn-toggle-timeblock');
  const hideLockedBtn = document.getElementById('btn-toggle-hide-locked');
  const timeblockHost = document.getElementById('timeblock-host');
  const isCustomList = currentView.startsWith('list:');
  const isHome = currentView === 'home';

  quickForm.hidden = isHome || currentView === 'lists' || currentView === 'completed';
  deleteListBtn.hidden = !(isCustomList && state.lists.length > 1);
  if (selectModeBtn) selectModeBtn.hidden = isHome || currentView === 'lists' || currentView === 'matrix';
  if (timeblockBtn) {
    const canShowTimeblock = currentView === 'today' && !isMobile;
    timeblockBtn.hidden = !canShowTimeblock;
    timeblockBtn.setAttribute('aria-pressed', String(showTimeBlock && canShowTimeblock));
  }
  if (hideLockedBtn) {
    const supportsHideLocked = currentView === 'all' || currentView === 'today';
    const hasAnyLocked = supportsHideLocked
      ? state.tasks.some((t) => matchesView(t, currentView) && Boolean(getLockingPrerequisite(t)))
      : false;
    hideLockedBtn.hidden = !(supportsHideLocked && (hasAnyLocked || hideLockedTasks));
    hideLockedBtn.setAttribute('aria-pressed', String(hideLockedTasks));
    hideLockedBtn.textContent = hideLockedTasks ? 'Kilitlileri göster' : 'Kilitlileri gizle';
  }
  syncSelectModeButton();
  bulkController?.setLists(state.lists);

  renderRolloverBanner();

  if (timeblockHost) {
    if (showTimeBlock && currentView === 'today' && !isMobile) {
      const todayIso = isoOffset(0);
      const tbTasks = state.tasks
        .filter((t) => !t.completed && !isFridgeTask(t))
        .map((t) => ({
          ...t,
          estimateMin: t.timeBlock?.durationMin ?? t.estimateMin,
          timeBlock: t.timeBlock ? minutesToHHMM(t.timeBlock.startMin) : null,
        }));
      timeblockHost.hidden = false;
      renderTimeBlockPanel(timeblockHost, {
        tasks: tbTasks,
        todayIso,
        onAssignBlock: (taskId, slot) => assignTaskTimeBlock(taskId, slot),
        onClearBlock: (taskId) => clearTaskTimeBlock(taskId),
        onStartFocus: (taskId) => {
          focusTimer.openForTask(taskId);
          document.getElementById('btn-ambient-toggle')?.click();
        },
        onOpenTask: (taskId) => openTaskDialog(taskId),
      });
    } else {
      timeblockHost.hidden = true;
      timeblockHost.innerHTML = '';
    }
  }

  const body = document.getElementById('view-body');
  body.innerHTML = '';

  const subtitleEl = document.getElementById('view-subtitle');
  if (isHome) {
    const userName = state.onboarding?.userName?.trim();
    subtitleEl.textContent = userName
      ? `Merhaba, ${userName}`
      : `${counts.today} bugün · ${counts.overdue} gecikmiş`;
    renderHomeView(body, {
      state,
      counts,
      todayIso: isoOffset(0),
      onSelectView: (viewId) => selectView(viewId, { type: 'id', id: 'view-title' }),
      onOpenTask: (taskId) => openTaskDialog(taskId),
      onToggleComplete: (taskId) => toggleTaskCompleted(taskId),
      onNewTask: () => openTaskDialog(null),
      onOpenMatrix: () => selectView('matrix', { type: 'id', id: 'view-title' }),
    });
    return;
  }

  if (currentView === 'lists') {
    subtitleEl.textContent = `${state.lists.length} özel liste`;
    renderListsHub(body);
    return;
  }

  const tasks = getViewTasks();
  bulkController?.prune(new Set(state.tasks.map((t) => t.id)));
  const activeTasks = tasks.filter((t) => !t.completed);
  const completedTasks = tasks.filter((t) => t.completed);

  if (currentView === 'matrix') {
    subtitleEl.textContent =
      activeTasks.length === 0
        ? 'Bekleyen aktif görev yok'
        : `Eisenhower öncelik matrisi · ${activeTasks.length} görev`;
    const listsById = new Map(state.lists.map((l) => [l.id, l]));
    renderMatrixView(body, {
      tasks: activeTasks,
      todayIso: isoOffset(0),
      listsById,
      onOpenTask: (taskId) => openTaskDialog(taskId),
      onMoveQuadrant: (taskId, quadrant) => moveTaskToQuadrant(taskId, quadrant),
      onToggleComplete: (taskId) => toggleTaskCompleted(taskId),
    });
    return;
  }

  if (currentView === 'completed') {
    subtitleEl.textContent = `${completedTasks.length} tamamlanan görev`;
  } else if (currentView === 'fridge') {
    subtitleEl.textContent =
      activeTasks.length === 0
        ? 'Buzdolabında bekletilen görev yok'
        : `${activeTasks.length} bekletilen görev (aktif planlama dışı)`;
  } else {
    const greeting =
      currentView === 'today' && state.onboarding?.userName
        ? `${state.onboarding.userName} · `
        : '';
    subtitleEl.textContent =
      activeTasks.length === 0
        ? `${greeting}Bekleyen görev yok`
        : `${greeting}${activeTasks.length} açık görev`;
  }

  if (tasks.length === 0) {
    renderEmptyState(body);
    return;
  }

  if (activeTasks.length > 0) {
    const section = el('div', { class: 'list' });
    for (const task of activeTasks) section.appendChild(buildTaskRow(task, activeTasks));
    body.appendChild(section);
  }

  if (completedTasks.length > 0 && (currentView === 'completed' || isCustomList)) {
    if (isCustomList) {
      body.appendChild(
        el('div', { class: 'list-section-header' }, [
          el('span', { text: `Tamamlanan (${completedTasks.length})` }),
        ]),
      );
    }
    const doneList = el('div', { class: 'list' });
    for (const task of completedTasks) doneList.appendChild(buildTaskRow(task, null));
    body.appendChild(doneList);
  }
}

/* ---------- Actions & Undo/Redo ---------- */
function triggerViewEnterAnimation() {
  const body = document.getElementById('view-body');
  if (!body) return;
  body.classList.remove('is-entering');
  void body.offsetWidth;
  body.classList.add('is-entering');
}

function selectView(viewId, focusTarget = null, { pushHistoryEntry = true } = {}) {
  if (pushHistoryEntry && currentView && currentView !== viewId) {
    if (navHistory[navHistory.length - 1] !== currentView) {
      navHistory.push(currentView);
      if (navHistory.length > MAX_NAV_HISTORY) navHistory.shift();
    }
  }
  currentView = viewId;
  render();
  triggerViewEnterAnimation();
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (focusTarget) restoreFocusTarget(focusTarget);
}

function handleBackNavigation() {
  const openDialogs = document.querySelectorAll('dialog[open]');
  if (openDialogs.length > 0) {
    openDialogs[openDialogs.length - 1].close();
    return true;
  }
  if (bulkController?.isSelectionMode()) {
    bulkController.clear();
    syncSelectModeButton();
    render();
    return true;
  }
  if (searchQuery.trim() || selectedTags.length > 0) {
    clearSearchTimers();
    searchQuery = '';
    selectedTags = [];
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.value = '';
    render();
    return true;
  }
  const isDesktopViewport =
    typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 900px)').matches;
  while (navHistory.length > 0) {
    const prev = navHistory.pop();
    if (prev === 'lists' && isDesktopViewport) continue;
    if (prev.startsWith('list:')) {
      const lid = prev.slice(5);
      if (!state?.lists?.some((l) => l.id === lid)) continue;
    }
    selectView(prev, null, { pushHistoryEntry: false });
    return true;
  }
  if (currentView !== 'home') {
    selectView('home', null, { pushHistoryEntry: false });
    return true;
  }
  const now = Date.now();
  if (now - lastBackExitPromptAt < 2000) {
    return false;
  }
  lastBackExitPromptAt = now;
  showUndoBar('Çıkmak için tekrar geri tuşuna basın.', { showUndoButton: false });
  announce('Çıkmak için tekrar geri tuşuna basın.');
  return true;
}

window.__willdoHandleBack__ = handleBackNavigation;

function clearUndoTimer() {
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
}

function scheduleUndoHide() {
  clearUndoTimer();
  if (undoPaused) return;
  undoTimer = setTimeout(() => {
    hideUndoBar();
  }, UNDO_HIDE_MS);
}

function hideUndoBar() {
  clearUndoTimer();
  const bar = document.getElementById('undo-bar');
  const hadFocus = bar.contains(document.activeElement);
  bar.hidden = true;
  if (hadFocus) focusFallbackHeading();
}

function showUndoBar(message, { showUndoButton = true } = {}) {
  const bar = document.getElementById('undo-bar');
  document.getElementById('undo-message').textContent = message;
  document.getElementById('btn-undo').hidden = !showUndoButton;
  bar.hidden = false;
  scheduleUndoHide();
}

function pushHistory(entry) {
  undoStack.push(entry);
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  showUndoBar(entry.message, { showUndoButton: true });
  announce(entry.message);
}

function triggerUndo() {
  if (undoStack.length === 0) return;
  const entry = undoStack.pop();
  entry.undo();
  redoStack.push(entry);
  persistState();
  render();
  hideUndoBar();
  announce(`Geri alındı: ${entry.message}`);
}

function triggerRedo() {
  if (redoStack.length === 0) return;
  const entry = redoStack.pop();
  entry.redo();
  undoStack.push(entry);
  persistState();
  render();
  showUndoBar(`Yinelendi: ${entry.message}`, { showUndoButton: true });
  announce(`Yinelendi: ${entry.message}`);
}

function toggleTaskCompleted(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const prevIndex = getVisibleTaskRowIndex(taskId);
  const prevCompleted = task.completed;
  const prevCompletedAt = task.completedAt;
  const prevSnoozedUntil = task.snoozedUntil;
  const prevStreakCount = task.streakCount ?? 0;
  const prevLastStreakDate = task.lastStreakDate ?? null;
  const nextCompleted = !prevCompleted;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const todayIso = isoOffset(0);

  let spawnedClone = null;
  let nextStreakCount = prevStreakCount;
  let nextLastStreakDate = prevLastStreakDate;
  if (nextCompleted && !prevCompleted && task.recurrence && task.recurrence !== 'none') {
    const { nextDue } = computeNextDue(task.due, task.recurrence, todayIso);
    spawnedClone = buildRecurringClone(task, nextDue, uid, todayIso);
    spawnedClone.estimateMin = task.estimateMin ?? null;
    stampUpdated(spawnedClone, now);
    nextStreakCount = computeNextStreakForCompletion(task, todayIso);
    nextLastStreakDate = todayIso;
    spawnedClone.streakCount = nextStreakCount;
    spawnedClone.lastStreakDate = nextLastStreakDate;
  }

  task.completed = nextCompleted;
  task.completedAt = nextCompleted ? nowIso : null;
  if (nextCompleted && spawnedClone) {
    task.streakCount = nextStreakCount;
    task.lastStreakDate = nextLastStreakDate;
  }
  stampUpdated(task, now);
  if (nextCompleted) {
    task.snoozedUntil = null;
    reminderManager?.removeTask(task.id);
  }
  if (spawnedClone) {
    state.tasks.unshift(spawnedClone);
  }

  persistState();
  render();
  focusTaskControl(taskId, 'check', prevIndex);

  const msg = spawnedClone
    ? `"${task.title}" tamamlandı ve sonraki (${spawnedClone.due}) oluşturuldu.`
    : nextCompleted
      ? `"${task.title}" tamamlandı.`
      : `"${task.title}" yeniden açıldı.`;

  pushHistory({
    message: msg,
    undo: () => {
      const undoNow = Date.now();
      const target = state.tasks.find((t) => t.id === taskId);
      if (target) {
        target.completed = prevCompleted;
        target.completedAt = prevCompletedAt;
        target.snoozedUntil = prevSnoozedUntil;
        target.streakCount = prevStreakCount;
        target.lastStreakDate = prevLastStreakDate;
        stampUpdated(target, undoNow);
      }
      if (spawnedClone) {
        const cloneIdx = state.tasks.findIndex((t) => t.id === spawnedClone.id);
        if (cloneIdx !== -1) state.tasks.splice(cloneIdx, 1);
        recordTombstone('tasks', spawnedClone.id, undoNow);
      }
    },
    redo: () => {
      const redoNow = Date.now();
      const target = state.tasks.find((t) => t.id === taskId);
      if (target) {
        target.completed = nextCompleted;
        target.completedAt = nextCompleted ? nowIso : null;
        if (nextCompleted) {
          target.snoozedUntil = null;
          if (spawnedClone) {
            target.streakCount = nextStreakCount;
            target.lastStreakDate = nextLastStreakDate;
          }
        }
        stampUpdated(target, redoNow);
      }
      if (spawnedClone && !state.tasks.some((t) => t.id === spawnedClone.id)) {
        clearTombstone('tasks', spawnedClone.id);
        stampUpdated(spawnedClone, redoNow);
        state.tasks.unshift(spawnedClone);
      }
    },
  });

  if (nextCompleted && !prevCompleted) {
    announceUnlockedDependents(task.id);
  }
}

function snoozeTaskByPreset(taskId, preset) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const prev = {
    due: task.due,
    dueTime: task.dueTime,
    snoozedUntil: task.snoozedUntil,
    notifiedAt: task.notifiedAt,
  };

  let nextDue = task.due;
  let nextDueTime = task.dueTime;
  let label = '';
  if (preset === 'evening') {
    nextDue = isoOffset(0);
    nextDueTime = '19:00';
    label = 'bugün 19:00 için';
  } else if (preset === 'tomorrow') {
    nextDue = isoOffset(1);
    label = 'yarına';
  } else if (preset === 'next-week' || preset === 'nextWeek') {
    nextDue = isoOffset(7);
    label = 'gelecek haftaya';
  } else {
    return;
  }

  task.due = nextDue;
  task.dueTime = nextDueTime;
  task.snoozedUntil = null;
  task.notifiedAt = null;
  stampUpdated(task);
  reminderManager?.removeTask(task.id);
  persistState();
  render();

  pushHistory({
    message: `"${task.title}" ${label} ertelendi.`,
    undo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      target.due = prev.due;
      target.dueTime = prev.dueTime;
      target.snoozedUntil = prev.snoozedUntil;
      target.notifiedAt = prev.notifiedAt;
      stampUpdated(target);
    },
    redo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      target.due = nextDue;
      target.dueTime = nextDueTime;
      target.snoozedUntil = null;
      target.notifiedAt = null;
      stampUpdated(target);
      reminderManager?.removeTask(target.id);
    },
  });
}

function moveTaskToQuadrant(taskId, quadrant) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const today = isoOffset(0);
  const urgentLimit = isoOffset(2);
  const prev = {
    due: task.due,
    priority: task.priority,
    flagged: Boolean(task.flagged),
  };

  let next = { ...prev };
  let label = '';
  if (quadrant === 'q1') {
    next = {
      due: task.due && task.due <= urgentLimit ? task.due : today,
      priority: 'high',
      flagged: true,
    };
    label = 'Hemen Yap';
  } else if (quadrant === 'q2') {
    next = {
      due: task.due && task.due > urgentLimit ? task.due : isoOffset(5),
      priority: 'high',
      flagged: true,
    };
    label = 'Planla';
  } else if (quadrant === 'q3') {
    next = {
      due: task.due && task.due <= urgentLimit ? task.due : today,
      priority: 'low',
      flagged: false,
    };
    label = 'Devret / Hızlandır';
  } else if (quadrant === 'q4') {
    next = {
      due: task.due && task.due > urgentLimit ? task.due : '',
      priority: 'none',
      flagged: false,
    };
    label = 'Beklet / Ele';
  } else {
    return;
  }

  Object.assign(task, next);
  stampUpdated(task);
  persistState();
  render();

  pushHistory({
    message: `"${task.title}" "${label}" kadranına taşındı.`,
    undo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      Object.assign(target, prev);
      stampUpdated(target);
    },
    redo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      Object.assign(target, next);
      stampUpdated(target);
    },
  });
}

function assignTaskTimeBlock(taskId, timeSlot) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task || !isValidTime(timeSlot)) return;
  const prev = task.timeBlock ? { ...task.timeBlock } : null;
  const next = {
    startMin: hhmmToMinutes(timeSlot),
    durationMin: clampInt(task.timeBlock?.durationMin ?? task.estimateMin ?? 60, 15, 480, 60),
  };
  task.timeBlock = next;
  stampUpdated(task);
  persistState();
  render();
  pushHistory({
    message: `"${task.title}" ${timeSlot} saat bloğuna yerleştirildi.`,
    undo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      target.timeBlock = prev ? { ...prev } : null;
      stampUpdated(target);
    },
    redo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      target.timeBlock = { ...next };
      stampUpdated(target);
    },
  });
}

function clearTaskTimeBlock(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task || (!task.timeBlock && !task.dueTime)) return;
  const prevTimeBlock = task.timeBlock ? { ...task.timeBlock } : null;
  const prevDueTime = !task.timeBlock ? task.dueTime : null;
  if (task.timeBlock) {
    task.timeBlock = null;
  } else {
    task.dueTime = '';
  }
  stampUpdated(task);
  persistState();
  render();
  pushHistory({
    message: `"${task.title}" saat bloğundan kaldırıldı.`,
    undo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      if (prevTimeBlock) target.timeBlock = { ...prevTimeBlock };
      if (prevDueTime !== null) target.dueTime = prevDueTime;
      stampUpdated(target);
    },
    redo: () => {
      const target = state.tasks.find((t) => t.id === taskId);
      if (!target) return;
      if (prevTimeBlock) target.timeBlock = null;
      if (prevDueTime !== null) target.dueTime = '';
      stampUpdated(target);
    },
  });
}

function handleIncomingIntent(intent) {
  if (!intent || typeof intent !== 'object') return;
  const type = intent.type;
  const text = typeof intent.text === 'string' ? intent.text.trim() : '';
  const switchAwayViews = new Set(['home', 'lists', 'completed', 'fridge', 'matrix']);

  if (type === 'shared-text' || type === 'willdo:shared-text') {
    if (switchAwayViews.has(currentView)) {
      currentView = 'today';
      render();
    }
    const input = document.getElementById('quick-add-input');
    if (input) {
      input.value = text;
      renderQuickAddPreview();
      input.focus();
    }
    announce('Paylaşılan metin hazır.');
  } else if (type === 'quick-add' || type === 'willdo:quick-add') {
    if (switchAwayViews.has(currentView)) {
      currentView = 'today';
      render();
    }
    const input = document.getElementById('quick-add-input');
    input?.focus();
  }
}

function toggleTaskFlagged(taskId) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const prevIndex = getVisibleTaskRowIndex(taskId);
  task.flagged = !task.flagged;
  stampUpdated(task);
  persistState();
  render();
  focusTaskControl(taskId, 'star', prevIndex);
  announce(task.flagged ? `"${task.title}" önemli olarak işaretlendi.` : `"${task.title}" önem işareti kaldırıldı.`);
}

function moveTaskToList(taskId, targetListId) {
  const task = state.tasks.find((t) => t.id === taskId);
  const targetList = state.lists.find((l) => l.id === targetListId);
  if (!task || !targetList || task.listId === targetListId) return;

  const prevListId = task.listId;
  task.listId = targetListId;
  stampUpdated(task);
  persistState();
  render();

  pushHistory({
    message: `"${task.title}" "${targetList.name}" listesine taşındı.`,
    undo: () => {
      const t = state.tasks.find((x) => x.id === taskId);
      if (t) {
        t.listId = prevListId;
        stampUpdated(t);
      }
    },
    redo: () => {
      const t = state.tasks.find((x) => x.id === taskId);
      if (t) {
        t.listId = targetListId;
        stampUpdated(t);
      }
    },
  });
}

function renderQuickAddPreview() {
  const input = document.getElementById('quick-add-input');
  const preview = document.getElementById('quick-add-preview');
  if (!input || !preview) return;
  const parsed = parseQuickInput(input.value, isoOffset(0));
  preview.innerHTML = '';
  if (!parsed.tokens.length) {
    preview.hidden = true;
    return;
  }
  for (const token of parsed.tokens) {
    preview.appendChild(
      el('span', { class: `nlp-chip nlp-chip--${token.kind}`, text: token.label }),
    );
  }
  preview.hidden = false;
}

function addQuickTask(rawText) {
  const parsed = parseQuickInput(rawText, isoOffset(0));
  if (!parsed.title) return;
  const defaultListId = currentView.startsWith('list:') ? currentView.slice(5) : state.lists[0]?.id ?? 'personal';
  const minOrder = state.tasks.reduce((min, t) => Math.min(min, t.order ?? 0), 0);

  const fallbackDue = currentView === 'today' || currentView === 'scheduled' ? isoOffset(0) : '';
  const due = parsed.due || fallbackDue;
  const dueTime = due ? parsed.dueTime : '';

  const now = Date.now();
  const newTask = {
    id: uid('t'),
    title: parsed.title,
    notes: '',
    due,
    dueTime,
    snoozedUntil: null,
    notifiedAt: null,
    priority: parsed.priority,
    flagged: currentView === 'flagged',
    listId: defaultListId,
    completed: false,
    completedAt: null,
    recurrence: parsed.recurrence,
    tags: parsed.tags,
    estimateMin: parsed.estimateMin ?? null,
    dependsOn: null,
    bucket: currentView === 'fridge' ? 'fridge' : 'active',
    timeBlock: null,
    streakCount: 0,
    lastStreakDate: null,
    order: minOrder - 10,
    subtasks: [],
    createdAt: now,
    updatedAt: now,
  };

  state.tasks.unshift(newTask);
  persistState();
  render();

  const visible = isTaskVisibleInCurrentView(newTask);
  if (!visible) {
    const msg = 'Görev eklendi (geçerli filtre dışında).';
    showUndoBar(msg, { showUndoButton: false });
    announce(msg);
  } else {
    announce(`"${parsed.title}" görevi eklendi.`);
  }
}

/* ---------- Task Detail Sheet ---------- */
function syncDateChips(val) {
  const today = isoOffset(0);
  const tomorrow = isoOffset(1);
  const nextWeek = isoOffset(7);
  for (const btn of document.querySelectorAll('[data-date-chip]')) {
    const mode = btn.getAttribute('data-date-chip');
    if (mode === 'clear') continue;
    const active =
      (mode === 'today' && val === today) ||
      (mode === 'tomorrow' && val === tomorrow) ||
      (mode === 'nextweek' && val === nextWeek);
    btn.setAttribute('aria-pressed', String(active));
  }
}

function syncPrioritySegments(focusActive = false) {
  for (const btn of document.querySelectorAll('#priority-group [data-priority]')) {
    const selected = btn.getAttribute('data-priority') === draftPriority;
    btn.setAttribute('aria-checked', String(selected));
    btn.setAttribute('tabindex', selected ? '0' : '-1');
    if (selected && focusActive) btn.focus();
  }
}

function renderDraftTags() {
  const host = document.getElementById('task-tag-list');
  if (!host) return;
  host.innerHTML = '';
  for (const tag of draftTags) {
    host.appendChild(
      el('span', { class: 'tag-chip' }, [
        el('span', { text: `#${tag}` }),
        el(
          'button',
          {
            type: 'button',
            class: 'tag-chip-remove',
            'aria-label': `#${tag} etiketini kaldır`,
            onclick: () => {
              draftTags = draftTags.filter((t) => t !== tag);
              renderDraftTags();
              document.getElementById('task-tag-input')?.focus();
            },
          },
          [makeIcon('x', 'icon--sm')],
        ),
      ]),
    );
  }
}

function renderDraftSubtasks(focusInfo = null) {
  const host = document.getElementById('subtask-list');
  host.innerHTML = '';
  draftSubtasks.forEach((st, idx) => {
    host.appendChild(
      el('div', { class: `subtask-item${st.done ? ' is-done' : ''}`, 'data-subtask-id': st.id }, [
        el(
          'button',
          {
            type: 'button',
            class: 'task-check',
            role: 'checkbox',
            'data-subtask-action': 'toggle',
            'aria-checked': String(st.done),
            'aria-label': st.done ? `"${st.title}" alt görevini yeniden aç` : `"${st.title}" alt görevini tamamla`,
            onclick: () => {
              st.done = !st.done;
              renderDraftSubtasks({ type: 'toggle', id: st.id });
            },
          },
          [el('span', { class: 'task-check-circle' }, st.done ? [makeIcon('check', 'icon--sm')] : [])],
        ),
        el('span', { text: st.title }),
        el(
          'button',
          {
            type: 'button',
            class: 'task-star',
            'data-subtask-action': 'delete',
            'aria-label': `"${st.title}" alt görevini sil`,
            onclick: () => {
              const removedTitle = st.title;
              draftSubtasks = draftSubtasks.filter((x) => x.id !== st.id);
              renderDraftSubtasks({ type: 'afterDelete', index: idx });
              announce(`"${removedTitle}" alt görevi silindi.`);
            },
          },
          [makeIcon('trash', 'icon--sm')],
        ),
      ]),
    );
  });

  if (!focusInfo) return;
  if (focusInfo.type === 'toggle') {
    const btn = host.querySelector(`[data-subtask-id="${CSS.escape(focusInfo.id)}"] [data-subtask-action="toggle"]`);
    if (btn) btn.focus();
  } else if (focusInfo.type === 'afterDelete') {
    const items = [...host.querySelectorAll('.subtask-item')];
    if (items.length > 0) {
      const target = items[Math.min(focusInfo.index, items.length - 1)];
      target.querySelector('[data-subtask-action="delete"]')?.focus();
    } else {
      document.getElementById('subtask-input').focus();
    }
  }
}

function populateListSelect(selectedId) {
  const sel = document.getElementById('task-list-select');
  sel.innerHTML = '';
  for (const l of state.lists) {
    const opt = document.createElement('option');
    opt.value = l.id;
    opt.textContent = l.name;
    if (l.id === selectedId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function openTaskDialog(taskId) {
  const dialog = document.getElementById('task-dialog');
  pendingDialogFocus = captureTriggerFocus();
  dialogFocusOverride = null;

  const existing = taskId ? state.tasks.find((t) => t.id === taskId) : null;
  editingTaskId = existing ? existing.id : null;

  const titleInput = document.getElementById('task-title-input');
  titleInput.setCustomValidity('');
  titleInput.value = existing?.title ?? '';

  document.getElementById('task-dialog-title').textContent = existing ? 'Görev ayrıntıları' : 'Yeni görev';
  document.getElementById('btn-save-task').textContent = existing ? 'Kaydet' : 'Görev ekle';
  document.getElementById('task-notes-input').value = existing?.notes ?? '';

  const defaultDue = existing
    ? existing.due || ''
    : currentView === 'today' || currentView === 'scheduled'
      ? isoOffset(0)
      : '';
  document.getElementById('task-due-input').value = defaultDue;
  document.getElementById('task-due-time-input').value = existing?.dueTime ?? '';
  syncDateChips(defaultDue);

  document.getElementById('task-recurrence-select').value = existing?.recurrence ?? 'none';
  const estimateInput = document.getElementById('task-estimate-input');
  if (estimateInput) {
    estimateInput.value = existing?.estimateMin ? String(existing.estimateMin) : '';
  }

  draftPriority = existing?.priority ?? 'none';
  syncPrioritySegments();

  draftFlagged = existing ? Boolean(existing.flagged) : currentView === 'flagged';
  document.getElementById('task-flag-switch').setAttribute('aria-checked', String(draftFlagged));

  const defaultListId =
    existing?.listId ?? (currentView.startsWith('list:') ? currentView.slice(5) : state.lists[0]?.id ?? 'personal');
  populateListSelect(defaultListId);

  const bucketSelect = document.getElementById('task-bucket-select');
  if (bucketSelect) {
    bucketSelect.value = existing?.bucket === 'fridge' ? 'fridge' : currentView === 'fridge' && !existing ? 'fridge' : 'active';
  }

  const dependsSelect = document.getElementById('task-depends-select');
  if (dependsSelect) {
    dependsSelect.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'Yok';
    dependsSelect.appendChild(noneOpt);
    const currentDep = existing?.dependsOn || '';
    for (const candidate of state.tasks) {
      if (!candidate || candidate.id === existing?.id) continue;
      if (candidate.completed && candidate.id !== currentDep) continue;
      if (existing && hasDependencyCycle(state.tasks, existing.id, candidate.id)) continue;
      const opt = document.createElement('option');
      opt.value = candidate.id;
      opt.textContent = candidate.completed ? `${candidate.title} (tamamlandı)` : candidate.title;
      if (candidate.id === currentDep) opt.selected = true;
      dependsSelect.appendChild(opt);
    }
  }

  draftTags = existing ? normalizeTagList(existing.tags) : [];
  renderDraftTags();
  document.getElementById('task-tag-input').value = '';

  draftSubtasks = existing ? (existing.subtasks || []).map((s) => ({ ...s })) : [];
  renderDraftSubtasks();
  document.getElementById('subtask-input').value = '';

  const focusBtn = document.getElementById('btn-task-start-focus');
  if (focusBtn) focusBtn.hidden = !existing || existing.completed;

  const saveTplBtn = document.getElementById('btn-save-as-template');
  if (saveTplBtn) saveTplBtn.hidden = !existing;

  document.getElementById('btn-delete-task').hidden = !existing;
  dialog.showModal();
  titleInput.focus();
}

function addDraftTagFromInput() {
  const input = document.getElementById('task-tag-input');
  const raw = input.value.trim();
  if (!raw) return;
  const parts = raw.split(/[\s,]+/).map((p) => normalizeTag(p)).filter(Boolean);
  if (parts.length > 0) {
    draftTags = mergeTags(draftTags, parts);
    renderDraftTags();
  }
  input.value = '';
  input.focus();
}

function saveTaskFromDialog(e) {
  e.preventDefault();
  const titleInput = document.getElementById('task-title-input');
  const title = titleInput.value.trim();
  if (!title) {
    titleInput.setCustomValidity('Lütfen bir başlık girin.');
    titleInput.reportValidity();
    return;
  }
  titleInput.setCustomValidity('');

  // Flush pending subtask / tag drafts
  const subInput = document.getElementById('subtask-input');
  const pendingSub = subInput.value.trim();
  if (pendingSub) {
    draftSubtasks.push({ id: uid('st'), title: pendingSub, done: false });
    subInput.value = '';
  }

  const tagInput = document.getElementById('task-tag-input');
  const pendingTagRaw = tagInput.value.trim();
  if (pendingTagRaw) {
    const parts = pendingTagRaw.split(/[\s,]+/).map((p) => normalizeTag(p)).filter(Boolean);
    draftTags = mergeTags(draftTags, parts);
    tagInput.value = '';
  }

  const dueVal = document.getElementById('task-due-input').value;
  const timeVal = document.getElementById('task-due-time-input').value;
  const recurrenceVal = document.getElementById('task-recurrence-select').value;
  const estimateVal = normalizeEstimateMin(document.getElementById('task-estimate-input')?.value);
  const bucketVal = document.getElementById('task-bucket-select')?.value === 'fridge' ? 'fridge' : 'active';
  const rawDependsVal = (document.getElementById('task-depends-select')?.value || '').trim();
  const dependsVal =
    rawDependsVal &&
    rawDependsVal !== editingTaskId &&
    !(editingTaskId && hasDependencyCycle(state.tasks, editingTaskId, rawDependsVal))
      ? rawDependsVal
      : null;

  const payload = {
    title,
    notes: document.getElementById('task-notes-input').value.trim(),
    due: isValidIsoDate(dueVal) ? dueVal : '',
    dueTime: isValidIsoDate(dueVal) && isValidTime(timeVal) ? timeVal : '',
    recurrence: recurrenceVal || 'none',
    estimateMin: estimateVal,
    bucket: bucketVal,
    dependsOn: dependsVal,
    priority: draftPriority,
    flagged: draftFlagged,
    listId: document.getElementById('task-list-select').value,
    tags: normalizeTagList(draftTags),
    subtasks: draftSubtasks.map((s) => ({ ...s })),
  };

  const now = Date.now();
  let savedTask = null;
  let isNew = false;
  if (editingTaskId) {
    const target = state.tasks.find((t) => t.id === editingTaskId);
    if (target) {
      const prevRowIndex = getVisibleTaskRowIndex(target.id);
      const scheduleChanged = target.due !== payload.due || target.dueTime !== payload.dueTime;
      Object.assign(target, payload);
      stampUpdated(target, now);
      if (scheduleChanged) {
        target.notifiedAt = null;
        target.snoozedUntil = null;
        reminderManager?.removeTask(target.id);
      }
      savedTask = target;
      dialogFocusOverride = { type: 'task', taskId: target.id, action: 'open', rowIndex: prevRowIndex };
    }
  }
  if (!savedTask) {
    isNew = true;
    const minOrder = state.tasks.reduce((min, t) => Math.min(min, t.order ?? 0), 0);
    savedTask = {
      id: uid('t'),
      ...payload,
      snoozedUntil: null,
      notifiedAt: null,
      completed: false,
      completedAt: null,
      timeBlock: null,
      streakCount: 0,
      lastStreakDate: null,
      order: minOrder - 10,
      createdAt: now,
      updatedAt: now,
    };
    state.tasks.unshift(savedTask);
    dialogFocusOverride = { type: 'task', taskId: savedTask.id, action: 'open', rowIndex: 0 };
  }

  persistState();
  focusTimer?.refreshTaskLabel();
  render();

  const visible = isTaskVisibleInCurrentView(savedTask);
  if (!visible) {
    const msg = isNew
      ? 'Görev eklendi (geçerli filtre dışında).'
      : 'Görev güncellendi (geçerli filtre dışında).';
    showUndoBar(msg, { showUndoButton: false });
    announce(msg);
  } else {
    announce(isNew ? `"${title}" görevi eklendi.` : `"${title}" görevi kaydedildi.`);
  }
  document.getElementById('task-dialog').close();
}

function deleteCurrentTask() {
  if (!editingTaskId) return;
  const idx = state.tasks.findIndex((t) => t.id === editingTaskId);
  if (idx === -1) return;
  const prevRowIndex = getVisibleTaskRowIndex(editingTaskId);
  const removed = state.tasks.splice(idx, 1)[0];
  recordTombstone('tasks', removed.id);
  reminderManager?.removeTask(removed.id);
  dialogFocusOverride = { type: 'task', taskId: removed.id, action: 'open', rowIndex: prevRowIndex };
  persistState();
  focusTimer?.refreshTaskLabel();
  render();
  document.getElementById('task-dialog').close();

  pushHistory({
    message: `"${removed.title}" silindi.`,
    undo: () => {
      clearTombstone('tasks', removed.id);
      stampUpdated(removed);
      state.tasks.splice(Math.min(idx, state.tasks.length), 0, removed);
    },
    redo: () => {
      const curIdx = state.tasks.findIndex((t) => t.id === removed.id);
      if (curIdx !== -1) state.tasks.splice(curIdx, 1);
      recordTombstone('tasks', removed.id);
    },
  });
}

/* ---------- New List Sheet ---------- */
function renderListColorOptions(focusSelected = false) {
  const host = document.getElementById('list-color-options');
  host.innerHTML = '';
  for (const c of COLOR_TOKENS) {
    const selected = draftListColor === c.id;
    host.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: 'color-option',
          role: 'radio',
          'data-color-id': c.id,
          'aria-checked': String(selected),
          tabindex: selected ? '0' : '-1',
          onclick: () => {
            draftListColor = c.id;
            renderListColorOptions(true);
          },
        },
        [
          el('span', { class: 'list-dot', style: `background:${c.css}`, 'aria-hidden': 'true' }),
          el('span', { text: c.label }),
        ],
      ),
    );
  }
  if (focusSelected) {
    host.querySelector(`[data-color-id="${CSS.escape(draftListColor)}"]`)?.focus();
  }
}

function openListDialog() {
  pendingDialogFocus = captureTriggerFocus();
  dialogFocusOverride = null;
  const nameInput = document.getElementById('list-name-input');
  nameInput.setCustomValidity('');
  nameInput.value = '';
  draftListColor = 'accent';
  renderListColorOptions();
  document.getElementById('list-dialog').showModal();
  nameInput.focus();
}

/* ---------- Import Backup Helper ---------- */
async function handleImportBackup() {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
    pendingPersistNeedsSync = false;
  }
  let res;
  try {
    res = await importData();
    if (!res?.imported) {
      if (res?.error) {
        announce(res.error);
        return { ok: false, message: res.error };
      }
      return { ok: false, message: 'İçe aktarma iptal edildi.' };
    }
    if (res.data) {
      state = normalizeState(res.data);
    } else if (isDesktop()) {
      const reloaded = await reloadDesktopState();
      if (reloaded) state = reloaded.state;
    }
  } catch (err) {
    const message = typeof err === 'string' ? err : 'Yedek dosyası okunamadı.';
    announce(message);
    return { ok: false, message };
  }
  undoStack.length = 0;
  redoStack.length = 0;
  hideUndoBar();
  bulkController?.clear();
  syncManager?.setIntervalMode(state.settings.syncIntervalMode);
  applyAppearance();
  focusTimer?.syncSettings();
  render();
  const msg = res.migratedFromV1
    ? 'Eski sürüm (v1) yedeği v2 şemasına dönüştürülerek içe aktarıldı.'
    : 'Yedek başarıyla içe aktarıldı.';
  announce(msg);
  return { ok: true, message: msg };
}

/* ---------- Toolbar Title Observer ---------- */
function initToolbarTitleObserver() {
  const viewTitle = document.getElementById('view-title');
  const toolbarTitle = document.getElementById('toolbar-view-title');
  if (!viewTitle || !toolbarTitle) return;

  const setVisible = (show) => {
    toolbarTitle.classList.toggle('is-visible', show);
    toolbarTitle.setAttribute('aria-hidden', String(!show));
  };

  if (typeof IntersectionObserver !== 'undefined') {
    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setVisible(!entry.isIntersecting);
      },
      { threshold: 0 },
    );
    obs.observe(viewTitle);
  } else {
    const onScroll = () => setVisible(window.scrollY > 48);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
}

/* ---------- Event Binding ---------- */
function bindEvents() {
  const taskDialog = document.getElementById('task-dialog');
  const listDialog = document.getElementById('list-dialog');
  const undoBar = document.getElementById('undo-bar');

  document.getElementById('btn-new-task').addEventListener('click', () => openTaskDialog(null));
  document.getElementById('btn-new-list-sidebar').addEventListener('click', () => openListDialog());
  document.getElementById('btn-toggle-focus').addEventListener('click', () => focusTimer.toggleBar());
  document.getElementById('btn-sidebar-focus').addEventListener('click', () => focusTimer.toggleBar());
  document.getElementById('btn-open-settings').addEventListener('click', () => settingsDialog.open('general'));
  document.getElementById('btn-sidebar-settings').addEventListener('click', () => settingsDialog.open('general'));
  document.getElementById('btn-sidebar-theme')?.addEventListener('click', () => {
    const nextMode = getNextThemeMode(state.settings.themeMode || 'system');
    const applied = applyThemeMode(nextMode);
    state.settings.themeMode = applied;
    persistState({ skipSync: true });
    updateSidebarThemeButton();
    const meta = THEME_MODES.find((m) => m.id === applied);
    announce(`Görünüm modu: ${meta?.label || applied}`);
  });
  document.getElementById('btn-templates')?.addEventListener('click', () => templatesDialog?.open());
  document.getElementById('btn-toggle-timeblock')?.addEventListener('click', () => {
    showTimeBlock = !showTimeBlock;
    render();
    announce(showTimeBlock ? 'Zaman çizelgesi açıldı.' : 'Zaman çizelgesi kapatıldı.');
  });
  document.getElementById('btn-toggle-hide-locked')?.addEventListener('click', () => {
    hideLockedTasks = !hideLockedTasks;
    render();
    announce(hideLockedTasks ? 'Kilitli görevler gizlendi.' : 'Kilitli görevler gösteriliyor.');
  });
  document.getElementById('btn-select-mode')?.addEventListener('click', () => {
    const active = bulkController?.toggleSelectionMode();
    syncSelectModeButton();
    render();
    announce(active ? 'Çoklu seçim modu açıldı.' : 'Çoklu seçim modu kapatıldı.');
  });
  document.getElementById('btn-rollover-open')?.addEventListener('click', () => rolloverDialog?.open());
  document.getElementById('btn-dismiss-notice')?.addEventListener('click', () => {
    document.getElementById('app-notice').hidden = true;
  });

  // Desktop frameless titlebar, sync & pin controls
  document.getElementById('btn-sync-now')?.addEventListener('click', async () => {
    if (!syncManager) return;
    const res = await syncManager.syncNow('manual');
    if (res?.ok) {
      announce('Eşitleme tamamlandı.');
    }
  });
  document.getElementById('btn-pin-window')?.addEventListener('click', () => togglePinWindow());
  document.getElementById('btn-win-min')?.addEventListener('click', () => {
    windowMinimize().catch(() => {});
  });
  document.getElementById('btn-win-max')?.addEventListener('click', async () => {
    try {
      const next = await windowToggleMaximize();
      applyMaximizedState(next);
    } catch {
      // Ignore maximize toggle error
    }
  });
  document.getElementById('btn-win-close')?.addEventListener('click', async () => {
    try {
      await flushPersistNow();
    } catch {
      // Proceed to close even if flush fails
    }
    windowClose().catch(() => {});
  });
  document.querySelector('.toolbar-drag-spacer')?.addEventListener('dblclick', async () => {
    if (!isDesktop()) return;
    try {
      const next = await windowToggleMaximize();
      applyMaximizedState(next);
    } catch {
      // Ignore maximize toggle error
    }
  });

  // Update banner controls
  document.getElementById('btn-update-download')?.addEventListener('click', async () => {
    if (latestUpdateInfo?.canInstallInApp) {
      await runInAppUpdate(latestUpdateInfo);
      return;
    }
    const res = await openReleasePage(latestReleaseUrl);
    if (!res?.opened && res?.error) {
      showInfoNotice(res.error, 'warn');
    }
  });
  document.getElementById('btn-update-releases')?.addEventListener('click', async () => {
    const res = await openReleasePage(latestReleaseUrl);
    if (!res?.opened && res?.error) {
      showInfoNotice(res.error, 'warn');
    }
  });
  document.getElementById('btn-update-dismiss')?.addEventListener('click', () => {
    const banner = document.getElementById('update-banner');
    if (banner) banner.hidden = true;
    focusFallbackHeading();
  });

  document.getElementById('btn-undo').addEventListener('click', triggerUndo);
  document.getElementById('btn-dismiss-undo').addEventListener('click', hideUndoBar);

  undoBar.addEventListener('mouseenter', () => {
    undoPaused = true;
    clearUndoTimer();
  });
  undoBar.addEventListener('mouseleave', () => {
    if (!undoBar.contains(document.activeElement)) {
      undoPaused = false;
      if (!undoBar.hidden) scheduleUndoHide();
    }
  });
  undoBar.addEventListener('focusin', () => {
    undoPaused = true;
    clearUndoTimer();
  });
  undoBar.addEventListener('focusout', (e) => {
    if (!undoBar.contains(e.relatedTarget) && !undoBar.matches(':hover')) {
      undoPaused = false;
      if (!undoBar.hidden) scheduleUndoHide();
    }
  });

  document.getElementById('btn-delete-list').addEventListener('click', () => {
    if (!currentView.startsWith('list:') || state.lists.length <= 1) return;
    const lid = currentView.slice(5);
    const removedIndex = state.lists.findIndex((l) => l.id === lid);
    if (removedIndex === -1) return;
    const removedList = state.lists[removedIndex];
    const fallbackList = state.lists.find((l) => l.id !== lid);
    const fallbackId = fallbackList.id;
    const affectedTasks = state.tasks
      .filter((t) => t.listId === lid)
      .map((t) => ({ id: t.id, prevListId: t.listId }));

    const now = Date.now();
    for (const t of state.tasks) {
      if (t.listId === lid) {
        t.listId = fallbackId;
        stampUpdated(t, now);
      }
    }
    state.lists.splice(removedIndex, 1);
    recordTombstone('lists', removedList.id, now);
    for (let i = navHistory.length - 1; i >= 0; i -= 1) {
      if (navHistory[i] === `list:${removedList.id}`) navHistory.splice(i, 1);
    }
    currentView = 'all';
    persistState();
    render();
    focusFallbackHeading();

    const msg =
      affectedTasks.length > 0
        ? `"${removedList.name}" listesi silindi. ${affectedTasks.length} görev "${fallbackList.name}" listesine taşındı.`
        : `"${removedList.name}" listesi silindi.`;

    pushHistory({
      message: msg,
      undo: () => {
        const undoNow = Date.now();
        clearTombstone('lists', removedList.id);
        stampUpdated(removedList, undoNow);
        if (!state.lists.some((l) => l.id === removedList.id)) {
          state.lists.splice(Math.min(removedIndex, state.lists.length), 0, removedList);
        }
        for (const ref of affectedTasks) {
          const task = state.tasks.find((t) => t.id === ref.id);
          if (task) {
            task.listId = ref.prevListId;
            stampUpdated(task, undoNow);
          }
        }
      },
      redo: () => {
        const redoNow = Date.now();
        const curIdx = state.lists.findIndex((l) => l.id === removedList.id);
        if (curIdx !== -1) state.lists.splice(curIdx, 1);
        recordTombstone('lists', removedList.id, redoNow);
        for (const ref of affectedTasks) {
          const task = state.tasks.find((t) => t.id === ref.id);
          if (task) {
            task.listId = fallbackId;
            stampUpdated(task, redoNow);
          }
        }
        if (currentView === `list:${removedList.id}`) currentView = 'all';
      },
    });
  });

  document.getElementById('quick-add-input').addEventListener('input', renderQuickAddPreview);
  const voiceBtn = document.getElementById('btn-voice-quick-add');
  if (voiceBtn && isVoiceSupported()) {
    voiceBtn.hidden = false;
    voiceController = createVoiceDictation({
      lang: 'tr-TR',
      onStateChange: (listening) => {
        voiceBtn.classList.toggle('is-listening', listening);
        voiceBtn.setAttribute('aria-pressed', String(listening));
        voiceBtn.setAttribute('title', listening ? 'Dinlemeyi durdur' : 'Sesle görev yaz');
        if (listening) {
          voiceBaseText = document.getElementById('quick-add-input').value.trim();
          announce('Sesli görev dinleniyor…');
        }
      },
      onInterim: (text) => {
        const input = document.getElementById('quick-add-input');
        input.value = voiceBaseText ? `${voiceBaseText} ${text}` : text;
        renderQuickAddPreview();
      },
      onFinal: (text) => {
        const input = document.getElementById('quick-add-input');
        const merged = voiceBaseText ? `${voiceBaseText} ${text}` : text;
        input.value = merged;
        voiceBaseText = merged.trim();
        renderQuickAddPreview();
        input.focus();
        announce('Sesli metin eklendi.');
      },
      onError: (msg) => {
        showUndoBar(msg, { showUndoButton: false });
        announce(msg);
      },
    });
    voiceBtn.addEventListener('click', () => voiceController?.start());
  }
  document.getElementById('quick-add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    voiceController?.stop();
    voiceBaseText = '';
    const input = document.getElementById('quick-add-input');
    const raw = input.value.trim();
    if (!raw) {
      openTaskDialog(null);
      return;
    }
    const parsed = parseQuickInput(raw, isoOffset(0));
    if (!parsed.title) {
      showUndoBar('Görev başlığı yazın.', { showUndoButton: false });
      announce('Görev başlığı yazın.');
      input.focus();
      return;
    }
    addQuickTask(raw);
    input.value = '';
    renderQuickAddPreview();
  });

  document.getElementById('search-input').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    if ((currentView === 'lists' || currentView === 'home') && searchQuery.trim()) {
      currentView = 'all';
    }
    if (searchRenderTimer) {
      clearTimeout(searchRenderTimer);
      searchRenderTimer = null;
    }
    if (!searchQuery.trim()) {
      render();
    } else {
      searchRenderTimer = setTimeout(() => {
        searchRenderTimer = null;
        render();
      }, SEARCH_RENDER_DEBOUNCE_MS);
    }
    if (searchAnnounceTimer) clearTimeout(searchAnnounceTimer);
    searchAnnounceTimer = setTimeout(() => {
      if (!searchQuery.trim()) {
        announce('Arama temizlendi.');
      } else {
        const count = getViewTasks().length;
        announce(count === 0 ? 'Eşleşen görev bulunamadı.' : `${count} görev bulundu.`);
      }
    }, SEARCH_ANNOUNCE_MS);
  });

  for (const tab of document.querySelectorAll('#mobile-tabbar .tab')) {
    tab.addEventListener('click', () => {
      const v = tab.getAttribute('data-view');
      selectView(v, { type: 'tab', viewKey: v });
    });
  }

  // Task dialog controls
  document.getElementById('task-title-input').addEventListener('input', (e) => e.target.setCustomValidity(''));
  document.getElementById('btn-cancel-task').addEventListener('click', () => taskDialog.close());
  document.getElementById('task-form').addEventListener('submit', saveTaskFromDialog);
  document.getElementById('btn-delete-task').addEventListener('click', deleteCurrentTask);
  document.getElementById('btn-save-as-template')?.addEventListener('click', () => {
    if (!editingTaskId) return;
    const task = state.tasks.find((t) => t.id === editingTaskId);
    if (!task) return;
    const tpl = taskToTemplate(task);
    if (!tpl) return;
    if (!Array.isArray(state.templates)) state.templates = [];
    if (state.templates.length >= MAX_TEMPLATES) {
      announce('Maksimum şablon sayısına ulaşıldı.');
      showUndoBar('Maksimum şablon sayısına ulaşıldı.', { showUndoButton: false });
      return;
    }
    stampUpdated(tpl);
    state.templates.unshift(tpl);
    persistState();
    templatesDialog?.refresh();
    const msg = `"${tpl.name}" şablon olarak kaydedildi.`;
    showUndoBar(msg, { showUndoButton: false });
    announce(msg);
  });
  document.getElementById('btn-task-start-focus')?.addEventListener('click', () => {
    if (!editingTaskId) return;
    const tid = editingTaskId;
    dialogFocusOverride = { type: 'id', id: 'btn-focus-toggle' };
    focusTimer.openForTask(tid);
    taskDialog.close();
  });
  bindSafeBackdropClose(taskDialog);
  taskDialog.addEventListener('close', () => {
    const target = dialogFocusOverride ?? pendingDialogFocus;
    dialogFocusOverride = null;
    pendingDialogFocus = null;
    restoreFocusTarget(target);
  });

  document.getElementById('task-due-input').addEventListener('input', (e) => syncDateChips(e.target.value));
  for (const btn of document.querySelectorAll('[data-date-chip]')) {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-date-chip');
      const val =
        mode === 'today' ? isoOffset(0) : mode === 'tomorrow' ? isoOffset(1) : mode === 'nextweek' ? isoOffset(7) : '';
      document.getElementById('task-due-input').value = val;
      if (!val) document.getElementById('task-due-time-input').value = '';
      syncDateChips(val);
    });
  }

  const priorityGroup = document.getElementById('priority-group');
  for (const btn of priorityGroup.querySelectorAll('[data-priority]')) {
    btn.addEventListener('click', () => {
      draftPriority = btn.getAttribute('data-priority');
      syncPrioritySegments();
    });
  }
  bindRadioGroupKeys(
    priorityGroup,
    () => [...priorityGroup.querySelectorAll('[role="radio"]')],
    (btn) => {
      draftPriority = btn.getAttribute('data-priority');
      syncPrioritySegments(true);
    },
  );

  document.getElementById('task-flag-switch').addEventListener('click', () => {
    draftFlagged = !draftFlagged;
    document.getElementById('task-flag-switch').setAttribute('aria-checked', String(draftFlagged));
  });

  document.getElementById('btn-add-tag')?.addEventListener('click', addDraftTagFromInput);
  document.getElementById('task-tag-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftTagFromInput();
    }
  });

  const addDraftSub = () => {
    const input = document.getElementById('subtask-input');
    const title = input.value.trim();
    if (!title) return;
    draftSubtasks.push({ id: uid('st'), title, done: false });
    input.value = '';
    renderDraftSubtasks();
    input.focus();
    announce(`"${title}" alt görevi eklendi.`);
  };
  document.getElementById('btn-add-subtask').addEventListener('click', addDraftSub);
  document.getElementById('subtask-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftSub();
    }
  });

  // List dialog controls
  const listNameInput = document.getElementById('list-name-input');
  listNameInput.addEventListener('input', () => listNameInput.setCustomValidity(''));
  document.getElementById('btn-cancel-list').addEventListener('click', () => listDialog.close());
  bindSafeBackdropClose(listDialog);
  listDialog.addEventListener('close', () => {
    const target = dialogFocusOverride ?? pendingDialogFocus;
    dialogFocusOverride = null;
    pendingDialogFocus = null;
    restoreFocusTarget(target);
  });

  const colorGroup = document.getElementById('list-color-options');
  bindRadioGroupKeys(
    colorGroup,
    () => [...colorGroup.querySelectorAll('[role="radio"]')],
    (btn) => {
      draftListColor = btn.getAttribute('data-color-id');
      renderListColorOptions(true);
    },
  );

  document.getElementById('list-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = listNameInput.value.trim();
    if (!name) {
      listNameInput.setCustomValidity('Lütfen bir liste adı girin.');
      listNameInput.reportValidity();
      return;
    }
    listNameInput.setCustomValidity('');
    const id = uid('list');
    const maxOrder = state.lists.reduce((max, l) => Math.max(max, l.order ?? 0), -10);
    state.lists.push({ id, name, color: draftListColor, order: maxOrder + 10, updatedAt: Date.now() });
    persistState();
    dialogFocusOverride = { type: 'id', id: 'view-title' };
    listDialog.close();
    selectView(`list:${id}`);
    announce(`"${name}" listesi oluşturuldu.`);
  });

  // Switch mobile 'lists' hub back to 'home' when resizing to desktop
  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(min-width: 900px)');
    const onBpChange = (e) => {
      if (e.matches) {
        for (let i = navHistory.length - 1; i >= 0; i -= 1) {
          if (navHistory[i] === 'lists') navHistory.splice(i, 1);
        }
        if (currentView === 'lists') {
          currentView = 'home';
          render();
        }
      }
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onBpChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onBpChange);
  }

  // Flush coalesced writes on lifecycle exit
  window.addEventListener('pagehide', () => flushPersistNow());
  window.addEventListener('beforeunload', () => flushPersistNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPersistNow();
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (anyDialogOpen()) return;
    const tag = document.activeElement?.tagName;
    const editing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const mod = e.ctrlKey || e.metaKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const key = e.key.toLowerCase();
    const quickForm = document.getElementById('quick-add-form');

    if (mod && key === 'k') {
      e.preventDefault();
      commandPalette.open(captureTriggerFocus());
    } else if (mod && key === ',') {
      e.preventDefault();
      settingsDialog.open('general');
    } else if (e.altKey && !mod && e.key === 'ArrowLeft') {
      e.preventDefault();
      handleBackNavigation();
    } else if (mod && e.shiftKey && key === 'z' && !editing) {
      e.preventDefault();
      triggerRedo();
    } else if (mod && !e.shiftKey && key === 'z' && !editing) {
      e.preventDefault();
      triggerUndo();
    } else if (plain && !editing && e.key === '/') {
      e.preventDefault();
      document.getElementById('search-input').focus();
    } else if (plain && !editing && key === 'h') {
      e.preventDefault();
      selectView('home', { type: 'id', id: 'view-title' });
    } else if (plain && !editing && key === 'n' && !quickForm.hidden) {
      e.preventDefault();
      document.getElementById('quick-add-input').focus();
    }
  });
}

/* ---------- Bootstrap ---------- */
async function bootstrap() {
  const desktop = isDesktop();
  if (desktop) {
    document.documentElement.classList.add('is-desktop');
    try {
      const platform = await getPlatformInfo();
      isMobile = Boolean(platform?.isMobile);
      if (isMobile) {
        document.documentElement.classList.add('is-mobile');
      }
    } catch {
      isMobile = false;
    }
  }
  installWebViewHardening(desktop);

  const init = await loadInitialState();
  state = init.state;
  applyAppearance();

  syncManager = createSyncManager({
    initialIntervalMode: state.settings.syncIntervalMode || 'balanced',
    beforeSync: () => flushPersistNow({ skipSync: true }),
    onStatusChange: (status) => {
      updateSyncButton(status);
      settingsDialog?.refreshSync();
    },
    onDataMerged: (remoteData) => applySyncedData(remoteData),
    onError: (msg, { silent }) => {
      if (!silent && msg) {
        showInfoNotice(msg, 'warn');
        announce(msg);
      }
    },
  });

  focusTimer = createFocusTimer({
    getState: () => state,
    onSessionCompleted: (session) => {
      state.focusSessions.push(session);
      persistState();
    },
    onUpdateSettings: (mutator) => {
      const beforeShared = sharedSettingsSnapshot(state);
      mutator(state.settings);
      if (sharedSettingsSnapshot(state) !== beforeShared) {
        stampSettingsUpdated();
      }
      persistState();
      focusTimer?.syncSettings();
    },
    onQuietStateChange: (active) => {
      setFocusQuietActive(active);
      reminderManager?.setQuietMode(active);
    },
    onToggleSubtask: (taskId, subtaskId) => {
      const task = state.tasks.find((t) => t.id === taskId);
      const st = task?.subtasks?.find((x) => x.id === subtaskId);
      if (!st) return;
      st.done = !st.done;
      stampUpdated(task);
      persistState();
      render();
      announce(st.done ? `"${st.title}" alt görevi tamamlandı.` : `"${st.title}" alt görevi yeniden açıldı.`);
    },
  });

  rolloverDialog = createRolloverDialog({
    dialogEl: document.getElementById('rollover-dialog'),
    getOverdueTasks,
    onAction: (taskId, action) => executeRolloverAction(action, taskId),
    onMoveAllToday: () => executeRolloverAction('moveAllToday'),
    onRestoreFocus: () => {
      const btn = document.getElementById('btn-rollover-open');
      if (btn && !btn.closest('[hidden]')) btn.focus();
      else focusFallbackHeading();
    },
  });

  templatesDialog = createTemplatesDialog({
    dialogEl: document.getElementById('templates-dialog'),
    getTemplates: () => state.templates || [],
    onUseTemplate: (tpl) => {
      const listId = currentView.startsWith('list:') ? currentView.slice(5) : state.lists[0]?.id ?? 'personal';
      const created = instantiateTemplate(tpl, listId, isoOffset(0), uid);
      if (!created) return;
      const minOrder = state.tasks.reduce((min, t) => Math.min(min, t.order ?? 0), 0);
      created.order = minOrder - 10;
      stampUpdated(created);
      const before = cloneDataSlice();
      state.tasks.unshift(created);
      const after = cloneDataSlice();
      persistState();
      render();
      pushHistory({
        message: `"${tpl.name}" şablonundan görev oluşturuldu.`,
        undo: () => applyDataSlice(before),
        redo: () => applyDataSlice(after),
      });
    },
    onDeleteTemplate: (templateId) => {
      const idx = (state.templates || []).findIndex((t) => t.id === templateId);
      if (idx === -1) return;
      const removed = cloneItem(state.templates[idx]);
      state.templates.splice(idx, 1);
      recordTombstone('templates', removed.id, Date.now());
      persistState();
      pushHistory({
        message: `"${removed.name}" şablonu silindi.`,
        undo: () => {
          const undoNow = Date.now();
          if (!Array.isArray(state.templates)) state.templates = [];
          clearTombstone('templates', removed.id);
          const restored = cloneItem(removed);
          stampUpdated(restored, undoNow);
          if (!state.templates.some((t) => t.id === restored.id)) {
            state.templates.splice(Math.min(idx, state.templates.length), 0, restored);
          }
          templatesDialog?.refresh();
        },
        redo: () => {
          const redoNow = Date.now();
          const curIdx = (state.templates || []).findIndex((t) => t.id === removed.id);
          if (curIdx !== -1) state.templates.splice(curIdx, 1);
          recordTombstone('templates', removed.id, redoNow);
          templatesDialog?.refresh();
        },
      });
    },
    onRestoreFocus: () => {
      const btn = document.getElementById('btn-templates');
      if (btn && !btn.hidden) btn.focus();
      else focusFallbackHeading();
    },
  });

  bulkController = createBulkController({
    barEl: document.getElementById('bulk-bar'),
    getOrderedVisibleTaskIds: () => getViewTasks().map((t) => t.id),
    getLists: () => state.lists,
    onBulkAction: (action, ids, payload) => executeBulkAction(action, ids, payload),
    onSelectionChange: () => {
      syncSelectModeButton();
      if (state) render();
    },
  });

  reminderManager = createReminderManager({
    getState: () => state,
    isDesktopMode: isDesktop(),
    onMarkNotified: (taskIds, isoNow) => {
      const idSet = new Set(taskIds);
      for (const t of state.tasks) {
        if (idSet.has(t.id)) {
          t.notifiedAt = isoNow;
          t.snoozedUntil = null;
        }
      }
      persistState();
    },
    onAction: async (taskId, action) => {
      if (isDesktop()) {
        let succeeded = false;
        let cloned = null;
        await flushPersistNow();
        const job = saveChain
          .then(async () => {
            await setReminderAction(taskId, action);
            const reloaded = await reloadDesktopState();
            if (reloaded) {
              const prevIds = new Set(state.tasks.map((t) => t.id));
              state = reloaded.state;
              if (action === 'complete') {
                cloned = state.tasks.find((t) => !prevIds.has(t.id)) ?? null;
              }
              focusTimer?.refreshTaskLabel();
              render();
            }
            succeeded = true;
          })
          .catch(() => {
            // Fall through to local update if IPC fails
          });
        saveChain = job;
        await job;
        if (succeeded) {
          announce(
            action === 'complete'
              ? cloned
                ? `Görev tamamlandı ve sonraki (${cloned.due}) oluşturuldu.`
                : 'Görev tamamlandı.'
              : action === 'snooze15'
                ? 'Görev 15 dakika ertelendi.'
                : 'Görev 1 saat ertelendi.',
          );
          if (action === 'complete') {
            announceUnlockedDependents(taskId);
          }
          return;
        }
      }
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) return;
      if (action === 'complete') {
        toggleTaskCompleted(taskId);
      } else {
        const addMin = action === 'snooze60' ? 60 : 15;
        task.snoozedUntil = new Date(Date.now() + addMin * 60_000).toISOString();
        task.notifiedAt = null;
        stampUpdated(task);
        persistState();
        render();
        announce(`"${task.title}" ${addMin} dakika ertelendi.`);
      }
    },
  });

  onboardingWizard = createOnboardingWizard({
    getState: () => state,
    isDesktopIntegration: desktop && !isMobile,
    isMobileMode: () => isMobile || document.documentElement.classList.contains('is-mobile'),
    onApply: ({ userName, lists, tasks, settingsPatch }) => {
      const now = Date.now();
      state.onboarding = { completed: true, userName };
      state.lists = lists.map((l) => ({ ...l, updatedAt: now }));
      state.tasks = tasks.map((t) => ({ ...t, updatedAt: now }));
      Object.assign(state.settings, settingsPatch);
      stampSettingsUpdated(now);
      persistState();
      focusTimer.syncSettings();
      render();
      announce('Kurulum tamamlandı. WillDo kullanıma hazır.');
    },
    onImportBackup: async () => {
      const res = await handleImportBackup();
      if (res.ok) {
        state.onboarding.completed = true;
        persistState();
      }
      return res.ok;
    },
    onSkip: () => {
      state.onboarding.completed = true;
      persistState();
      render();
      announce('Kurulum atlandı.');
    },
  });

  settingsDialog = createSettingsDialog({
    getState: () => state,
    isDesktopIntegration: desktop && !isMobile,
    isMobileMode: () => isMobile || document.documentElement.classList.contains('is-mobile'),
    syncManager,
    beforeSyncAction: () => flushPersistNow({ skipSync: true }),
    onSyncDataMerged: (remoteData) => applySyncedData(remoteData),
    onUpdateState: (mutator) => {
      const beforeShared = sharedSettingsSnapshot(state);
      mutator(state);
      if (sharedSettingsSnapshot(state) !== beforeShared) {
        stampSettingsUpdated();
      }
      applyAppearance();
      persistState();
      focusTimer.syncSettings();
      render();
    },
    onImportBackup: handleImportBackup,
    onReopenWizard: () => onboardingWizard.open({ isReopen: true }),
    onInstallUpdate: (info, opts) => runInAppUpdate(info, opts),
  });

  commandPalette = createCommandPalette({
    getState: () => state,
    isDesktopMode: desktop && !isMobile,
    isMobileMode: () => isMobile || document.documentElement.classList.contains('is-mobile'),
    isAlwaysOnTop: () => isAlwaysOnTop,
    isSyncConnected: () => Boolean(syncManager?.getStatus()?.connected),
    onSyncNow: async () => {
      if (!syncManager?.getStatus()?.connected) {
        settingsDialog.open('sync');
        return;
      }
      const res = await syncManager.syncNow('manual');
      if (res?.ok) {
        showUndoBar('Eşitleme tamamlandı.', { showUndoButton: false });
        announce('Eşitleme tamamlandı.');
      }
    },
    onOpenSyncSettings: () => settingsDialog.open('sync'),
    onNewTask: () => openTaskDialog(null),
    onToggleFocus: () => focusTimer.toggleBar(),
    onOpenStats: () => focusTimer.openStats(),
    onTogglePin: () => togglePinWindow(),
    onOpenSettings: () => settingsDialog.open('general'),
    onExportBackup: async () => {
      try {
        const res = await exportData(state);
        if (res?.exported) {
          showInfoNotice(res.path ? `Yedek kaydedildi: ${res.path}` : 'Yedek dışa aktarıldı.', 'info');
        }
      } catch {
        showInfoNotice('Yedek dışa aktarılamadı.', 'warn');
      }
    },
    onCheckUpdates: () => runUpdateCheck({ quiet: false }),
    onOpenQuickAdd: () => openQuickAddWindow().catch(() => {}),
    onSwitchSkin: (skinId) => {
      const applied = applySkin(skinId);
      state.settings.skin = applied;
      stampSettingsUpdated();
      persistState();
      const meta = SKINS.find((s) => s.id === applied);
      const msg = `Tema değiştirildi: ${meta?.label || applied}`;
      showUndoBar(msg, { showUndoButton: false });
      announce(msg);
    },
    onToggleDensity: () => {
      const next = state.settings.density === 'compact' ? 'comfortable' : 'compact';
      state.settings.density = applyDensity(next);
      stampSettingsUpdated();
      persistState();
      render();
      const msg = next === 'compact' ? 'Kompakt görünüm etkin.' : 'Rahat görünüm etkin.';
      showUndoBar(msg, { showUndoButton: false });
      announce(msg);
    },
    onOpenTemplates: () => templatesDialog?.open(),
    onToggleSelectMode: () => {
      const active = bulkController?.toggleSelectionMode();
      syncSelectModeButton();
      render();
      announce(active ? 'Çoklu seçim modu açıldı.' : 'Çoklu seçim modu kapatıldı.');
    },
    onSelectView: (viewId) => selectView(viewId, { type: 'id', id: 'view-title' }),
    onOpenTask: (taskId) => {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) return;
      const targetView = task.completed
        ? 'completed'
        : state.lists.some((l) => l.id === task.listId)
          ? `list:${task.listId}`
          : 'all';
      selectView(targetView);
      openTaskDialog(taskId);
    },
    onRestoreFocus: (target) => restoreFocusTarget(target),
  });

  bindEvents();
  initToolbarTitleObserver();
  render();

  // Android Share Sheet & Quick Settings Tile receivers
  window.addEventListener('willdo:shared-text', (e) => {
    const text = typeof e?.detail === 'string' ? e.detail : e?.detail?.text || '';
    handleIncomingIntent({ type: 'shared-text', text });
  });
  window.addEventListener('willdo:quick-add', () => {
    handleIncomingIntent({ type: 'quick-add' });
  });
  if (window.__WILLDO_PENDING_INTENT__) {
    const pending = window.__WILLDO_PENDING_INTENT__;
    delete window.__WILLDO_PENDING_INTENT__;
    handleIncomingIntent(pending);
  }

  if (init.recoveredFromBackup) {
    showInfoNotice('Veri dosyası bozulmuştu; son yedekten (.bak) otomatik kurtarıldı.', 'warn');
  } else if (init.migratedFromV1) {
    showInfoNotice('Önceki sürümdeki (v1) görevleriniz yeni v2 biçimine başarıyla taşındı.', 'info');
  } else if (init.error) {
    showInfoNotice(init.error, 'warn');
  }

  // Subscribe to Tauri desktop/mobile events & sync native window state
  if (desktop) {
    if (!isMobile) {
      try {
        const winState = await getWindowState();
        applyMaximizedState(winState.maximized);
        applyPinState(winState.alwaysOnTop);
      } catch {
        // Safe fallback when window state command is unavailable
      }

      await onWindowResized(({ maximized }) => {
        applyMaximizedState(maximized);
      });
    }

    await listenEvent('data:updated', (payload) => {
      const source = payload?.source;
      if (source === 'main') return;
      saveChain = saveChain
        .then(() => reloadDesktopState())
        .then((reloaded) => {
          if (reloaded) {
            state = reloaded.state;
            syncManager?.setIntervalMode(state.settings.syncIntervalMode);
            applyAppearance();
            focusTimer.syncSettings();
            render();
            settingsDialog?.refreshSync();
            if (source !== 'sync') {
              syncManager?.schedulePush();
            }
          }
        })
        .catch(() => {
          // Ignore transient reload error
        });
    });

    await listenEvent('reminder:due', (payload) => {
      reminderManager.pushReminder(payload);
    });

    await listenEvent('notification:test-fired', (payload) => {
      if (payload?.ok === false) {
        const msg = payload.error || 'Test bildirimi gönderilemedi.';
        showInfoNotice(msg, 'warn');
        announce(msg);
      } else {
        playNotificationChime();
        const msg = 'Test bildirimi gönderildi.';
        showUndoBar(msg, { showUndoButton: false });
        announce(msg);
      }
    });

    await listenEvent('nav:open-focus', () => {
      focusTimer.openForTask(null);
    });

    await listenEvent('update:progress', (payload) => {
      const stage = payload?.stage || 'downloading';
      let percent = null;
      if (typeof payload?.percent === 'number' && Number.isFinite(payload.percent)) {
        percent = Math.max(0, Math.min(100, Math.round(payload.percent)));
      } else if (
        typeof payload?.downloaded === 'number' &&
        typeof payload?.total === 'number' &&
        payload.total > 0
      ) {
        percent = Math.max(0, Math.min(100, Math.round((payload.downloaded / payload.total) * 100)));
      }
      const label =
        stage === 'verifying'
          ? 'SHA-256 doğrulanıyor…'
          : percent !== null
            ? `%${percent} · İndiriliyor…`
            : 'İndiriliyor…';
      setUpdateProgressUi({
        visible: true,
        percent: stage === 'verifying' ? 100 : percent,
        label,
      });
      if (typeof activeSettingsUpdateTextCb === 'function') {
        activeSettingsUpdateTextCb(label);
      }
    });

    try {
      await syncManager.refreshStatus();
    } catch {
      // Keep disconnected default if sync status unavailable
    }
    syncManager.startLifecycleListeners();

    if (state.settings.checkUpdatesOnStartup === true) {
      runUpdateCheck({ quiet: true });
    }
  } else {
    reminderManager.start();
  }

  if (init.isFirstRun && !state.onboarding.completed) {
    onboardingWizard.open({ isReopen: false });
  }
}

bootstrap();
