/*
 * WillDo — 3-Step Skippable, Re-openable Setup Wizard
 */

import { LIST_TEMPLATES, buildSampleTasks, createTemplateLists } from './schema.js';
import { announce, bindRadioGroupKeys, bindSafeBackdropClose, el } from './dom.js';
import { isDesktop, syncAutostart, testNotification } from './storage.js';

export function createOnboardingWizard({
  getState,
  onApply,
  onImportBackup,
  onSkip,
  isDesktopIntegration = isDesktop() && !document.documentElement.classList.contains('is-mobile'),
  isMobileMode = () => document.documentElement.classList.contains('is-mobile'),
}) {
  const hasDesktopIntegration = () => {
    if (typeof isDesktopIntegration === 'function') return Boolean(isDesktopIntegration());
    return Boolean(isDesktopIntegration) && !isMobileMode();
  };
  const dialog = document.getElementById('onboarding-dialog');
  const titleEl = document.getElementById('onboarding-title');
  const stepsEl = document.getElementById('onboarding-steps');
  const bodyEl = document.getElementById('onboarding-body');
  const skipBtn = document.getElementById('btn-onboarding-skip');
  const backBtn = document.getElementById('btn-onboarding-back');
  const nextBtn = document.getElementById('btn-onboarding-next');

  let step = 0; // 0, 1, 2
  let handledClose = false;
  let draft = {
    userName: '',
    templateId: 'work',
    includeSamples: true,
    autostart: false,
    minimizeToTray: true,
    notificationsEnabled: true,
    testMessage: '',
    isReopen: false,
  };

  function renderStepDots() {
    stepsEl.innerHTML = '';
    for (let i = 0; i < 3; i += 1) {
      stepsEl.appendChild(
        el('span', {
          class: `wizard-step-dot${i <= step ? ' is-active' : ''}`,
          'aria-hidden': 'true',
        }),
      );
    }
  }

  function renderStep1() {
    titleEl.textContent = 'WillDo’ya hoş geldiniz';
    const nameInput = el('input', {
      id: 'wizard-name-input',
      type: 'text',
      class: 'field',
      placeholder: 'Örn. Deniz',
      value: draft.userName,
      maxlength: 60,
      oninput: (e) => {
        draft.userName = e.target.value;
      },
    });

    const templateGrid = el('div', {
      id: 'wizard-template-group',
      class: 'template-grid',
      role: 'radiogroup',
      'aria-labelledby': 'wizard-template-label',
    });

    const renderTemplates = (focusSelected = false) => {
      templateGrid.innerHTML = '';
      for (const tpl of LIST_TEMPLATES) {
        const selected = draft.templateId === tpl.id;
        templateGrid.appendChild(
          el(
            'button',
            {
              type: 'button',
              class: 'template-card',
              role: 'radio',
              'data-template-id': tpl.id,
              'aria-checked': String(selected),
              tabindex: selected ? '0' : '-1',
              onclick: () => {
                draft.templateId = tpl.id;
                renderTemplates(true);
              },
            },
            [
              el('span', { class: 't-headline', text: tpl.label }),
              el('span', { class: 't-footnote t-secondary', text: tpl.desc }),
            ],
          ),
        );
      }
      if (focusSelected) {
        const active = templateGrid.querySelector(`[data-template-id="${CSS.escape(draft.templateId)}"]`);
        active?.focus();
      }
    };
    renderTemplates();
    bindRadioGroupKeys(
      templateGrid,
      () => [...templateGrid.querySelectorAll('[role="radio"]')],
      (btn) => {
        draft.templateId = btn.getAttribute('data-template-id');
        renderTemplates(true);
      },
    );

    const sampleSwitch = el('button', {
      id: 'wizard-samples-switch',
      type: 'button',
      class: 'switch',
      role: 'switch',
      'aria-checked': String(draft.includeSamples),
      'aria-labelledby': 'wizard-samples-label',
      onclick: () => {
        draft.includeSamples = !draft.includeSamples;
        sampleSwitch.setAttribute('aria-checked', String(draft.includeSamples));
      },
    });

    bodyEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('label', { class: 'form-label', for: 'wizard-name-input', text: 'Size nasıl hitap edelim? (İsteğe bağlı)' }),
        nameInput,
      ]),
    );

    bodyEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { id: 'wizard-template-label', class: 'form-label', text: 'Başlangıç listesi şablonu' }),
        templateGrid,
      ]),
    );

    bodyEl.appendChild(
      el('div', { class: 'form-group' }, [
        el('div', { class: 'switch-row' }, [
          el('div', { class: 'switch-row-text' }, [
            el('span', { id: 'wizard-samples-label', class: 't-body', text: 'Örnek görevleri ekle' }),
            el('span', {
              class: 't-footnote t-secondary',
              text: draft.isReopen
                ? 'Mevcut görevleriniz korunur; istenirse örnek görevler eklenir.'
                : 'Başlangıçta arayüzü tanımaya yardımcı 4 örnek görev eklenir.',
            }),
          ]),
          sampleSwitch,
        ]),
      ]),
    );
  }

  function renderStep2() {
    const desktop = isDesktop();
    const mobile = Boolean(isMobileMode());
    const desktopIntegration = hasDesktopIntegration();
    titleEl.textContent = mobile ? 'Bildirimler ve eşitleme' : 'Windows entegrasyonu';

    if (mobile) {
      bodyEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Android sürümünde otomatik başlatma ve sistem tepsisi gibi masaüstü özellikleri kullanılmaz. Görevlerinizi cihazlar arasında eşitlemek için Ayarlar → Eşitleme sekmesinden GitHub gizli Gist bağlayabilirsiniz.',
          }),
        ]),
      );
    } else if (!desktop) {
      bodyEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Tarayıcı önizleme modundasınız. Otomatik başlatma, sistem tepsisi ve Windows bildirimleri masaüstü uygulamasında etkinleşir.',
          }),
        ]),
      );
    }

    const makeSwitchRow = (id, label, desc, checked, onToggle, disabled = false) => {
      const btn = el('button', {
        id,
        type: 'button',
        class: 'switch',
        role: 'switch',
        'aria-checked': String(checked),
        'aria-labelledby': `${id}-label`,
        disabled,
        onclick: () => {
          const next = onToggle();
          btn.setAttribute('aria-checked', String(next));
        },
      });
      return el('div', { class: 'form-group' }, [
        el('div', { class: 'switch-row' }, [
          el('div', { class: 'switch-row-text' }, [
            el('span', { id: `${id}-label`, class: 't-body', text: label }),
            el('span', { class: 't-footnote t-secondary', text: desc }),
          ]),
          btn,
        ]),
      ]);
    };

    if (!mobile) {
      bodyEl.appendChild(
        makeSwitchRow(
          'wizard-autostart',
          'Windows açılışında otomatik başlat',
          'Bilgisayar açıldığında WillDo tepside hazır başlar.',
          draft.autostart,
          () => {
            draft.autostart = !draft.autostart;
            return draft.autostart;
          },
          !desktopIntegration,
        ),
      );

      bodyEl.appendChild(
        makeSwitchRow(
          'wizard-tray',
          'Kapatınca sistem tepsisine küçült',
          'Hatırlatıcılar arka planda çalışmaya devam eder.',
          draft.minimizeToTray,
          () => {
            draft.minimizeToTray = !draft.minimizeToTray;
            return draft.minimizeToTray;
          },
          !desktopIntegration,
        ),
      );
    }

    bodyEl.appendChild(
      makeSwitchRow(
        'wizard-notif',
        'Görev hatırlatma bildirimleri',
        'Saatli görevlerde sistem bildirimi ve uygulama içi erteleme bandı göster.',
        draft.notificationsEnabled,
        () => {
          draft.notificationsEnabled = !draft.notificationsEnabled;
          return draft.notificationsEnabled;
        },
        false,
      ),
    );

    const statusNote = el('p', { class: 'form-hint', text: draft.testMessage || '' });
    const testBtn = el('button', {
      type: 'button',
      class: 'btn btn--tinted',
      text: 'Test bildirimi gönder',
      disabled: !desktop,
      onclick: async () => {
        const res = await testNotification();
        draft.testMessage = res?.sent
          ? 'Test bildirimi gönderildi.'
          : res?.error || 'Test bildirimi gönderilemedi.';
        statusNote.textContent = draft.testMessage;
        announce(draft.testMessage);
      },
    });

    bodyEl.appendChild(el('div', { class: 'form-group' }, [testBtn, statusNote]));
  }

  function renderStep3() {
    titleEl.textContent = 'Hazırsınız';
    const mobile = Boolean(isMobileMode());
    const desktopIntegration = hasDesktopIntegration();
    const tpl = LIST_TEMPLATES.find((t) => t.id === draft.templateId) ?? LIST_TEMPLATES[1];
    const displayName = draft.userName.trim() || 'Belirtilmedi';

    const rows = [
      el('div', { class: 'summary-row' }, [
        el('span', { class: 't-secondary', text: 'Hitap adı' }),
        el('strong', { text: displayName }),
      ]),
      el('div', { class: 'summary-row' }, [
        el('span', { class: 't-secondary', text: 'Liste şablonu' }),
        el('strong', { text: tpl.label }),
      ]),
      el('div', { class: 'summary-row' }, [
        el('span', { class: 't-secondary', text: 'Örnek görevler' }),
        el('strong', { text: draft.includeSamples ? 'Eklenecek' : 'Eklenmeyecek' }),
      ]),
    ];

    if (!mobile) {
      rows.push(
        el('div', { class: 'summary-row' }, [
          el('span', { class: 't-secondary', text: 'Otomatik başlatma' }),
          el('strong', { text: desktopIntegration ? (draft.autostart ? 'Açık' : 'Kapalı') : 'Masaüstü modu' }),
        ]),
        el('div', { class: 'summary-row' }, [
          el('span', { class: 't-secondary', text: 'Sistem tepsisi' }),
          el('strong', { text: desktopIntegration ? (draft.minimizeToTray ? 'Açık' : 'Kapalı') : 'Masaüstü modu' }),
        ]),
      );
    }

    rows.push(
      el('div', { class: 'summary-row' }, [
        el('span', { class: 't-secondary', text: 'Bildirimler' }),
        el('strong', { text: draft.notificationsEnabled ? 'Açık' : 'Kapalı' }),
      ]),
    );

    bodyEl.appendChild(el('div', { class: 'summary-list' }, rows));

    if (mobile) {
      bodyEl.appendChild(
        el('div', { class: 'notice-banner notice-banner--info', role: 'note' }, [
          el('span', {
            text: 'Mevcut görevlerinizi getirmek için kurulumdan sonra Ayarlar → Eşitleme bölümünden GitHub gizli Gist hesabınızı bağlayabilirsiniz.',
          }),
        ]),
      );
    } else {
      bodyEl.appendChild(
        el('div', { class: 'form-group' }, [
          el('button', {
            type: 'button',
            class: 'btn btn--tinted btn--block',
            text: 'Mevcut yedeği içe aktar',
            onclick: async () => {
              const ok = await onImportBackup();
              if (ok) {
                handledClose = true;
                dialog.close('completed');
              }
            },
          }),
        ]),
      );
    }
  }

  function render() {
    renderStepDots();
    bodyEl.innerHTML = '';
    if (step === 0) renderStep1();
    else if (step === 1) renderStep2();
    else renderStep3();

    backBtn.hidden = step === 0;
    nextBtn.textContent = step === 2 ? 'Başla' : 'İleri';
    skipBtn.textContent = 'Şimdi atla';
  }

  async function finishWizard() {
    const state = getState();
    const nextLists = draft.isReopen ? state.lists : createTemplateLists(draft.templateId);
    let nextTasks = state.tasks;

    if (!draft.isReopen) {
      nextTasks = draft.includeSamples ? buildSampleTasks(nextLists) : [];
    } else if (draft.includeSamples && state.tasks.length === 0) {
      nextTasks = buildSampleTasks(nextLists);
    }

    if (hasDesktopIntegration() && draft.autostart !== state.settings.autostart) {
      try {
        await syncAutostart(draft.autostart);
      } catch {
        // Keep UI responsive; user can retry in Settings -> Sistem
      }
    }

    handledClose = true;
    onApply({
      userName: draft.userName.trim().slice(0, 60),
      lists: nextLists,
      tasks: nextTasks,
      settingsPatch: {
        autostart: draft.autostart,
        minimizeToTray: draft.minimizeToTray,
        notificationsEnabled: draft.notificationsEnabled,
      },
    });
    dialog.close('completed');
  }

  skipBtn.addEventListener('click', () => {
    handledClose = true;
    onSkip();
    dialog.close('skipped');
  });

  backBtn.addEventListener('click', () => {
    if (step > 0) {
      step -= 1;
      render();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (step < 2) {
      step += 1;
      render();
      titleEl.focus();
    } else {
      finishWizard();
    }
  });

  dialog.addEventListener('close', () => {
    if (!handledClose && !getState()?.onboarding?.completed) {
      handledClose = true;
      onSkip();
    }
  });
  bindSafeBackdropClose(dialog);

  return {
    open({ isReopen = false } = {}) {
      const state = getState();
      step = 0;
      handledClose = false;
      dialog.returnValue = '';
      draft = {
        userName: state.onboarding.userName || '',
        templateId: 'work',
        includeSamples: !isReopen,
        autostart: Boolean(state.settings.autostart),
        minimizeToTray: Boolean(state.settings.minimizeToTray),
        notificationsEnabled: Boolean(state.settings.notificationsEnabled),
        testMessage: '',
        isReopen,
      };
      render();
      dialog.showModal();
      const first = document.getElementById('wizard-name-input');
      if (first) first.focus();
    },
  };
}
