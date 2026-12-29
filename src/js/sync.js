/*
 * WillDo — Debounced GitHub Secret Gist Auto-Sync Manager
 * Handles status caching, in-flight guarding with 1 trailing rerun,
 * 5000 ms edit debounce, quiet startup sync, and >= 15000 ms focus/visibility pull.
 */

import { syncGetStatus, syncNow as storageSyncNow } from './storage.js';

const PUSH_DEBOUNCE_MS = 5000;
const LIFECYCLE_THROTTLE_MS = 15000;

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
} = {}) {
  let status = emptyStatus();
  let inFlight = false;
  let pendingRerun = false;
  let pushTimer = null;
  let lastAttemptAt = 0;
  let disposed = false;
  let cleanupListeners = [];

  function emitStatus() {
    onStatusChange({ ...status, syncing: inFlight });
  }

  function clearPushTimer() {
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
  }

  function setStatus(nextRaw) {
    status = pickStatus(nextRaw);
    if (!status.connected) {
      clearPushTimer();
      pendingRerun = false;
    }
    emitStatus();
    return { ...status, syncing: inFlight };
  }

  async function refreshStatus() {
    if (disposed) return { ...status, syncing: inFlight };
    const res = await syncGetStatus();
    status = pickStatus(res);
    emitStatus();
    return { ...status, syncing: inFlight };
  }

  async function syncNow(reason = 'manual') {
    if (disposed) return { ok: false, skipped: true };
    if (!status.connected && reason !== 'manual') {
      return { ok: false, skipped: true };
    }
    if (inFlight) {
      pendingRerun = true;
      return { ok: false, queued: true };
    }

    clearPushTimer();
    inFlight = true;
    lastAttemptAt = Date.now();
    emitStatus();

    let result;
    try {
      result = await storageSyncNow();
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
          await onDataMerged(result.data, result);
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
    clearPushTimer();
    pushTimer = setTimeout(() => {
      pushTimer = null;
      if (!disposed && status.connected) {
        syncNow('edit');
      }
    }, PUSH_DEBOUNCE_MS);
  }

  function clearListeners() {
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

    if (status.connected) {
      syncNow('startup');
    }

    const maybePull = (reason) => {
      if (disposed || !status.connected) return;
      if (Date.now() - lastAttemptAt < LIFECYCLE_THROTTLE_MS) return;
      syncNow(reason);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybePull('visibility');
      } else if (document.visibilityState === 'hidden' && pushTimer !== null) {
        clearPushTimer();
        if (!disposed && status.connected) {
          syncNow('background');
        }
      }
    };
    const onFocus = () => {
      maybePull('focus');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    cleanupListeners.push(() => document.removeEventListener('visibilitychange', onVisibility));
    cleanupListeners.push(() => window.removeEventListener('focus', onFocus));
  }

  function dispose() {
    disposed = true;
    clearPushTimer();
    pendingRerun = false;
    clearListeners();
  }

  return {
    getStatus: () => ({ ...status, syncing: inFlight }),
    setStatus,
    refreshStatus,
    syncNow,
    schedulePush,
    startLifecycleListeners,
    dispose,
  };
}
