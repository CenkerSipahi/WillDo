/*
 * WillDo — In-App Reminder & Snooze Banner (Opaque content surface, NOT .glass)
 * Works seamlessly from Rust scheduler's `reminder:due` event AND a 30s browser fallback checker.
 */

import { isValidIsoDate, isValidTime } from './schema.js';
import { announce, formatShortDate } from './dom.js';

let sharedAudioCtx = null;

function getChimeAudioContext() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function scheduleChimeNotes(ctx) {
  const now = ctx.currentTime;
  const notes = [
    { freq: 659.25, start: 0, duration: 0.24, peak: 0.12 },
    { freq: 987.77, start: 0.11, duration: 0.24, peak: 0.1 },
  ];
  for (const note of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(note.freq, now + note.start);

    gain.gain.setValueAtTime(0.0001, now + note.start);
    gain.gain.exponentialRampToValueAtTime(note.peak, now + note.start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down contexts
      }
    };
    osc.start(now + note.start);
    osc.stop(now + note.start + note.duration + 0.02);
  }
}

/**
 * Play a gentle two-note harmonic bell chime (E5 -> B5, ~0.35s, gain ~0.12)
 * using zero-dependency Web Audio API.
 */
export function playNotificationChime() {
  try {
    const ctx = getChimeAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') scheduleChimeNotes(ctx);
        })
        .catch(() => {});
      return;
    }
    if (ctx.state === 'running') {
      scheduleChimeNotes(ctx);
    }
  } catch {
    // Ignore audio errors when Web Audio is unavailable or blocked
  }
}

window.addEventListener('pagehide', () => {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    sharedAudioCtx.close().catch(() => {});
    sharedAudioCtx = null;
  }
});

function getLocalTriggerMs(task) {
  if (task.snoozedUntil) {
    const ms = Date.parse(task.snoozedUntil);
    return Number.isFinite(ms) ? ms : null;
  }
  if (!isValidIsoDate(task.due) || !isValidTime(task.dueTime)) {
    return null;
  }
  const [y, m, d] = task.due.split('-').map(Number);
  const [hh, mm] = task.dueTime.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

export function createReminderManager({ getState, onAction, onMarkNotified, isDesktopMode }) {
  const bannerEl = document.getElementById('reminder-banner');
  const titleEl = document.getElementById('reminder-banner-title');
  const metaEl = document.getElementById('reminder-banner-meta');
  const snooze15Btn = document.getElementById('btn-reminder-snooze-15');
  const snooze60Btn = document.getElementById('btn-reminder-snooze-60');
  const completeBtn = document.getElementById('btn-reminder-complete');
  const dismissBtn = document.getElementById('btn-reminder-dismiss');

  let activeReminder = null;
  let queue = [];
  let deferredQueue = [];
  let quietMode = false;
  let intervalId = null;

  function renderBanner() {
    if (!bannerEl) return;
    if (!activeReminder) {
      bannerEl.hidden = true;
      return;
    }
    titleEl.textContent = activeReminder.title || 'Görev hatırlatıcısı';
    const parts = [];
    if (isValidIsoDate(activeReminder.due)) parts.push(formatShortDate(activeReminder.due));
    if (isValidTime(activeReminder.dueTime)) parts.push(activeReminder.dueTime);
    metaEl.textContent = parts.length > 0 ? `Hatırlatma · ${parts.join(' ')}` : 'Hatırlatma zamanı geldi';
    bannerEl.hidden = false;
  }

  function chimeIfEnabled() {
    if (getState()?.settings?.notificationsEnabled !== false) {
      playNotificationChime();
    }
  }

  function showNext() {
    activeReminder = queue.shift() ?? null;
    renderBanner();
    if (activeReminder) {
      chimeIfEnabled();
      announce(`Hatırlatma: ${activeReminder.title}`);
    }
  }

  function pushReminder(payload) {
    if (!payload?.taskId) return;
    if (activeReminder?.taskId === payload.taskId) return;
    if (queue.some((q) => q.taskId === payload.taskId)) return;
    if (deferredQueue.some((q) => q.taskId === payload.taskId)) return;

    const item = {
      taskId: payload.taskId,
      title: payload.title || 'Görev',
      due: payload.due || '',
      dueTime: payload.dueTime || '',
    };

    if (quietMode) {
      deferredQueue.push(item);
      return;
    }

    if (!activeReminder) {
      activeReminder = item;
      renderBanner();
      chimeIfEnabled();
      announce(`Hatırlatma: ${item.title}`);
    } else {
      queue.push(item);
    }
  }

  function setQuietMode(active) {
    const next = Boolean(active);
    if (quietMode === next) return;
    quietMode = next;
    if (!quietMode && deferredQueue.length > 0) {
      const pending = deferredQueue.splice(0, deferredQueue.length);
      for (const item of pending) {
        pushReminder(item);
      }
    }
  }

  async function handleAction(action) {
    if (!activeReminder) return;
    const taskId = activeReminder.taskId;
    await onAction(taskId, action);
    showNext();
  }

  function checkBrowserReminders() {
    if (isDesktopMode) return;
    const state = getState();
    if (!state?.settings?.notificationsEnabled) return;
    const now = Date.now();
    const dueItems = [];

    for (const task of state.tasks) {
      if (task.completed || task.bucket === 'fridge') continue;
      const triggerMs = getLocalTriggerMs(task);
      if (triggerMs === null || now < triggerMs) continue;

      if (task.notifiedAt) {
        const notifiedMs = Date.parse(task.notifiedAt);
        if (Number.isFinite(notifiedMs) && notifiedMs >= triggerMs) continue;
      }

      dueItems.push(task);
    }

    if (dueItems.length > 0) {
      const nowIso = new Date(now).toISOString();
      onMarkNotified(dueItems.map((t) => t.id), nowIso);
      for (const task of dueItems) {
        pushReminder({
          taskId: task.id,
          title: task.title,
          due: task.due,
          dueTime: task.dueTime,
        });
      }
    }
  }

  snooze15Btn?.addEventListener('click', () => handleAction('snooze15'));
  snooze60Btn?.addEventListener('click', () => handleAction('snooze60'));
  completeBtn?.addEventListener('click', () => handleAction('complete'));
  dismissBtn?.addEventListener('click', () => showNext());

  return {
    pushReminder,
    setQuietMode,
    start() {
      if (isDesktopMode || intervalId) return;
      checkBrowserReminders();
      intervalId = setInterval(checkBrowserReminders, 30_000);
    },
    stop() {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    },
    removeTask(taskId) {
      queue = queue.filter((q) => q.taskId !== taskId);
      deferredQueue = deferredQueue.filter((q) => q.taskId !== taskId);
      if (activeReminder?.taskId === taskId) {
        showNext();
      }
    },
  };
}
