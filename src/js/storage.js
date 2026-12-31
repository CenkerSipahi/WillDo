/*
 * WillDo — Storage & Desktop IPC Adapter
 * Automatically switches between Tauri v2 IPC (desktop) and localStorage (browser preview).
 */

import {
  defaultState,
  formatLocalDate,
  normalizeState,
  normalizeV1ToV2,
} from './schema.js';

export const LEGACY_V1_KEY = 'willdo_state_v1';
export const BROWSER_V2_KEY = 'willdo_state_v2';
const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MiB safety cap

export function isDesktop() {
  return Boolean(globalThis.window?.__TAURI__?.core?.invoke);
}

export async function invokeTauri(cmd, args = {}) {
  const invoke = globalThis.window?.__TAURI__?.core?.invoke;
  if (!invoke) {
    throw new Error(`Tauri IPC unavailable for command: ${cmd}`);
  }
  return invoke(cmd, args);
}

export async function listenEvent(eventName, handler) {
  const listen = globalThis.window?.__TAURI__?.event?.listen;
  if (!listen) return () => {};
  return listen(eventName, (event) => {
    handler(event?.payload);
  });
}

function readLegacyV1FromLocalStorage() {
  try {
    const raw = localStorage.getItem(LEGACY_V1_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!Array.isArray(parsed.lists) && !Array.isArray(parsed.tasks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function loadInitialState() {
  if (isDesktop()) {
    try {
      const res = await invokeTauri('load_data');
      if (res?.exists && res.data) {
        return {
          state: normalizeState(res.data),
          isFirstRun: false,
          recoveredFromBackup: Boolean(res.recoveredFromBackup),
          migratedFromV1: false,
          error: null,
        };
      }

      // data.json does not exist yet: check legacy localStorage v1 migration (non-destructive)
      const legacy = readLegacyV1FromLocalStorage();
      if (legacy) {
        const migrated = normalizeV1ToV2(legacy);
        await saveStateToStorage(migrated);
        return {
          state: migrated,
          isFirstRun: false,
          recoveredFromBackup: false,
          migratedFromV1: true,
          error: null,
        };
      }

      return {
        state: defaultState({ includeSamples: true, onboardingCompleted: false }),
        isFirstRun: true,
        recoveredFromBackup: false,
        migratedFromV1: false,
        error: null,
      };
    } catch {
      return {
        state: defaultState({ includeSamples: true, onboardingCompleted: true }),
        isFirstRun: false,
        recoveredFromBackup: false,
        migratedFromV1: false,
        error: 'Masaüstü veri dosyası okunamadı.',
      };
    }
  }

  // Browser preview mode
  try {
    const rawV2 = localStorage.getItem(BROWSER_V2_KEY);
    if (rawV2) {
      return {
        state: normalizeState(JSON.parse(rawV2)),
        isFirstRun: false,
        recoveredFromBackup: false,
        migratedFromV1: false,
        error: null,
      };
    }
    const legacy = readLegacyV1FromLocalStorage();
    if (legacy) {
      const migrated = normalizeV1ToV2(legacy);
      localStorage.setItem(BROWSER_V2_KEY, JSON.stringify(migrated));
      return {
        state: migrated,
        isFirstRun: false,
        recoveredFromBackup: false,
        migratedFromV1: true,
        error: null,
      };
    }
  } catch {
    // Fall through to clean default state
  }

  return {
    state: defaultState({ includeSamples: true, onboardingCompleted: false }),
    isFirstRun: true,
    recoveredFromBackup: false,
    migratedFromV1: false,
    error: null,
  };
}

export async function reloadDesktopState() {
  if (!isDesktop()) return null;
  const res = await invokeTauri('load_data');
  if (!res?.exists || !res.data) return null;
  return {
    state: normalizeState(res.data),
    recoveredFromBackup: Boolean(res.recoveredFromBackup),
  };
}

export async function saveStateToStorage(stateObj) {
  if (isDesktop()) {
    await invokeTauri('save_data', { data: stateObj });
    return true;
  }
  localStorage.setItem(BROWSER_V2_KEY, JSON.stringify(stateObj));
  return true;
}

export async function addQuickTaskIPC(payload) {
  if (!isDesktop()) {
    throw new Error('Quick-add IPC requires desktop mode.');
  }
  const normalized = { ...payload };
  if (normalized.estimateMin === undefined || normalized.estimateMin === null || normalized.estimateMin === '') {
    delete normalized.estimateMin;
  } else {
    normalized.estimateMin = Math.max(1, Math.min(1440, Math.round(Number(normalized.estimateMin))));
  }
  return invokeTauri('add_quick_task', normalized);
}

export async function setFocusQuietActive(active) {
  if (!isDesktop()) return false;
  try {
    return await invokeTauri('set_focus_quiet_active', { active: Boolean(active) });
  } catch {
    return false;
  }
}

export async function getDataPath() {
  if (!isDesktop()) {
    return `Tarayıcı localStorage (${BROWSER_V2_KEY})`;
  }
  try {
    return await invokeTauri('get_data_path');
  } catch {
    return 'Yol alınamadı';
  }
}

export async function exportData(currentState) {
  if (isDesktop()) {
    return invokeTauri('export_data_dialog');
  }
  const filename = `willdo-yedek-${formatLocalDate(new Date())}.json`;
  const blob = new Blob([JSON.stringify(currentState, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { exported: true, path: filename };
}

export function importData() {
  if (isDesktop()) {
    return invokeTauri('import_data_dialog');
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);

    const cleanup = () => input.remove();

    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve({ imported: false });
        return;
      }
      if (file.size > MAX_IMPORT_BYTES) {
        resolve({ imported: false, error: 'Dosya boyutu 10 MB sınırını aşıyor.' });
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') {
          resolve({ imported: false, error: 'Geçersiz yedek dosyası.' });
          return;
        }
        const isV1 = !parsed.schemaVersion || parsed.schemaVersion === 1;
        const normalized = isV1 ? normalizeV1ToV2(parsed) : normalizeState(parsed);
        localStorage.setItem(BROWSER_V2_KEY, JSON.stringify(normalized));
        resolve({ imported: true, data: normalized, migratedFromV1: isV1 });
      } catch {
        resolve({ imported: false, error: 'JSON dosyası okunamadı.' });
      }
    });

    input.addEventListener('cancel', () => {
      cleanup();
      resolve({ imported: false });
    });

    input.click();
  });
}

export async function setReminderAction(taskId, action) {
  if (isDesktop()) {
    return invokeTauri('set_reminder_action', { taskId, action });
  }
  return null;
}

export async function syncAutostart(enabled) {
  if (!isDesktop()) return { enabled: false, unavailable: true };
  return invokeTauri('sync_autostart', { enabled: Boolean(enabled) });
}

export async function syncGlobalShortcut(accelerator) {
  if (!isDesktop()) return { ok: false, activeShortcut: accelerator, error: 'Yalnızca masaüstü uygulamasında kullanılabilir.' };
  return invokeTauri('sync_global_shortcut', { accelerator });
}

export async function getNotificationPermission() {
  if (!isDesktop()) {
    if (typeof Notification !== 'undefined') {
      const state = Notification.permission === 'granted'
        ? 'granted'
        : Notification.permission === 'denied'
          ? 'denied'
          : 'prompt';
      return { state, granted: state === 'granted' };
    }
    return { state: 'unavailable', granted: false };
  }
  try {
    const res = await invokeTauri('get_notification_permission');
    const state = typeof res?.state === 'string' ? res.state : res?.granted ? 'granted' : 'prompt';
    return { state, granted: Boolean(res?.granted ?? state === 'granted') };
  } catch {
    return { state: 'unavailable', granted: false };
  }
}

export async function requestNotificationPermission() {
  if (!isDesktop()) {
    if (typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function') {
      try {
        const perm = await Notification.requestPermission();
        const state = perm === 'granted' ? 'granted' : perm === 'denied' ? 'denied' : 'prompt';
        return { state, granted: state === 'granted' };
      } catch {
        return { state: 'unavailable', granted: false };
      }
    }
    return { state: 'unavailable', granted: false };
  }
  try {
    const res = await invokeTauri('request_notification_permission');
    const state = typeof res?.state === 'string' ? res.state : res?.granted ? 'granted' : 'prompt';
    return { state, granted: Boolean(res?.granted ?? state === 'granted') };
  } catch (err) {
    return {
      state: 'unavailable',
      granted: false,
      error: formatIpcError(err, 'Bildirim izni istenemedi.'),
    };
  }
}

export async function testNotification(delaySecs = 0) {
  if (!isDesktop()) {
    return { sent: false, error: 'Bildirim testi masaüstü veya Android uygulamasında çalışır.' };
  }
  const safeDelay = Math.max(0, Math.min(60, Math.round(Number(delaySecs) || 0)));
  return invokeTauri('test_notification', { delaySecs: safeDelay });
}

export async function openQuickAddWindow() {
  if (!isDesktop()) return;
  await invokeTauri('open_quick_add');
}

export async function hideQuickAddWindow() {
  if (!isDesktop()) return;
  await invokeTauri('hide_quick_add');
}

export async function showMainWindow(section) {
  if (!isDesktop()) return;
  await invokeTauri('show_main_window', section ? { section } : {});
}

function getCurrentTauriWindow() {
  try {
    const winApi = globalThis.window?.__TAURI__?.window;
    if (typeof winApi?.getCurrentWindow === 'function') {
      return winApi.getCurrentWindow();
    }
  } catch {
    // Ignore missing window plugin in restricted contexts
  }
  return null;
}

export async function getWindowState() {
  if (!isDesktop()) {
    return { maximized: false, alwaysOnTop: false };
  }
  try {
    const res = await invokeTauri('get_window_state');
    if (res && typeof res === 'object') {
      return {
        maximized: Boolean(res.maximized ?? res.isMaximized),
        alwaysOnTop: Boolean(res.alwaysOnTop ?? res.pinned),
      };
    }
  } catch {
    // Fallback to Tauri window API when custom command is unavailable
  }
  const win = getCurrentTauriWindow();
  let maximized = false;
  let alwaysOnTop = false;
  try {
    if (typeof win?.isMaximized === 'function') maximized = Boolean(await win.isMaximized());
  } catch {
    // Ignore
  }
  try {
    if (typeof win?.isAlwaysOnTop === 'function') alwaysOnTop = Boolean(await win.isAlwaysOnTop());
  } catch {
    // Ignore
  }
  return { maximized, alwaysOnTop };
}

export async function setAlwaysOnTop(enabled) {
  const next = Boolean(enabled);
  if (!isDesktop()) {
    return { alwaysOnTop: false, unavailable: true };
  }
  try {
    const res = await invokeTauri('set_always_on_top', { enabled: next });
    if (res && typeof res === 'object') {
      return { alwaysOnTop: Boolean(res.alwaysOnTop ?? res.enabled ?? next) };
    }
    return { alwaysOnTop: next };
  } catch {
    const win = getCurrentTauriWindow();
    if (typeof win?.setAlwaysOnTop === 'function') {
      await win.setAlwaysOnTop(next);
      return { alwaysOnTop: next };
    }
    throw new Error('Her zaman üstte ayarı güncellenemedi.');
  }
}

export async function windowMinimize() {
  if (!isDesktop()) return;
  const win = getCurrentTauriWindow();
  if (typeof win?.minimize === 'function') {
    await win.minimize();
  }
}

export async function windowToggleMaximize() {
  if (!isDesktop()) return false;
  const win = getCurrentTauriWindow();
  if (typeof win?.toggleMaximize === 'function') {
    await win.toggleMaximize();
    if (typeof win.isMaximized === 'function') {
      return Boolean(await win.isMaximized());
    }
  }
  return false;
}

export async function windowClose() {
  if (!isDesktop()) return;
  const win = getCurrentTauriWindow();
  if (typeof win?.close === 'function') {
    await win.close();
  }
}

export async function onWindowResized(cb) {
  if (!isDesktop() || typeof cb !== 'function') return () => {};
  const win = getCurrentTauriWindow();
  if (typeof win?.onResized !== 'function') return () => {};
  try {
    return await win.onResized(async () => {
      let maximized = false;
      try {
        if (typeof win.isMaximized === 'function') {
          maximized = Boolean(await win.isMaximized());
        }
      } catch {
        // Ignore
      }
      cb({ maximized });
    });
  } catch {
    return () => {};
  }
}

export async function checkForUpdates() {
  if (!isDesktop()) {
    return {
      updateAvailable: false,
      currentVersion: '0.2.3',
      latestVersion: '',
      releaseUrl: '',
      assetName: '',
      assetUrl: '',
      assetSize: null,
      checksumUrl: '',
      canInstallInApp: false,
      unavailable: true,
      error: 'Güncelleme kontrolü yalnızca masaüstü uygulamasında çalışır.',
    };
  }
  try {
    const res = await invokeTauri('check_for_updates');
    return {
      updateAvailable: Boolean(res?.updateAvailable),
      currentVersion: res?.currentVersion || '0.2.3',
      latestVersion: res?.latestVersion || '',
      releaseUrl: res?.releaseUrl || res?.htmlUrl || res?.url || '',
      assetName: res?.assetName || '',
      assetUrl: res?.assetUrl || '',
      assetSize: typeof res?.assetSize === 'number' ? res.assetSize : null,
      checksumUrl: res?.checksumUrl || '',
      canInstallInApp: Boolean(res?.canInstallInApp),
      error: res?.error || null,
    };
  } catch (err) {
    return {
      updateAvailable: false,
      currentVersion: '0.2.3',
      latestVersion: '',
      releaseUrl: '',
      assetName: '',
      assetUrl: '',
      assetSize: null,
      checksumUrl: '',
      canInstallInApp: false,
      error: typeof err === 'string' && err ? err : 'Güncellemeler şu anda kontrol edilemedi.',
    };
  }
}

export function triggerAndroidApkInstall(fileName) {
  if (typeof window?.WillDoAndroidUpdater?.installDownloadedUpdate !== 'function') {
    return 'unavailable';
  }
  if (typeof fileName !== 'string' || !fileName.trim()) {
    return 'invalid_file';
  }
  try {
    const result = window.WillDoAndroidUpdater.installDownloadedUpdate(fileName.trim());
    if (
      result === 'launched' ||
      result === 'needs_permission' ||
      result === 'not_found' ||
      result === 'invalid_file' ||
      result === 'error' ||
      result === 'unavailable'
    ) {
      return result;
    }
    return 'error';
  } catch {
    return 'error';
  }
}

export async function downloadAndInstallUpdate({ assetName, assetUrl, checksumUrl } = {}) {
  if (!isDesktop()) {
    return {
      ok: false,
      status: 'unavailable',
      error: 'Uygulama içi güncelleme yalnızca masaüstü ve Android uygulamasında çalışır.',
    };
  }
  try {
    const res = await invokeTauri('download_and_install_update', {
      assetName: typeof assetName === 'string' ? assetName : '',
      assetUrl: typeof assetUrl === 'string' ? assetUrl : '',
      checksumUrl: typeof checksumUrl === 'string' ? checksumUrl : '',
    });
    if (res?.platform === 'android' && res?.fileName) {
      const status = triggerAndroidApkInstall(res.fileName);
      return {
        ok: status === 'launched',
        status,
        fileName: res.fileName,
        platform: 'android',
        error:
          status === 'launched'
            ? null
            : status === 'needs_permission'
              ? 'Android yükleme izni gerekli.'
              : 'Kurulum penceresi açılamadı.',
      };
    }
    if (res?.platform === 'windows' && res?.launched) {
      return {
        ok: true,
        status: 'launched',
        fileName: res.fileName || '',
        platform: 'windows',
        error: null,
      };
    }
    return {
      ok: false,
      status: 'error',
      fileName: res?.fileName || '',
      platform: res?.platform || '',
      error: res?.error || 'Kurulum dosyası başlatılamadı.',
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      fileName: '',
      platform: '',
      error: formatIpcError(err, 'Güncelleme indirilemedi.'),
    };
  }
}

export async function openReleasePage(url = '') {
  const safeUrl = typeof url === 'string' ? url.trim() : '';
  if (!isDesktop()) {
    if (safeUrl && /^https:\/\//i.test(safeUrl)) {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      return { opened: true };
    }
    return { opened: false, error: 'Releases sayfası yalnızca masaüstü uygulamasında açılabilir.' };
  }
  try {
    const res = await invokeTauri('open_release_page', { url: safeUrl });
    return { opened: res?.opened !== false, error: res?.error || null };
  } catch (err) {
    return {
      opened: false,
      error: typeof err === 'string' && err ? err : 'Releases sayfası açılamadı.',
    };
  }
}

export const GITHUB_TOKEN_CREATE_URL =
  'https://github.com/settings/tokens/new?scopes=gist&description=WillDo+Sync';

function formatIpcError(err, fallback) {
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

export async function getPlatformInfo() {
  if (!isDesktop()) {
    return { os: 'web', isMobile: false };
  }
  try {
    const res = await invokeTauri('get_platform_info');
    return {
      os: typeof res?.os === 'string' && res.os ? res.os : 'desktop',
      isMobile: Boolean(res?.isMobile),
    };
  } catch {
    return { os: 'desktop', isMobile: false };
  }
}

function emptySyncStatus() {
  return {
    connected: false,
    githubLogin: '',
    gistId: '',
    lastSyncAt: null,
    maskedToken: '',
  };
}

function normalizeSyncStatus(res) {
  return {
    connected: Boolean(res?.connected),
    githubLogin: typeof res?.githubLogin === 'string' ? res.githubLogin : '',
    gistId: typeof res?.gistId === 'string' ? res.gistId : '',
    lastSyncAt: res?.lastSyncAt ?? null,
    maskedToken: typeof res?.maskedToken === 'string' ? res.maskedToken : '',
  };
}

export async function syncGetStatus() {
  if (!isDesktop()) {
    return { ...emptySyncStatus(), unavailable: true };
  }
  try {
    const res = await invokeTauri('sync_get_status');
    return { ...normalizeSyncStatus(res), error: res?.error || null };
  } catch (err) {
    return {
      ...emptySyncStatus(),
      error: formatIpcError(err, 'Eşitleme durumu alınamadı.'),
    };
  }
}

export async function syncInspectRemote(token, gistId = '') {
  if (!isDesktop()) {
    return {
      ok: false,
      hasRemoteGist: false,
      unavailable: true,
      error: 'GitHub Gist eşitleme yalnızca masaüstü ve Android uygulamasında kullanılabilir.',
    };
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const cleanGistId = typeof gistId === 'string' ? gistId.trim() : '';
  if (!cleanToken) {
    return { ok: false, hasRemoteGist: false, error: 'Lütfen geçerli bir GitHub token girin.' };
  }
  try {
    const res = await invokeTauri('sync_inspect_remote', {
      token: cleanToken,
      gistId: cleanGistId || null,
    });
    const ok = res?.ok !== false && !res?.error;
    return {
      ok,
      githubLogin: typeof res?.githubLogin === 'string' ? res.githubLogin : '',
      hasRemoteGist: Boolean(res?.hasRemoteGist),
      gistId: typeof res?.gistId === 'string' ? res.gistId : cleanGistId,
      remoteTaskCount: Number.isFinite(Number(res?.remoteTaskCount)) ? Number(res.remoteTaskCount) : 0,
      localTaskCount: Number.isFinite(Number(res?.localTaskCount)) ? Number(res.localTaskCount) : 0,
      localSampleCount: Number.isFinite(Number(res?.localSampleCount)) ? Number(res.localSampleCount) : 0,
      error: res?.error || null,
    };
  } catch (err) {
    return {
      ok: false,
      hasRemoteGist: false,
      error: formatIpcError(err, 'Uzak Gist kontrol edilemedi. Token yetkisini kontrol edin.'),
    };
  }
}

export async function syncConnect(token, gistId = '', strategy = 'merge_clean') {
  if (!isDesktop()) {
    return {
      ok: false,
      connected: false,
      unavailable: true,
      error: 'GitHub Gist eşitleme yalnızca masaüstü ve Android uygulamasında kullanılabilir.',
    };
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const cleanGistId = typeof gistId === 'string' ? gistId.trim() : '';
  if (!cleanToken) {
    return { ok: false, connected: false, error: 'Lütfen geçerli bir GitHub token girin.' };
  }
  try {
    const res = await invokeTauri('sync_connect', {
      token: cleanToken,
      gistId: cleanGistId || null,
      strategy: strategy || 'merge_clean',
    });
    const ok = res?.ok !== false && !res?.error;
    return {
      ...normalizeSyncStatus(res?.status ?? res),
      ok,
      connected: ok ? Boolean(res?.connected ?? res?.status?.connected ?? true) : false,
      merged: Boolean(res?.merged ?? res?.mergedSummary?.pulled ?? res?.data),
      data: res?.data || null,
      error: res?.error || null,
    };
  } catch (err) {
    return {
      ok: false,
      connected: false,
      error: formatIpcError(err, 'GitHub Gist bağlantısı kurulamadı. Token yetkisini kontrol edin.'),
    };
  }
}

export async function syncNow() {
  if (!isDesktop()) {
    return {
      ok: false,
      merged: false,
      unavailable: true,
      error: 'GitHub Gist eşitleme yalnızca masaüstü ve Android uygulamasında kullanılabilir.',
    };
  }
  try {
    const res = await invokeTauri('sync_now');
    const ok = res?.ok !== false && !res?.error;
    return {
      ok,
      merged: Boolean(res?.merged ?? res?.mergedSummary?.pulled ?? (!res?.upToDate && res?.data)),
      data: res?.data || null,
      lastSyncAt: res?.lastSyncAt ?? res?.status?.lastSyncAt ?? null,
      status: res?.status ? normalizeSyncStatus(res.status) : null,
      error: res?.error || null,
    };
  } catch (err) {
    return {
      ok: false,
      merged: false,
      error: formatIpcError(err, 'Eşitleme şu anda tamamlanamadı.'),
    };
  }
}

export async function syncDisconnect() {
  if (!isDesktop()) {
    return {
      ok: false,
      disconnected: false,
      unavailable: true,
      error: 'GitHub Gist eşitleme yalnızca masaüstü ve Android uygulamasında kullanılabilir.',
    };
  }
  try {
    const res = await invokeTauri('sync_disconnect');
    const ok = res?.ok !== false && !res?.error;
    return {
      ok,
      disconnected: ok && res?.disconnected !== false,
      error: res?.error || null,
    };
  } catch (err) {
    return {
      ok: false,
      disconnected: false,
      error: formatIpcError(err, 'Bağlantı kesilemedi.'),
    };
  }
}

export async function syncGetPairingPayload() {
  if (!isDesktop()) {
    throw new Error('QR ile cihaz eşleştirme yalnızca masaüstü ve Android uygulamasında kullanılabilir.');
  }
  const res = await invokeTauri('sync_get_pairing_payload');
  const token = typeof res?.token === 'string' ? res.token.trim() : '';
  const gistId = typeof res?.gistId === 'string' ? res.gistId.trim() : '';
  if (!token || !gistId) {
    throw new Error('Eşleştirme bilgileri alınamadı. Lütfen GitHub Gist bağlantısını kontrol edin.');
  }
  return { token, gistId };
}

export async function openTokenCreationPage() {
  if (!isDesktop()) {
    window.open(GITHUB_TOKEN_CREATE_URL, '_blank', 'noopener,noreferrer');
    return { opened: true, url: GITHUB_TOKEN_CREATE_URL };
  }
  try {
    const res = await invokeTauri('open_token_creation_page');
    return { opened: res?.opened !== false, error: res?.error || null };
  } catch (err) {
    return {
      opened: false,
      error: formatIpcError(err, 'GitHub token oluşturma sayfası açılamadı.'),
    };
  }
}
