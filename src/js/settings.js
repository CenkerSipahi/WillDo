/*
 * WillDo — 6-Tab Accessible Settings Sheet
 * Tabs: Genel, Veri ve Yedek, Sistem, Görünüm, Kısayollar, Eşitleme
 */

import { clampInt } from './schema.js';
import { SKINS, THEME_MODES, applyDensity, applySkin, applyThemeMode } from './skin.js';
import { announce, bindRadioGroupKeys, bindSafeBackdropClose, copyTextSafe, el, formatShortcutDisplay } from './dom.js';

function matchFocusProfile(pomo, brk) {
  if (pomo === 25 && brk === 5) return '25-5';
  if (pomo === 50 && brk === 10) return '50-10';
  if (pomo === 15 && brk === 3) return '15-3';
  return 'custom';
}
import {
  checkForUpdates,
  exportData,
  getDataPath,
  getNotificationPermission,
  isDesktop,
  openReleasePage,
  openTokenCreationPage,
  requestNotificationPermission,
  syncAutostart,
  syncConnect,
  syncDisconnect,
  syncGetPairingPayload,
  syncGlobalShortcut,
  syncInspectRemote,
  testNotification,
} from './storage.js';
import { isQrScannerSupported, renderQrSvg, startQrScanner } from './qr.js';

const TABS = [
  { id: 'general', label: 'Genel' },
  { id: 'data', label: 'Veri ve Yedek' },
  { id: 'system', label: 'Sistem' },
  { id: 'appearance', label: 'Görünüm' },
  { id: 'shortcuts', label: 'Kısayollar' },
  { id: 'sync', label: 'Eşitleme' },
];

function formatSyncTimestamp(val) {
  if (!val) return 'Henüz eşitlenmedi';
  const date = typeof val === 'number' ? new Date(val) : new Date(String(val));
  if (Number.isNaN(date.getTime())) return 'Henüz eşitlenmedi';
  return date.toLocaleString('tr-TR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function createSettingsDialog({
  getState,
  onUpdateState,
  onImportBackup,
  onReopenWizard,
  isDesktopIntegration = isDesktop() && !document.documentElement.classList.contains('is-mobile'),
  isMobileMode = () => document.documentElement.classList.contains('is-mobile'),
  syncManager = null,
  beforeSyncAction = null,
  onSyncDataMerged = () => {},
}) {
  const hasDesktopIntegration = () => {
    if (typeof isDesktopIntegration === 'function') return Boolean(isDesktopIntegration());
    return Boolean(isDesktopIntegration) && !isMobileMode();
  };
  const dialog = document.getElementById('settings-dialog');
  const tablist = document.getElementById('settings-tablist');
  const panelEl = document.getElementById('settings-panel');
  const closeBtn = document.getElementById('btn-close-settings');

  let activeTab = 'general';
  let cachedDataPath = '';
  let activeQrCleanup = null;
  let activeScannerCleanup = null;
  let activeNotifCountdownTimer = null;
  let activeNotifDelayBtn = null;
  let activeTokenInput = null;
  const conflictDialog = document.getElementById('sync-conflict-dialog');
  if (conflictDialog) {
    bindSafeBackdropClose(conflictDialog);
  }

  function clearNotifCountdown() {
    if (activeNotifCountdownTimer !== null) {
      clearInterval(activeNotifCountdownTimer);
      activeNotifCountdownTimer = null;
    }
    if (activeNotifDelayBtn) {
      activeNotifDelayBtn.disabled = !isDesktop();
      activeNotifDelayBtn = null;
    }
  }

  function cleanupQrAndScanner() {
    clearNotifCountdown();
    if (activeTokenInput) {
      activeTokenInput.value = '';
      activeTokenInput = null;
    }
    if (activeQrCleanup) {
      try {
        activeQrCleanup();
      } catch {
        // Ignore cleanup errors
      }
      activeQrCleanup = null;
    }
    if (activeScannerCleanup) {
      try {
        activeScannerCleanup();
      } catch {
        // Ignore cleanup errors
      }
      activeScannerCleanup = null;
    }
  }

  function renderTabs(focusActive = false) {
    tablist.innerHTML = '';
    for (const tab of TABS) {
      const selected = activeTab === tab.id;
      const btn = el('button', {
        type: 'button',
        id: `settings-tab-${tab.id}`,
        class: 'settings-tab',
        role: 'tab',
        'data-tab': tab.id,
        'aria-selected': String(selected),
        'aria-controls': 'settings-panel',
        tabindex: selected ? '0' : '-1',
        text: tab.label,
        onclick: () => {
          activeTab = tab.id;
          renderTabs(true);
          renderPanel();
        },
      });
      tablist.appendChild(btn);
    }
    panelEl.setAttribute('aria-labelledby', `settings-tab-${activeTab}`);
    if (focusActive) {
      document.getElementById(`settings-tab-${activeTab}`)?.focus();
    }
  }

  tablist.addEventListener('keydown', (e) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let nextIdx = idx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    e.preventDefault();
    activeTab = TABS[nextIdx].id;
    renderTabs(true);
    renderPanel();
  });

  function renderGeneral() {
    const state = getState();

    const nameInput = el('input', {
      id: 'settings-user-name',
      type: 'text',
      class: 'field',
      maxlength: 60,
      value: state.onboarding.userName || '',
      placeholder: 'Örn. Deniz',
      onchange: () => {
        onUpdateState((s) => {
          s.onboarding.userName = nameInput.value.trim().slice(0, 60);
        });
        announce('Hitap adı güncellendi.');
      },
    });

    const pomoInput = el('input', {
      id: 'settings-pomo-min',
      type: 'number',
      class: 'field t-tabular',
      min: 5,
      max: 90,
      value: String(state.settings.pomodoroMinutes),
      onchange: () => {
        const val = clampInt(pomoInput.value, 5, 90, 25);
        pomoInput.value = String(val);
        onUpdateState((s) => {
          s.settings.pomodoroMinutes = val;
          s.settings.focusProfile = matchFocusProfile(val, s.settings.breakMinutes);
        });
        announce(`Odak süresi ${val} dakika olarak kaydedildi.`);
      },
    });

    const breakInput = el('input', {
      id: 'settings-break-min',
      type: 'number',
      class: 'field t-tabular',
      min: 1,
      max: 30,
      value: String(state.settings.breakMinutes),
      onchange: () => {
        const val = clampInt(breakInput.value, 1, 30, 5);
        breakInput.value = String(val);
        onUpdateState((s) => {
          s.settings.breakMinutes = val;
          s.settings.focusProfile = matchFocusProfile(s.settings.pomodoroMinutes, val);
        });
        announce(`Mola süresi ${val} dakika olarak kaydedildi.`);
      },
    });

    const capacityInput = el('input', {
      id: 'settings-daily-capacity',
      type: 'number',
      class: 'field t-tabular',
      min: 30,
      max: 960,
      step: 15,
      value: String(state.settings.dailyCapacityMin ?? 360),
      onchange: () => {
        const val = clampInt(capacityInput.value, 30, 960, 360);
        capacityInput.value = String(val);
        onUpdateState((s) => {
          s.settings.dailyCapacityMin = val;
        });
        announce(`Günlük kapasite ${val} dakika olarak kaydedildi.`);
      },
    });

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('label', { class: 'form-label', for: 'settings-user-name', text: 'Hitap adı' }),
        nameInput,
      ]),
    );

    panelEl.appendChild(
      el('div', { class: 'form-grid-2 form-group' }, [
        el('div', {}, [
          el('label', { class: 'form-label', for: 'settings-pomo-min', text: 'Odak süresi (dk)' }),
          pomoInput,
        ]),
        el('div', {}, [
          el('label', { class: 'form-label', for: 'settings-break-min', text: 'Mola süresi (dk)' }),
          breakInput,
        ]),
      ]),
    );

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('label', { class: 'form-label', for: 'settings-daily-capacity', text: 'Günlük kapasite (dk)' }),
        capacityInput,
        el('p', {
          class: 'form-hint',
          text: 'Bugün görünümündeki kapasite çubuğu için günlük planlanan çalışma sınırı (30–960 dk).',
        }),
      ]),
    );

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--tinted',
          text: 'Kurulum sihirbazını yeniden aç',
          onclick: () => {
            dialog.close();
            onReopenWizard();
          },
        }),
      ]),
    );
  }

  function renderData() {
    const mobile = Boolean(isMobileMode());
    const statusEl = el('p', { class: 'form-hint', role: 'status', text: '' });
    const pathCode = el('code', { text: cachedDataPath || 'Yükleniyor…' });

    if (!cachedDataPath) {
      getDataPath().then((p) => {
        cachedDataPath = p;
        pathCode.textContent = p;
      });
    }

    const copyBtn = el('button', {
      type: 'button',
      class: 'btn btn--plain btn--compact',
      text: 'Kopyala',
      onclick: async () => {
        const ok = await copyTextSafe(cachedDataPath);
        statusEl.textContent = ok ? 'Veri yolu panoya kopyalandı.' : 'Yol kopyalanamadı.';
      },
    });

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { class: 'form-label', text: 'Veri dosyası konumu' }),
        el('div', { class: 'path-box' }, [pathCode, copyBtn]),
        el('p', {
          class: 'form-hint',
          text: 'Tüm veriler yerel cihazda saklanır. İsterseniz Ayarlar → Eşitleme sekmesinden kendi GitHub gizli Gist hesabınızla eşitleyebilirsiniz.',
        }),
      ]),
    );

    if (mobile) {
      panelEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Yerel dosya seçici ile yedek dışa/içe aktarma yalnızca masaüstü uygulamasında kullanılabilir. Android cihazınızda yedekleme ve cihazlar arası aktarım için Eşitleme sekmesindeki GitHub gizli Gist özelliğini kullanabilirsiniz.',
          }),
        ]),
      );
      panelEl.appendChild(statusEl);
      return;
    }

    const exportBtn = el('button', {
      type: 'button',
      class: 'btn btn--tinted',
      text: 'Yedeği dışa aktar',
      onclick: async () => {
        try {
          const res = await exportData(getState());
          if (res?.exported) {
            statusEl.textContent = res.path ? `Yedek kaydedildi: ${res.path}` : 'Yedek dışa aktarıldı.';
          } else {
            statusEl.textContent = 'Dışa aktarma iptal edildi.';
          }
        } catch {
          statusEl.textContent = 'Dışa aktarma sırasında bir hata oluştu.';
        }
      },
    });

    const importBtn = el('button', {
      type: 'button',
      class: 'btn btn--tinted',
      text: 'Yedeği içe aktar',
      onclick: async () => {
        const result = await onImportBackup();
        statusEl.textContent = result.message;
      },
    });

    panelEl.appendChild(
      el('div', { class: 'form-group settings-btn-row' }, [
        exportBtn,
        importBtn,
      ]),
    );
    panelEl.appendChild(statusEl);
  }

  function renderSystem() {
    const state = getState();
    const desktop = isDesktop();
    const mobile = Boolean(isMobileMode());
    const desktopIntegration = hasDesktopIntegration();
    const feedback = el('p', { class: 'form-hint', role: 'status', text: '' });

    if (!desktop && !mobile) {
      panelEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Tarayıcı modunda sistem entegrasyonu devre dışıdır.',
          }),
        ]),
      );
    }

    const addSwitch = (id, label, desc, checked, disabled, onChange, extraClass = '') => {
      const btn = el('button', {
        id,
        type: 'button',
        class: 'switch',
        role: 'switch',
        'aria-checked': String(checked),
        'aria-labelledby': `${id}-label`,
        disabled,
        onclick: async () => {
          const ok = await onChange(!checked, btn);
          if (ok !== false) {
            checked = !checked;
            btn.setAttribute('aria-checked', String(checked));
          }
        },
      });
      panelEl.appendChild(
        el('div', { class: extraClass ? `form-group ${extraClass}` : 'form-group' }, [
          el('div', { class: 'switch-row' }, [
            el('div', { class: 'switch-row-text' }, [
              el('span', { id: `${id}-label`, class: 't-body', text: label }),
              el('span', { class: 't-footnote t-secondary', text: desc }),
            ]),
            btn,
          ]),
        ]),
      );
    };

    if (!mobile) {
      addSwitch(
        'settings-autostart',
        'Açılışta otomatik başlat',
        'Sistem açıldığında tepside hazır olur.',
        Boolean(state.settings.autostart),
        !desktopIntegration,
        async (next) => {
          try {
            const res = await syncAutostart(next);
            onUpdateState((s) => {
              s.settings.autostart = Boolean(res?.enabled ?? next);
            });
            feedback.textContent = next ? 'Otomatik başlatma etkin.' : 'Otomatik başlatma kapalı.';
            return true;
          } catch {
            feedback.textContent = 'Otomatik başlatma güncellenemedi.';
            return false;
          }
        },
        'desktop-only-control',
      );

      addSwitch(
        'settings-tray',
        'Kapatınca tepsiye küçült',
        'Hatırlatıcılar arka planda çalışır.',
        Boolean(state.settings.minimizeToTray),
        !desktopIntegration,
        async (next) => {
          onUpdateState((s) => {
            s.settings.minimizeToTray = next;
          });
          feedback.textContent = next ? 'Tepsiye küçültme açık.' : 'Kapatınca uygulama çıkar.';
          return true;
        },
        'desktop-only-control',
      );
    }

    addSwitch(
      'settings-notif',
      'Görev hatırlatmaları',
      'Saatli görevlerde sistem bildirimi göster.',
      Boolean(state.settings.notificationsEnabled),
      false,
      async (next) => {
        onUpdateState((s) => {
          s.settings.notificationsEnabled = next;
        });
        feedback.textContent = next ? 'Hatırlatmalar açık.' : 'Hatırlatmalar kapalı.';
        return true;
      },
    );

    addSwitch(
      'settings-focus-quiet',
      'Odakta bildirimleri beklet',
      'Odak oturumu sürerken bildirimleri kuyrukta tut.',
      state.settings.focusQuietMode !== false,
      false,
      async (next) => {
        onUpdateState((s) => {
          s.settings.focusQuietMode = next;
        });
        feedback.textContent = next ? 'Odak sessiz modu açık.' : 'Odak sessiz modu kapalı.';
        return true;
      },
    );

    addSwitch(
      'settings-check-updates',
      'Açılışta güncelleme kontrolü',
      'GitHub Releases sürümünü sessizce denetler.',
      Boolean(state.settings.checkUpdatesOnStartup),
      !desktop,
      async (next) => {
        onUpdateState((s) => {
          s.settings.checkUpdatesOnStartup = next;
        });
        feedback.textContent = next ? 'Açılışta kontrol açık.' : 'Açılışta kontrol kapalı.';
        return true;
      },
    );

    // Live Notification Permission Badge & Request Action
    const permBadge = el('span', { class: 'perm-badge', text: 'Kontrol ediliyor…' });
    const reqPermBtn = el('button', {
      id: 'btn-request-notif-perm',
      type: 'button',
      class: 'btn btn--tinted btn--compact',
      text: 'Bildirim izni iste',
      hidden: true,
      onclick: async () => {
        reqPermBtn.disabled = true;
        const res = await requestNotificationPermission();
        applyPermUi(res);
        reqPermBtn.disabled = false;
        const msg = res?.granted
          ? 'Bildirim izni verildi.'
          : res?.error || 'Bildirim izni verilmedi.';
        feedback.textContent = msg;
        announce(msg);
      },
    });

    const applyPermUi = (perm) => {
      const st = perm?.state || 'unavailable';
      const granted = Boolean(perm?.granted);
      if (granted || st === 'granted') {
        permBadge.className = 'perm-badge perm-badge--ok';
        permBadge.textContent = 'İzin verildi';
        reqPermBtn.hidden = true;
      } else if (st === 'denied') {
        permBadge.className = 'perm-badge perm-badge--danger';
        permBadge.textContent = 'Reddedildi';
        reqPermBtn.hidden = !desktop;
      } else if (st === 'prompt' || st === 'default') {
        permBadge.className = 'perm-badge perm-badge--warn';
        permBadge.textContent = 'İzin gerekli';
        reqPermBtn.hidden = !desktop;
      } else {
        permBadge.className = 'perm-badge';
        permBadge.textContent = 'Masaüstü veya Android gerekli';
        reqPermBtn.hidden = true;
      }
    };

    getNotificationPermission().then((perm) => {
      if (dialog.open && activeTab === 'system') applyPermUi(perm);
    });

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { class: 'form-label', text: 'Bildirim izni ve test' }),
        el('div', { class: 'perm-badge-row' }, [permBadge, reqPermBtn]),
      ]),
    );

    const testCountdownEl = el('p', { class: 'form-hint t-tabular', role: 'status', text: '' });
    const testNowBtn = el('button', {
      id: 'btn-test-notif-now',
      type: 'button',
      class: 'btn btn--tinted',
      text: 'Anında test',
      disabled: !desktop,
      onclick: async () => {
        clearNotifCountdown();
        testCountdownEl.textContent = '';
        const res = await testNotification(0);
        feedback.textContent = res?.sent
          ? 'Test bildirimi gönderildi.'
          : res?.error || 'Bildirim gönderilemedi.';
        announce(feedback.textContent);
      },
    });

    const testDelayBtn = el('button', {
      id: 'btn-test-notif-delay',
      type: 'button',
      class: 'btn btn--tinted',
      text: '10 sn sonra test',
      disabled: !desktop,
      onclick: async () => {
        clearNotifCountdown();
        activeNotifDelayBtn = testDelayBtn;
        testDelayBtn.disabled = true;
        const res = await testNotification(10);
        if (!res?.sent) {
          clearNotifCountdown();
          feedback.textContent = res?.error || 'Zamanlanmış test başlatılamadı.';
          return;
        }
        let left = 10;
        testCountdownEl.textContent = `${left} sn kaldı · Uygulamayı alta alıp bildirimi kontrol edin.`;
        announce('10 saniye sonra test bildirimi gönderilecek.');
        activeNotifCountdownTimer = setInterval(() => {
          left -= 1;
          if (left <= 0) {
            clearNotifCountdown();
            testCountdownEl.textContent = 'Bildirim gönderildi.';
            return;
          }
          testCountdownEl.textContent = `${left} sn kaldı · Uygulamayı alta alıp bildirimi kontrol edin.`;
        }, 1000);
      },
    });

    let lastReleaseUrl = '';
    const updateStatus = el('p', { class: 'form-hint', role: 'status', text: '' });
    const checkUpdatesBtn = el('button', {
      type: 'button',
      class: 'btn btn--tinted',
      text: 'Güncellemeleri kontrol et',
      disabled: !desktop,
      onclick: async () => {
        checkUpdatesBtn.disabled = true;
        updateStatus.textContent = 'Kontrol ediliyor…';
        try {
          const res = await checkForUpdates();
          if (res.releaseUrl) lastReleaseUrl = res.releaseUrl;
          if (res.error && !res.updateAvailable) {
            updateStatus.textContent = res.error;
          } else if (res.updateAvailable) {
            const ver = res.latestVersion ? `v${String(res.latestVersion).replace(/^v/i, '')}` : 'yeni';
            updateStatus.textContent = `Yeni sürüm var: ${ver}`;
          } else {
            const cur = res.currentVersion ? `v${String(res.currentVersion).replace(/^v/i, '')}` : 'v0.2.0';
            updateStatus.textContent = `Güncel sürümdesiniz (${cur})`;
          }
        } catch {
          updateStatus.textContent = 'Güncellemeler şu anda kontrol edilemedi.';
        } finally {
          checkUpdatesBtn.disabled = !desktop;
        }
      },
    });

    const openReleasesBtn = el('button', {
      type: 'button',
      class: 'btn btn--plain',
      text: 'Releases',
      disabled: !desktop,
      onclick: async () => {
        const res = await openReleasePage(lastReleaseUrl);
        if (!res?.opened) {
          updateStatus.textContent = res?.error || 'Releases sayfası açılamadı.';
        }
      },
    });

    panelEl.appendChild(
      el('div', { class: 'form-group settings-btn-row' }, [
        testNowBtn,
        testDelayBtn,
        checkUpdatesBtn,
        openReleasesBtn,
      ]),
    );
    panelEl.appendChild(testCountdownEl);
    panelEl.appendChild(updateStatus);
    panelEl.appendChild(feedback);
  }

  function renderAppearance() {
    const state = getState();
    const activeSkin = state.settings.skin || 'apple-hig';
    const activeThemeMode = state.settings.themeMode || 'system';
    const activeDensity = state.settings.density === 'compact' ? 'compact' : 'comfortable';

    const skinGroup = el('div', {
      id: 'settings-skin-group',
      class: 'template-grid',
      role: 'radiogroup',
      'aria-labelledby': 'settings-skin-label',
    });

    const selectSkin = (skinId, focus = false) => {
      const applied = applySkin(skinId);
      onUpdateState((s) => {
        s.settings.skin = applied;
      });
      for (const btn of skinGroup.querySelectorAll('[role="radio"]')) {
        const selected = btn.getAttribute('data-skin-id') === applied;
        btn.setAttribute('aria-checked', String(selected));
        btn.setAttribute('tabindex', selected ? '0' : '-1');
        if (selected && focus) btn.focus();
      }
      const meta = SKINS.find((s) => s.id === applied);
      announce(`Tema değiştirildi: ${meta?.label || applied}`);
    };

    const shortDescMap = {
      'apple-hig': 'Cam yüzeyler, sistem mavisi',
      'windows-fluent': 'Mica tonları, keskin köşeler',
      'paper-ink': 'Sıcak, yüksek kontrast',
    };

    for (const skin of SKINS) {
      const selected = skin.id === activeSkin;
      skinGroup.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'template-card',
            role: 'radio',
            'data-skin-id': skin.id,
            'aria-checked': String(selected),
            tabindex: selected ? '0' : '-1',
            onclick: () => selectSkin(skin.id, true),
          },
          [
            el('span', { class: 't-headline', text: skin.label }),
            el('span', { class: 't-footnote t-secondary', text: shortDescMap[skin.id] || skin.description }),
          ],
        ),
      );
    }

    bindRadioGroupKeys(
      skinGroup,
      () => [...skinGroup.querySelectorAll('[role="radio"]')],
      (btn) => {
        const nextId = btn.getAttribute('data-skin-id');
        if (nextId) selectSkin(nextId, true);
      },
    );

    // Mobile-only theme mode segmented control (desktop uses sidebar bottom-left button)
    const themeGroup = el('div', {
      id: 'settings-theme-group',
      class: 'segmented',
      role: 'radiogroup',
      'aria-labelledby': 'settings-theme-label',
    });

    const selectThemeMode = (modeId, focus = false) => {
      const applied = applyThemeMode(modeId);
      onUpdateState((s) => {
        s.settings.themeMode = applied;
      });
      for (const btn of themeGroup.querySelectorAll('[role="radio"]')) {
        const selected = btn.getAttribute('data-theme-mode') === applied;
        btn.setAttribute('aria-checked', String(selected));
        btn.setAttribute('tabindex', selected ? '0' : '-1');
        if (selected && focus) btn.focus();
      }
      const meta = THEME_MODES.find((m) => m.id === applied);
      announce(`Görünüm modu: ${meta?.label || applied}`);
    };

    for (const mode of THEME_MODES) {
      const selected = mode.id === activeThemeMode;
      themeGroup.appendChild(
        el('button', {
          type: 'button',
          role: 'radio',
          'data-theme-mode': mode.id,
          'aria-checked': String(selected),
          tabindex: selected ? '0' : '-1',
          text: mode.label,
          onclick: () => selectThemeMode(mode.id, true),
        }),
      );
    }

    bindRadioGroupKeys(
      themeGroup,
      () => [...themeGroup.querySelectorAll('[role="radio"]')],
      (btn) => {
        const nextId = btn.getAttribute('data-theme-mode');
        if (nextId) selectThemeMode(nextId, true);
      },
    );

    const densityGroup = el('div', {
      id: 'settings-density-group',
      class: 'segmented',
      role: 'radiogroup',
      'aria-labelledby': 'settings-density-label',
    });

    const densityOptions = [
      { id: 'comfortable', label: 'Rahat' },
      { id: 'compact', label: 'Kompakt' },
    ];

    const selectDensity = (densityId, focus = false) => {
      const applied = applyDensity(densityId);
      onUpdateState((s) => {
        s.settings.density = applied;
      });
      for (const btn of densityGroup.querySelectorAll('[role="radio"]')) {
        const selected = btn.getAttribute('data-density-id') === applied;
        btn.setAttribute('aria-checked', String(selected));
        btn.setAttribute('tabindex', selected ? '0' : '-1');
        if (selected && focus) btn.focus();
      }
      announce(applied === 'compact' ? 'Kompakt görünüm etkin.' : 'Rahat görünüm etkin.');
    };

    for (const opt of densityOptions) {
      const selected = opt.id === activeDensity;
      densityGroup.appendChild(
        el('button', {
          type: 'button',
          role: 'radio',
          'data-density-id': opt.id,
          'aria-checked': String(selected),
          tabindex: selected ? '0' : '-1',
          text: opt.label,
          onclick: () => selectDensity(opt.id, true),
        }),
      );
    }

    bindRadioGroupKeys(
      densityGroup,
      () => [...densityGroup.querySelectorAll('[role="radio"]')],
      (btn) => {
        const nextId = btn.getAttribute('data-density-id');
        if (nextId) selectDensity(nextId, true);
      },
    );

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { id: 'settings-skin-label', class: 'form-label', text: 'Tema (Skin)' }),
        skinGroup,
      ]),
    );

    panelEl.appendChild(
      el('div', { class: 'form-group mobile-only-control' }, [
        el('span', { id: 'settings-theme-label', class: 'form-label', text: 'Görünüm modu' }),
        themeGroup,
        el('p', { class: 'form-hint', text: 'Sistem, cihaz ayarını izler.' }),
      ]),
    );

    panelEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { id: 'settings-density-label', class: 'form-label', text: 'Yoğunluk' }),
        densityGroup,
        el('p', { class: 'form-hint', text: 'Kompakt mod daha fazla görev gösterir.' }),
      ]),
    );
  }

  function renderShortcuts() {
    const state = getState();
    const mobile = Boolean(isMobileMode());
    const desktopIntegration = hasDesktopIntegration();
    const feedback = el('p', { class: 'form-hint', role: 'status', text: '' });

    if (!mobile) {
      const shortcutInput = el('input', {
        id: 'settings-global-shortcut',
        type: 'text',
        class: 'field t-mono',
        value: state.settings.globalShortcut || 'CommandOrControl+Shift+Space',
        placeholder: 'CommandOrControl+Shift+Space',
        disabled: !desktopIntegration,
      });

      const applyBtn = el('button', {
        type: 'button',
        class: 'btn btn--tinted',
        text: 'Uygula',
        disabled: !desktopIntegration,
        onclick: async () => {
          const val = shortcutInput.value.trim();
          if (!val) {
            feedback.textContent = 'Lütfen geçerli bir kısayol girin.';
            return;
          }
          try {
            const res = await syncGlobalShortcut(val);
            if (res?.ok) {
              onUpdateState((s) => {
                s.settings.globalShortcut = res.activeShortcut || val;
              });
              feedback.textContent = `Global kısayol etkin: ${formatShortcutDisplay(res.activeShortcut || val)}`;
            } else {
              shortcutInput.value = res?.activeShortcut || state.settings.globalShortcut;
              feedback.textContent = res?.error || 'Kısayol kaydedilemedi; eski kısayol korundu.';
            }
          } catch {
            feedback.textContent = 'Kısayol başka bir uygulama ile çakışıyor olabilir.';
          }
        },
      });

      panelEl.appendChild(
        el('div', { class: 'form-group desktop-only-control' }, [
          el('label', {
            class: 'form-label',
            for: 'settings-global-shortcut',
            text: 'Global hızlı görev kısayolu',
          }),
          el('div', { class: 'subtask-add' }, [shortcutInput, applyBtn]),
          el('p', {
            class: 'form-hint',
            text: desktopIntegration
              ? `Etkin kısayol: ${formatShortcutDisplay(state.settings.globalShortcut)}`
              : 'Global kısayol yalnızca masaüstü uygulamasında çalışır.',
          }),
          feedback,
        ]),
      );
    }

    const rows = [
      ['Ctrl + K', 'Komut paletini aç'],
      ['/', 'Görevlerde ara'],
      ['N', 'Hızlı görev ekle alanına odaklan'],
      ['Ctrl + Z', 'Geri al'],
      ['Ctrl + Shift + Z', 'Yinele'],
      ['Alt + ↑ / ↓', 'Görev sırasını değiştir'],
      ['Ctrl + ,', 'Ayarları aç'],
      ['Esc', 'Açık pencereyi kapat'],
      ...(mobile
        ? []
        : [[formatShortcutDisplay(state.settings.globalShortcut), 'Global hızlı görev penceresi (masaüstü)']]),
    ];

    panelEl.appendChild(
      el('table', { class: 'shortcut-table' }, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Kısayol' }),
            el('th', { text: 'İşlev' }),
          ]),
        ]),
        el(
          'tbody',
          {},
          rows.map(([keys, desc]) =>
            el('tr', {}, [
              el('td', {}, [el('kbd', { class: 'kbd', text: keys })]),
              el('td', { text: desc }),
            ]),
          ),
        ),
      ]),
    );
  }

  function renderSync() {
    cleanupQrAndScanner();
    const state = getState();
    const desktop = isDesktop();
    const status = syncManager?.getStatus() ?? {
      connected: false,
      githubLogin: '',
      gistId: '',
      lastSyncAt: null,
      maskedToken: '',
      syncing: false,
    };

    const currentIntervalMode =
      state?.settings?.syncIntervalMode === 'fast' || state?.settings?.syncIntervalMode === 'manual'
        ? state.settings.syncIntervalMode
        : 'balanced';

    const feedback = el('p', {
      id: 'sync-feedback',
      class: 'form-hint sync-feedback',
      role: 'status',
      'aria-live': 'polite',
      text: '',
    });

    const setFeedback = (msg, tone = '') => {
      feedback.textContent = msg || '';
      feedback.className = tone
        ? `form-hint sync-feedback sync-feedback--${tone}`
        : 'form-hint sync-feedback';
    };

    const intervalSelect = el(
      'select',
      {
        id: 'sync-interval-select',
        class: 'sync-interval-select',
        onchange: () => {
          const nextMode = intervalSelect.value;
          onUpdateState((s) => {
            s.settings.syncIntervalMode = nextMode;
          });
          syncManager?.setIntervalMode?.(nextMode);
          const labels = {
            balanced: 'Dengeli (30 sn–5 dk)',
            fast: 'Hızlı (15 sn–2 dk)',
            manual: 'Sadece odak ve manuel',
          };
          setFeedback(`Otomatik izleme: ${labels[nextMode] || labels.balanced}`, 'ok');
          announce(`Otomatik izleme modu güncellendi: ${labels[nextMode] || labels.balanced}`);
        },
      },
      [
        el('option', { value: 'balanced', text: 'Dengeli (30 sn–5 dk)', selected: currentIntervalMode === 'balanced' }),
        el('option', { value: 'fast', text: 'Hızlı (15 sn–2 dk)', selected: currentIntervalMode === 'fast' }),
        el('option', { value: 'manual', text: 'Sadece odak ve manuel', selected: currentIntervalMode === 'manual' }),
      ],
    );

    const intervalGroup = el('div', { class: 'form-group' }, [
      el('label', { class: 'form-label', for: 'sync-interval-select', text: 'Otomatik izleme' }),
      intervalSelect,
      el('p', {
        class: 'form-hint',
        text: 'Uygulama arka plandayken veya çevrimdışıyken izleme tamamen durdurulur.',
      }),
    ]);

    if (!desktop) {
      panelEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Tarayıcı önizleme modunda GitHub token saklama ve eşitleme devre dışıdır. Token oluşturma sayfasını açabilir; bağlantıyı masaüstü veya Android uygulamasında tamamlayabilirsiniz.',
          }),
        ]),
      );
    }

    if (status.connected) {
      const loginText = status.githubLogin ? `@${status.githubLogin}` : 'GitHub bağlı';
      const gistId = status.gistId || '';

      const copyGistBtn = el('button', {
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Kopyala',
        disabled: !gistId,
        onclick: async () => {
          if (!gistId) return;
          const ok = await copyTextSafe(gistId);
          setFeedback(ok ? 'Gist ID panoya kopyalandı.' : 'Gist ID kopyalanamadı.', ok ? 'ok' : 'error');
          if (ok) announce('Gist ID panoya kopyalandı.');
        },
      });

      const syncNowBtn = el('button', {
        id: 'btn-settings-sync-now',
        type: 'button',
        class: 'btn btn--tinted',
        text: status.syncing ? 'Eşitleniyor…' : 'Şimdi Eşitle',
        disabled: !desktop || Boolean(status.syncing),
        onclick: async () => {
          syncNowBtn.disabled = true;
          syncNowBtn.textContent = 'Eşitleniyor…';
          setFeedback('Eşitleniyor…');
          const res = syncManager
            ? await syncManager.syncNow('manual')
            : { ok: false, error: 'Eşitleme yöneticisi hazır değil.' };
          if (res?.ok) {
            setFeedback('Eşitleme tamamlandı.', 'ok');
            announce('Eşitleme tamamlandı.');
          } else if (res?.queued) {
            setFeedback('Mevcut eşitleme bittikten sonra yeniden eşitlenecek.');
          } else {
            setFeedback(res?.error || 'Eşitleme tamamlanamadı.', 'error');
          }
          if (dialog.open && activeTab === 'sync') {
            renderPanel();
            const refreshedFeedback = document.getElementById('sync-feedback');
            if (refreshedFeedback && feedback.textContent) {
              refreshedFeedback.textContent = feedback.textContent;
              refreshedFeedback.className = feedback.className;
            }
          }
        },
      });

      const disconnectBtn = el('button', {
        id: 'btn-sync-disconnect',
        type: 'button',
        class: 'btn btn--plain btn--destructive-plain',
        text: 'Bağlantıyı Kes',
        disabled: !desktop || Boolean(status.syncing),
        onclick: async () => {
          disconnectBtn.disabled = true;
          const res = await syncDisconnect();
          if (res?.ok) {
            syncManager?.setStatus({
              connected: false,
              githubLogin: '',
              gistId: '',
              lastSyncAt: null,
              maskedToken: '',
            });
            announce('GitHub Gist bağlantısı kesildi.');
            renderPanel();
            const refreshedFeedback = document.getElementById('sync-feedback');
            if (refreshedFeedback) {
              refreshedFeedback.textContent = 'Bağlantı kesildi. Yerel görevleriniz korundu.';
            }
          } else {
            disconnectBtn.disabled = false;
            setFeedback(res?.error || 'Bağlantı kesilemedi.', 'error');
          }
        },
      });

      panelEl.appendChild(
        el('div', { class: 'sync-status-card' }, [
          el('div', { class: 'sync-status-header' }, [
            el('span', { class: 'sync-badge', text: loginText }),
            el('span', {
              class: 't-footnote t-secondary t-mono',
              text: status.maskedToken || 'ghp_••••',
            }),
          ]),
          el('div', { class: 'sync-detail-row' }, [
            el('span', { class: 'form-label', text: 'Gizli Gist ID' }),
            el('div', { class: 'path-box' }, [
              el('code', { id: 'sync-gist-id-value', text: gistId || 'Oluşturuluyor…' }),
              copyGistBtn,
            ]),
          ]),
          el('div', { class: 'sync-detail-row' }, [
            el('span', { class: 't-footnote t-secondary', text: 'Son eşitleme' }),
            el('span', {
              id: 'sync-last-time',
              class: 't-footnote t-tabular',
              text: formatSyncTimestamp(status.lastSyncAt),
            }),
          ]),
        ]),
      );

      panelEl.appendChild(intervalGroup);

      const qrHost = el('div', { id: 'sync-qr-host' });
      const qrShowBtn = el('button', {
        id: 'btn-sync-show-qr',
        type: 'button',
        class: 'btn btn--tinted',
        text: 'QR ile Cihaz Eşleştir',
        disabled: !desktop || Boolean(status.syncing),
        onclick: async () => {
          cleanupQrAndScanner();
          qrHost.innerHTML = '';
          qrShowBtn.disabled = true;
          try {
            let payload = await syncGetPairingPayload();
            if (!dialog.open || activeTab !== 'sync') {
              payload = null;
              return;
            }
            let serialized = JSON.stringify({ token: payload.token, gistId: payload.gistId });
            const svg = renderQrSvg(serialized, 200);
            // Release raw token strings right after encoding the SVG
            payload = null;
            serialized = '';

            let secondsLeft = 60;
            let countdownTimer = null;
            const countdownEl = el('p', {
              class: 'qr-hint t-tabular',
              role: 'status',
              text: `Güvenlik için ${secondsLeft} sn sonra otomatik gizlenecek.`,
            });

            const clearQrCard = (reasonMsg = '') => {
              if (countdownTimer !== null) {
                clearInterval(countdownTimer);
                countdownTimer = null;
              }
              svg.innerHTML = '';
              qrHost.innerHTML = '';
              payload = null;
              serialized = '';
              activeQrCleanup = null;
              qrShowBtn.disabled = !desktop || Boolean(syncManager?.getStatus()?.syncing);
              if (reasonMsg) {
                setFeedback(reasonMsg);
              }
            };

            const hideBtn = el('button', {
              id: 'btn-sync-hide-qr',
              type: 'button',
              class: 'btn btn--plain btn--compact',
              text: 'Gizle',
              onclick: () => {
                clearQrCard('QR eşleştirme kodu gizlendi.');
                announce('QR eşleştirme kodu gizlendi.');
              },
            });

            const card = el('div', { class: 'qr-card', role: 'region', 'aria-label': 'QR eşleştirme kodu' }, [
              svg,
              el('p', {
                class: 'qr-hint',
                text: 'Diğer cihazınızda Ayarlar → Eşitleme → QR Kod Tara ile okutun.',
              }),
              countdownEl,
              el('div', { class: 'qr-actions' }, [hideBtn]),
            ]);

            qrHost.appendChild(card);
            activeQrCleanup = () => clearQrCard();
            countdownTimer = setInterval(() => {
              secondsLeft -= 1;
              if (secondsLeft <= 0) {
                clearQrCard('QR kodu güvenlik nedeniyle otomatik gizlendi.');
                announce('QR kodu otomatik gizlendi.');
                return;
              }
              countdownEl.textContent = `Güvenlik için ${secondsLeft} sn sonra otomatik gizlenecek.`;
            }, 1000);
            announce('QR eşleştirme kodu gösterildi. 60 saniye sonra otomatik gizlenecek.');
          } catch (err) {
            qrShowBtn.disabled = !desktop || Boolean(syncManager?.getStatus()?.syncing);
            setFeedback(err?.message || 'QR eşleştirme kodu oluşturulamadı.', 'error');
          }
        },
      });

      panelEl.appendChild(
        el('div', { class: 'sync-actions' }, [syncNowBtn, qrShowBtn, disconnectBtn]),
      );
      panelEl.appendChild(qrHost);
      panelEl.appendChild(feedback);
      return;
    }

    // Disconnected setup state
    const intro = el('p', {
      class: 't-subhead t-secondary sync-intro',
      text: "Gizli GitHub Gist ile cihazlarınızı eşitleyin. Token yalnızca bu cihazda saklanır.",
    });

    const createTokenBtn = el('button', {
      id: 'btn-open-token-page',
      type: 'button',
      class: 'btn btn--tinted',
      text: "GitHub'da 'gist' Token Oluştur",
      onclick: async () => {
        const res = await openTokenCreationPage();
        if (!res?.opened) {
          setFeedback(res?.error || 'GitHub token sayfası açılamadı.', 'error');
        }
      },
    });

    const tokenInput = el('input', {
      id: 'sync-token-input',
      type: 'password',
      class: 'field t-mono',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'ghp_... veya github_pat_...',
      disabled: !desktop,
    });
    activeTokenInput = tokenInput;

    const gistInput = el('input', {
      id: 'sync-gist-input',
      type: 'text',
      class: 'field t-mono',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'İsteğe bağlı (boş bırakırsanız yeni gizli Gist oluşturulur)',
      disabled: !desktop,
    });

    const connectBtn = el('button', {
      id: 'btn-sync-connect',
      type: 'submit',
      class: 'btn btn--prominent',
      text: 'Bağlan ve Eşitle',
      disabled: !desktop,
    });

    const openConflictDialog = (inspect) => {
      if (!conflictDialog) return Promise.resolve(null);
      return new Promise((resolve) => {
        let settled = false;
        const onClose = () => {
          finish(null);
        };
        const finish = (choice) => {
          if (settled) return;
          settled = true;
          conflictDialog.removeEventListener('close', onClose);
          conflictDialog.textContent = '';
          if (conflictDialog.open) conflictDialog.close();
          resolve(choice);
        };

        const sampleNote =
          inspect.localSampleCount > 0 ? ` (${inspect.localSampleCount} örnek)` : '';
        const accountText = inspect.githubLogin ? `@${inspect.githubLogin}` : 'GitHub hesabı';

        const strategies = [
          {
            id: 'merge_clean',
            title: 'Örnekleri temizleyip birleştir',
            badge: 'Önerilen',
            desc: 'Yer tutucuları atar, gerçek görevleri birleştirir.',
          },
          {
            id: 'replace_local',
            title: 'Bu cihazı sil, uzak cihazla eşleştir',
            badge: '',
            desc: "Bu cihazdaki görevleri siler, Gist'tekileri alır.",
          },
          {
            id: 'replace_remote',
            title: "Uzak Gist'i bu cihazdakilerle değiştir",
            badge: '',
            desc: "Gist'i bu cihazdaki görevlerle günceller.",
          },
        ];

        conflictDialog.addEventListener('close', onClose);

        conflictDialog.textContent = '';
        conflictDialog.appendChild(
          el('div', { class: 'sheet' }, [
            el('div', { class: 'sheet-header' }, [
              el('h2', { id: 'sync-conflict-title', class: 't-title-3', text: 'Uzak veri bulundu' }),
            ]),
            el('div', { class: 'sync-conflict-summary' }, [
              el('div', { class: 'summary-row' }, [
                el('span', { class: 't-secondary', text: 'Hesap' }),
                el('strong', { text: accountText }),
              ]),
              el('div', { class: 'summary-row' }, [
                el('span', { class: 't-secondary', text: 'Uzak Gist görevleri' }),
                el('strong', { class: 't-tabular', text: `${inspect.remoteTaskCount} görev` }),
              ]),
              el('div', { class: 'summary-row' }, [
                el('span', { class: 't-secondary', text: 'Bu cihazdaki görevler' }),
                el('strong', {
                  class: 't-tabular',
                  text: `${inspect.localTaskCount} görev${sampleNote}`,
                }),
              ]),
            ]),
            el(
              'div',
              { class: 'sync-strategy-list', role: 'group', 'aria-label': 'Birleştirme stratejisi' },
              strategies.map((s) =>
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'sync-strategy-btn',
                    'data-strategy': s.id,
                    onclick: () => finish(s.id),
                  },
                  [
                    el('span', { class: 'sync-strategy-head' }, [
                      el('strong', { class: 't-subhead', text: s.title }),
                      s.badge ? el('span', { class: 'sync-strategy-badge', text: s.badge }) : null,
                    ]),
                    el('span', { class: 't-footnote t-secondary', text: s.desc }),
                  ],
                ),
              ),
            ),
            el('div', { class: 'sheet-actions sheet-actions--end' }, [
              el('button', {
                type: 'button',
                class: 'btn btn--tinted',
                text: 'Vazgeç',
                onclick: () => finish(null),
              }),
            ]),
          ]),
        );

        conflictDialog.showModal();
        conflictDialog.querySelector('[data-strategy="merge_clean"]')?.focus();
      });
    };

    let isConnecting = false;
    const form = el(
      'form',
      {
        class: 'sync-form',
        autocomplete: 'off',
        onsubmit: async (e) => {
          e.preventDefault();
          if (!desktop || isConnecting) return;
          let rawToken = tokenInput.value.trim();
          const rawGist = gistInput.value.trim();
          if (!rawToken) {
            setFeedback('Lütfen kişisel GitHub token girin.', 'error');
            tokenInput.focus();
            return;
          }

          isConnecting = true;
          connectBtn.disabled = true;
          connectBtn.textContent = 'Kontrol ediliyor…';
          setFeedback('Uzak Gist kontrol ediliyor…');

          try {
            if (typeof beforeSyncAction === 'function') {
              await beforeSyncAction();
            }
            const inspect = await syncInspectRemote(rawToken, rawGist);
            if (!inspect?.ok) {
              setFeedback(inspect?.error || 'Uzak Gist kontrol edilemedi. Token yetkisini kontrol edin.', 'error');
              connectBtn.disabled = false;
              connectBtn.textContent = 'Bağlan ve Eşitle';
              return;
            }

            let chosenStrategy = 'merge_clean';
            let targetGistId = rawGist;
            if (inspect.hasRemoteGist) {
              targetGistId = inspect.gistId || rawGist;
              chosenStrategy = await openConflictDialog(inspect);
              if (!chosenStrategy) {
                tokenInput.value = '';
                setFeedback('Bağlantı iptal edildi.');
                connectBtn.disabled = false;
                connectBtn.textContent = 'Bağlan ve Eşitle';
                return;
              }
            }

            connectBtn.textContent = 'Eşitleniyor…';
            setFeedback('GitHub Gist eşitleniyor…');

            if (typeof beforeSyncAction === 'function') {
              await beforeSyncAction();
            }
            const res = await syncConnect(rawToken, targetGistId, chosenStrategy);
            if (!res?.ok) {
              setFeedback(res?.error || 'Bağlantı kurulamadı. Token yetkisini kontrol edin.', 'error');
              connectBtn.disabled = false;
              connectBtn.textContent = 'Bağlan ve Eşitle';
              return;
            }

            // Immediately clear token from DOM input memory
            tokenInput.value = '';
            gistInput.value = '';

            syncManager?.setStatus({
              connected: true,
              githubLogin: res.githubLogin || '',
              gistId: res.gistId || '',
              lastSyncAt: res.lastSyncAt ?? new Date().toISOString(),
              maskedToken: res.maskedToken || '',
            });

            if (res.data) {
              await onSyncDataMerged(res.data);
            }

            announce('GitHub Gist eşitleme bağlandı.');
            if (dialog.open && activeTab === 'sync') {
              renderPanel();
              const refreshedFeedback = document.getElementById('sync-feedback');
              if (refreshedFeedback) {
                refreshedFeedback.textContent = 'Bağlantı kuruldu ve ilk eşitleme tamamlandı.';
                refreshedFeedback.className = 'form-hint sync-feedback sync-feedback--ok';
              }
            }
          } catch {
            setFeedback('Bağlantı kurulamadı. İnternet bağlantınızı kontrol edin.', 'error');
            connectBtn.disabled = false;
            connectBtn.textContent = 'Bağlan ve Eşitle';
          } finally {
            rawToken = '';
            isConnecting = false;
          }
        },
      },
      [
        el('div', { class: 'form-group' }, [
          el('label', { class: 'form-label', for: 'sync-token-input', text: 'GitHub Token (gist)' }),
          tokenInput,
        ]),
        el('div', { class: 'form-group' }, [
          el('label', { class: 'form-label', for: 'sync-gist-input', text: 'Mevcut Gist ID (isteğe bağlı)' }),
          gistInput,
          el('p', {
            class: 'form-hint',
            text: 'Boş bırakılırsa yeni gizli Gist oluşturulur.',
          }),
        ]),
        el('div', { class: 'sync-actions' }, [connectBtn]),
      ],
    );

    panelEl.appendChild(intro);
    panelEl.appendChild(intervalGroup);

    const qrActionsRow = el('div', { class: 'sync-actions', style: 'margin-bottom:var(--space-3);' }, [
      createTokenBtn,
    ]);
    const scannerHost = el('div', { id: 'sync-qr-scanner-host' });

    if (isQrScannerSupported()) {
      const scanBtn = el('button', {
        id: 'btn-sync-scan-qr',
        type: 'button',
        class: 'btn btn--tinted',
        text: 'QR Kod Tara',
        disabled: !desktop,
        onclick: () => {
          if (activeScannerCleanup) {
            cleanupQrAndScanner();
            scannerHost.innerHTML = '';
            scanBtn.textContent = 'QR Kod Tara';
            return;
          }
          scannerHost.innerHTML = '';
          const videoEl = el('video', { class: 'qr-scanner-video', playsinline: '', muted: '' });
          const stopScanner = () => {
            scannerHandle?.stop?.();
            scannerHost.innerHTML = '';
            activeScannerCleanup = null;
            scanBtn.textContent = 'QR Kod Tara';
          };
          const closeScanBtn = el('button', {
            type: 'button',
            class: 'btn btn--plain btn--compact',
            text: 'Kamerayı kapat',
            onclick: () => {
              stopScanner();
              setFeedback('QR tarayıcı kapatıldı.');
            },
          });
          scannerHost.appendChild(
            el('div', { class: 'qr-scanner-box', role: 'region', 'aria-label': 'Kamera QR tarayıcı' }, [
              videoEl,
              el('div', { class: 'qr-scanner-reticle', 'aria-hidden': 'true' }),
            ]),
          );
          scannerHost.appendChild(el('div', { class: 'qr-actions' }, [closeScanBtn]));
          scanBtn.textContent = 'Taramayı Durdur';

          const scannerHandle = startQrScanner({
            videoEl,
            onDecoded: (rawText) => {
              stopScanner();
              try {
                const parsed = JSON.parse(rawText);
                const scannedToken = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
                const scannedGist = typeof parsed?.gistId === 'string' ? parsed.gistId.trim() : '';
                if (!scannedToken) {
                  setFeedback('Geçersiz WillDo QR kodu.', 'error');
                  return;
                }
                tokenInput.value = scannedToken;
                if (scannedGist) gistInput.value = scannedGist;
                setFeedback('QR kod okundu. "Bağlan ve Eşitle" düğmesine dokunun.', 'ok');
                announce('QR kod okundu.');
                connectBtn.focus();
              } catch {
                setFeedback('QR kod verisi okunamadı. Lütfen bilgileri elle yapıştırın.', 'error');
              }
            },
            onError: (errMsg) => {
              stopScanner();
              setFeedback(errMsg || 'Kamera başlatılamadı.', 'error');
            },
          });
          activeScannerCleanup = () => {
            scannerHandle?.stop?.();
            scannerHost.innerHTML = '';
            scanBtn.textContent = 'QR Kod Tara';
          };
        },
      });
      qrActionsRow.appendChild(scanBtn);
    }

    panelEl.appendChild(qrActionsRow);
    panelEl.appendChild(scannerHost);
    panelEl.appendChild(form);
    panelEl.appendChild(feedback);
  }

  function renderPanel() {
    cleanupQrAndScanner();
    panelEl.innerHTML = '';
    if (activeTab === 'general') renderGeneral();
    else if (activeTab === 'data') renderData();
    else if (activeTab === 'system') renderSystem();
    else if (activeTab === 'appearance') renderAppearance();
    else if (activeTab === 'sync') renderSync();
    else renderShortcuts();
  }

  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    cleanupQrAndScanner();
    panelEl.textContent = '';
  });
  bindSafeBackdropClose(dialog);

  return {
    open(initialTab = 'general') {
      activeTab = TABS.some((t) => t.id === initialTab) ? initialTab : 'general';
      cachedDataPath = '';
      renderTabs();
      renderPanel();
      dialog.showModal();
      if (activeTab === 'sync' && syncManager && isDesktop()) {
        syncManager.refreshStatus().then(() => {
          if (dialog.open && activeTab === 'sync') {
            const activeId = document.activeElement?.id;
            if (activeId !== 'sync-token-input' && activeId !== 'sync-gist-input') {
              renderPanel();
            }
          }
        });
      }
      document.getElementById(`settings-tab-${activeTab}`)?.focus();
    },
    refreshSync() {
      if (activeQrCleanup || activeScannerCleanup) return;
      if (!dialog.open || activeTab !== 'sync') return;
      const activeId = document.activeElement?.id;
      if (activeId === 'sync-token-input' || activeId === 'sync-gist-input') return;
      renderPanel();
    },
  };
}
