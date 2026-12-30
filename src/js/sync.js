/*
 * WillDo — Visibility-Aware Adaptive ETag GitHub Secret Gist Live Sync Manager
 * Handles status caching, in-flight guarding with 1 trailing rerun,
 * 5000 ms edit debounce, adaptive background polling (paused when hidden/offline),
 * quiet startup sync, and >= 15000 ms focus/visibility pull.
 */

import { syncGetStatus, syncNow as storageSyncNow } from './storage.js';

const PUSH_DEBOUNCE_MS = 5000;
const LIFECYCLE_THROTTLE_MS = 15000;
const UNCHANGED_POLLS_PER_STEP = 2;

export const ADAPTIVE_INTERVALS = {
  balanced: [30_000, 120_000, 300_000], // 30s active -> 2m idle -> 5m quiet
  fast: [15_000, 60_000, 120_000],      // 15s active -> 1m idle -> 2m quiet
  manual: [],                           // zero polling
};

function normalizeIntervalMode(mode) {
  return Object.prototype.hasOwnProperty.call(ADAPTIVE_INTERVALS, mode) ? mode : 'balanced';
}

function isPageVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function isDeviceOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function emptyStatus() {
  return {
    connected: false,
    githubLogin: '',
    gistId: '',
    lastSyncAt: null,
    maskedToken: '',
  };
}

function pickStatus(raw) {
  return {
    connected: Boolean(raw?.connected),
    githubLogin: typeof raw?.githubLogin === 'string' ? raw.githubLogin : '',
    gistId: typeof raw?.gistId === 'string' ? raw.gistId : '',
    lastSyncAt: raw?.lastSyncAt ?? null,
    maskedToken: typeof raw?.maskedToken === 'string' ? raw.maskedToken : '',
  };
}

export function createSyncManager({
  onStatusChange = () => {},
  onDataMerged = () => {},
  onError = () => {},
  beforeSync = null,
  initialIntervalMode = 'balanced',
} = {}) {
  let status = emptyStatus();
  let intervalMode = normalizeIntervalMode(initialIntervalMode);
  let backoffStep = 0;
  let unchangedPolls = 0;
  let inFlight = false;
  let pendingRerun = false;
  let pushTimer = null;
  let pollTimer = null;
  let lastAttemptAt = 0;
  let disposed = false;
  let lifecycleActive = false;
  let cleanupListeners = [];

  function emitStatus() {
    onStatusChange({ ...status, syncing: inFlight, intervalMode });
  }

  function clearPushTimer() {
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
  }

  function clearPollTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function resetBackoff() {
    backoffStep = 0;
    unchangedPolls = 0;
  }

  function getNextPollDelayMs() {
    if (disposed || !status.connected || intervalMode === 'manual') return null;
    if (!isPageVisible() || !isDeviceOnline()) return null;
    const steps = ADAPTIVE_INTERVALS[intervalMode];
    if (!steps || steps.length === 0) return null;
    return steps[Math.min(backoffStep, steps.length - 1)];
  }

  function scheduleNextPoll() {
    clearPollTimer();
    if (!lifecycleActive) return;
    const delay = getNextPollDelayMs();
    if (delay === null) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (disposed || !status.connected || intervalMode === 'manual') return;
      if (!isPageVisible() || !isDeviceOnline()) return;
      syncNow('poll');
    }, delay);
  }

  function setIntervalMode(mode) {
    const next = normalizeIntervalMode(mode);
    if (intervalMode === next) return intervalMode;
    intervalMode = next;
    resetBackoff();
    scheduleNextPoll();
    emitStatus();
    return intervalMode;
  }

  function setStatus(nextRaw) {
    const wasConnected = status.connected;
    status = pickStatus(nextRaw);
    if (!status.connected) {
      clearPushTimer();
      clearPollTimer();
      pendingRerun = false;
      resetBackoff();
    } else if (!wasConnected) {
      resetBackoff();
      scheduleNextPoll();
    }
    emitStatus();
    return { ...status, syncing: inFlight, intervalMode };
  }

  async function refreshStatus() {
    if (disposed) return { ...status, syncing: inFlight, intervalMode };
    const res = await syncGetStatus();
    status = pickStatus(res);
    if (!status.connected) {
      clearPushTimer();
      clearPollTimer();
      resetBackoff();
    }
    emitStatus();
    return { ...status, syncing: inFlight, intervalMode };
  }

  async function syncNow(reason = 'manual') {
    if (disposed) return { ok: false, skipped: true };
    if (!status.connected && reason !== 'manual') {
      return { ok: false, skipped: true };
    }
    if (reason !== 'manual' && !isDeviceOnline()) {
      clearPollTimer();
      return { ok: false, skipped: true, offline: true };
    }
    if (reason === 'poll' && !isPageVisible()) {
      clearPollTimer();
      return { ok: false, skipped: true, hidden: true };
    }
    if (inFlight) {
      pendingRerun = true;
      return { ok: false, queued: true };
    }

    clearPushTimer();
    clearPollTimer();
    inFlight = true;
    lastAttemptAt = Date.now();
    emitStatus();

    let result;
    try {
      if (typeof beforeSync === 'function') {
        await beforeSync();
      }
      if (disposed) return { ok: false, skipped: true };
      result = await storageSyncNow();
      if (disposed) return { ok: false, skipped: true };
      if (result?.status) {
        status = pickStatus(result.status);
      } else if (result?.lastSyncAt !== null && result?.lastSyncAt !== undefined) {
        status = { ...status, lastSyncAt: result.lastSyncAt };
      }

      if (result?.ok) {
        if (result.lastSyncAt === null || result.lastSyncAt === undefined) {
          status = { ...status, lastSyncAt: new Date().toISOString() };
        }
        if (result.merged && result.data) {
          resetBackoff();
          await onDataMerged(result.data, result);
        } else if (reason === 'edit' || reason === 'manual' || reason === 'online') {
          resetBackoff();
        } else if (reason === 'poll') {
          const steps = ADAPTIVE_INTERVALS[intervalMode];
          if (steps && steps.length > 0) {
            unchangedPolls += 1;
            if (unchangedPolls >= UNCHANGED_POLLS_PER_STEP) {
              unchangedPolls = 0;
              backoffStep = Math.min(backoffStep + 1, steps.length - 1);
            }
          }
        }
      } else if (result?.error) {
        onError(result.error, { reason, silent: reason !== 'manual' });
      }
    } catch {
      const msg = 'Eşitleme şu anda tamamlanamadı. İnternet bağlantınızı kontrol edin.';
      result = { ok: false, merged: false, error: msg };
      onError(msg, { reason, silent: reason !== 'manual' });
    } finally {
      inFlight = false;
      emitStatus();
      scheduleNextPoll();
    }

    if (pendingRerun && !disposed && status.connected) {
      pendingRerun = false;
      Promise.resolve().then(() => {
        if (!disposed && status.connected) {
          syncNow('queued');
        }
      });
    }

    return result;
  }

  function schedulePush() {
    if (disposed || !status.connected) return;
    resetBackoff();
    clearPushTimer();
    clearPollTimer();
    if (!isDeviceOnline()) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      if (!disposed && status.connected && isDeviceOnline()) {
        syncNow('edit');
      }
    }, PUSH_DEBOUNCE_MS);
  }

  function clearListeners() {
    lifecycleActive = false;
    for (const fn of cleanupListeners) {
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }
    cleanupListeners = [];
  }

  function startLifecycleListeners() {
    clearListeners();
    if (disposed) return;
    lifecycleActive = true;

    if (status.connected && isDeviceOnline()) {
      syncNow('startup');
    } else {
      scheduleNextPoll();
    }

    const maybePull = (reason) => {
      if (disposed || !status.connected || !isDeviceOnline() || !isPageVisible()) return;
      if (Date.now() - lastAttemptAt < LIFECYCLE_THROTTLE_MS) {
        scheduleNextPoll();
        return;
      }
      syncNow(reason);
    };

    const onVisibility = () => {
      if (isPageVisible()) {
        maybePull('visibility');
      } else {
        clearPollTimer();
        if (pushTimer !== null) {
          clearPushTimer();
          if (!disposed && status.connected && isDeviceOnline()) {
            syncNow('background');
          }
        }
      }
    };
    const onFocus = () => {
      maybePull('focus');
    };
    const onOffline = () => {
      clearPollTimer();
      clearPushTimer();
    };
    const onOnline = () => {
      if (disposed || !status.connected) return;
      resetBackoff();
      syncNow('online');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    cleanupListeners.push(() => document.removeEventListener('visibilitychange', onVisibility));
    cleanupListeners.push(() => window.removeEventListener('focus', onFocus));
    cleanupListeners.push(() => window.removeEventListener('offline', onOffline));
    cleanupListeners.push(() => window.removeEventListener('online', onOnline));
  }

  function dispose() {
    disposed = true;
    clearPushTimer();
    clearPollTimer();
    pendingRerun = false;
    clearListeners();
  }

  return {
    getStatus: () => ({ ...status, syncing: inFlight, intervalMode }),
    getIntervalMode: () => intervalMode,
    getNextPollDelayMs,
    getBackoffStep: () => backoffStep,
    setIntervalMode,
    setStatus,
    refreshStatus,
    syncNow,
    schedulePush,
    startLifecycleListeners,
    dispose,
  };
}
