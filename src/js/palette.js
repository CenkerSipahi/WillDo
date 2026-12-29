/*
 * WillDo — Accessible Command Palette (Ctrl/Cmd + K)
 * Grouped searchable actions, views/lists, and tasks with full keyboard nav.
 */

import { SMART_VIEWS } from './schema.js';
import { SKINS } from './skin.js';
import { bindSafeBackdropClose, el, makeIcon } from './dom.js';

const MAX_TASKS_EMPTY_QUERY = 6;
const MAX_TASKS_WITH_QUERY = 16;

function normalizeQuery(text) {
  return typeof text === 'string' ? text.trim().toLocaleLowerCase('tr') : '';
}

function matchesTerms(haystack, query) {
  if (!query) return true;
  const norm = haystack.toLocaleLowerCase('tr');
  const terms = query.split(/\s+/).filter(Boolean);
  return terms.every((term) => norm.includes(term));
}

export function createCommandPalette({
  getState,
  isDesktopMode,
  isMobileMode = () => document.documentElement.classList.contains('is-mobile'),
  isAlwaysOnTop,
  onNewTask,
  onToggleFocus,
  onOpenStats = () => {},
  onTogglePin,
  onOpenSettings,
  onSyncNow = () => {},
  onOpenSyncSettings = () => {},
  isSyncConnected = () => false,
  onExportBackup,
  onCheckUpdates,
  onOpenQuickAdd,
  onSwitchSkin = () => {},
  onToggleDensity = () => {},
  onCopyMarkdown = () => {},
  onOpenTemplates = () => {},
  onToggleSelectMode = () => {},
  onSelectView,
  onOpenTask,
  onRestoreFocus,
}) {
  const dialog = document.getElementById('command-palette');
  const input = document.getElementById('palette-input');
  const listEl = document.getElementById('palette-listbox');

  let items = [];
  let activeIndex = 0;
  let returnFocusTarget = null;
  let skipRestoreFocus = false;

  function buildItems(query) {
    const state = getState();
    const groups = [];

    const actions = [
      {
        id: 'act-new-task',
        group: 'Eylemler',
        label: 'Yeni görev ekle',
        hint: 'N',
        icon: 'plus',
        keywords: 'yeni gorev görev ekle olustur oluştur task',
        managesFocus: true,
        run: () => onNewTask(),
      },
      {
        id: 'act-focus',
        group: 'Eylemler',
        label: 'Odak sayacı',
        hint: 'Pomodoro',
        icon: 'timer',
        keywords: 'odak sayac sayaç pomodoro zamanlayici timer',
        managesFocus: () => Boolean(document.getElementById('focus-bar')?.hidden),
        run: () => onToggleFocus(),
      },
      {
        id: 'act-stats',
        group: 'Eylemler',
        label: 'İstatistikler & Haftalık Karne',
        hint: 'Rapor',
        icon: 'chart',
        keywords: 'istatistik haftalik karne rapor isi haritasi heatmap seri streak',
        managesFocus: true,
        run: () => onOpenStats(),
      },
    ];

    if (isDesktopMode) {
      const pinned = Boolean(isAlwaysOnTop());
      actions.push({
        id: 'act-pin',
        group: 'Eylemler',
        label: pinned ? 'Her zaman üstte (kapat)' : 'Her zaman üstte (aç)',
        hint: pinned ? 'Açık' : 'Kapalı',
        icon: 'pin',
        keywords: 'her zaman ustte üstte sabitle pin always on top',
        managesFocus: false,
        run: () => onTogglePin(),
      });
    }

    const isCompact = state.settings?.density === 'compact';
    actions.push(
      {
        id: 'act-templates',
        group: 'Eylemler',
        label: 'Görev şablonları',
        hint: 'Şablon',
        icon: 'inbox',
        keywords: 'sablon şablon template tekrar kullan',
        managesFocus: true,
        run: () => onOpenTemplates(),
      },
      {
        id: 'act-copy-markdown',
        group: 'Eylemler',
        label: 'Markdown kopyala',
        hint: 'Özet',
        icon: 'check-circle',
        keywords: 'markdown md kopyala ozet özet pano copy export',
        managesFocus: false,
        run: () => onCopyMarkdown(),
      },
      {
        id: 'act-select-mode',
        group: 'Eylemler',
        label: 'Çoklu seçim modu',
        hint: 'Toplu işlem',
        icon: 'check',
        keywords: 'coklu çoklu secim seçim toplu bulk multi select',
        managesFocus: false,
        run: () => onToggleSelectMode(),
      },
      {
        id: 'act-toggle-density',
        group: 'Eylemler',
        label: isCompact ? 'Yoğunluk: Rahat görünüme geç' : 'Yoğunluk: Kompakt görünüme geç',
        hint: isCompact ? 'Kompakt' : 'Rahat',
        icon: 'refresh',
        keywords: 'yogunluk yoğunluk kompakt rahat density sikisik sıkışık',
        managesFocus: false,
        run: () => onToggleDensity(),
      },
      ...SKINS.map((skin) => ({
        id: `act-skin-${skin.id}`,
        group: 'Eylemler',
        label: `Tema: ${skin.label}`,
        hint: state.settings?.skin === skin.id ? 'Aktif' : 'Skin',
        icon: 'settings',
        keywords: `tema skin gorunum görünüm ${skin.id} ${skin.label}`,
        managesFocus: false,
        run: () => onSwitchSkin(skin.id),
      })),
      {
        id: 'act-sync-now',
        group: 'Eylemler',
        label: 'Şimdi eşitle',
        hint: isSyncConnected() ? 'GitHub Gist' : 'Bağlı değil',
        icon: 'refresh',
        keywords: 'simdi şimdi esitle eşitle sync gist github yenile bulut',
        managesFocus: () => !isSyncConnected(),
        run: () => onSyncNow(),
      },
      {
        id: 'act-sync-settings',
        group: 'Eylemler',
        label: 'Eşitleme ayarları',
        hint: 'Gist',
        icon: 'settings',
        keywords: 'esitleme eşitleme ayarlari ayarları sync gist github token',
        managesFocus: true,
        run: () => onOpenSyncSettings(),
      },
      {
        id: 'act-settings',
        group: 'Eylemler',
        label: 'Ayarlar',
        hint: 'Ctrl+,',
        icon: 'settings',
        keywords: 'ayarlar tercihler sistem gorunum görünüm settings',
        managesFocus: true,
        run: () => onOpenSettings(),
      },
      ...(!isMobileMode()
        ? [
            {
              id: 'act-export',
              group: 'Eylemler',
              label: 'Yedek dışa aktar',
              hint: 'JSON',
              icon: 'inbox',
              keywords: 'yedek disa dışa aktar export backup json',
              managesFocus: false,
              run: () => onExportBackup(),
            },
          ]
        : []),
    );

    if (isDesktopMode) {
      actions.push(
        {
          id: 'act-updates',
          group: 'Eylemler',
          label: 'Güncellemeleri kontrol et',
          hint: 'Releases',
          icon: 'refresh',
          keywords: 'guncelleme güncelleme kontrol et surum sürüm update release',
          managesFocus: false,
          run: () => onCheckUpdates(),
        },
        {
          id: 'act-quick-add',
          group: 'Eylemler',
          label: 'Hızlı görev penceresi',
          hint: 'Mini pencere',
          icon: 'window',
          keywords: 'hizli hızlı gorev görev pencere quick add mini',
          managesFocus: true,
          run: () => onOpenQuickAdd(),
        },
      );
    }

    const matchedActions = actions.filter((a) => matchesTerms(`${a.label} ${a.keywords} ${a.hint}`, query));
    if (matchedActions.length > 0) groups.push({ label: 'Eylemler', entries: matchedActions });

    const extraViewKeywords = {
      matrix: 'eisenhower matris oncelik öncelik kadran 2x2',
      fridge: 'buzdolabi buzdolabı ertele beklet raf arsiv arşiv',
    };
    const views = [
      ...SMART_VIEWS.map((v) => ({
        id: `view-${v.id}`,
        group: 'Görünümler & Listeler',
        label: v.label,
        hint: 'Görünüm',
        icon: v.icon,
        keywords: `${v.label} gorunum görünüm akilli akıllı liste ${extraViewKeywords[v.id] || ''}`,
        managesFocus: true,
        run: () => onSelectView(v.id),
      })),
      ...state.lists.map((l) => ({
        id: `list-${l.id}`,
        group: 'Görünümler & Listeler',
        label: l.name,
        hint: 'Liste',
        color: l.color,
        keywords: `${l.name} liste ozel özel`,
        managesFocus: true,
        run: () => onSelectView(`list:${l.id}`),
      })),
    ];

    const matchedViews = views.filter((v) => matchesTerms(`${v.label} ${v.keywords}`, query));
    if (matchedViews.length > 0) groups.push({ label: 'Görünümler & Listeler', entries: matchedViews });

    const tasksPool = query
      ? state.tasks.filter((t) => {
          const tagsText = Array.isArray(t.tags) ? t.tags.map((x) => `#${x}`).join(' ') : '';
          return matchesTerms(`${t.title} ${t.notes || ''} ${tagsText}`, query);
        })
      : state.tasks.filter((t) => !t.completed);

    const taskEntries = tasksPool
      .slice(0, query ? MAX_TASKS_WITH_QUERY : MAX_TASKS_EMPTY_QUERY)
      .map((t) => {
        const listName = state.lists.find((l) => l.id === t.listId)?.name || '';
        return {
          id: `task-${t.id}`,
          group: 'Görevler',
          label: t.title,
          hint: t.completed ? 'Tamamlandı' : listName || 'Görev',
          icon: t.completed ? 'check-circle' : 'check',
          done: t.completed,
          managesFocus: true,
          run: () => onOpenTask(t.id),
        };
      });

    if (taskEntries.length > 0) groups.push({ label: 'Görevler', entries: taskEntries });

    return groups;
  }

  function updateActiveOption(scroll = false) {
    const optionEls = listEl.querySelectorAll('[role="option"]');
    optionEls.forEach((opt, idx) => {
      const selected = idx === activeIndex;
      opt.setAttribute('aria-selected', String(selected));
      opt.classList.toggle('is-active', selected);
      if (selected) {
        input.setAttribute('aria-activedescendant', opt.id);
        if (scroll) opt.scrollIntoView({ block: 'nearest' });
      }
    });
    if (optionEls.length === 0) {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function executeIndex(idx) {
    const entry = items[idx];
    if (!entry) return;
    skipRestoreFocus =
      typeof entry.managesFocus === 'function' ? Boolean(entry.managesFocus()) : Boolean(entry.managesFocus);
    dialog.close();
    entry.run();
  }

  function renderResults() {
    const query = normalizeQuery(input.value);
    const groups = buildItems(query);
    items = [];
    listEl.innerHTML = '';

    if (groups.length === 0) {
      listEl.appendChild(
        el('div', { class: 'palette-empty', role: 'presentation', text: 'Eşleşen sonuç bulunamadı.' }),
      );
      input.removeAttribute('aria-activedescendant');
      return;
    }

    for (const group of groups) {
      listEl.appendChild(
        el('div', { class: 'palette-group-label', role: 'presentation', text: group.label }),
      );
      for (const entry of group.entries) {
        const idx = items.length;
        items.push(entry);
        const leading = entry.color
          ? el('span', {
              class: 'list-dot',
              style: `background:var(--${entry.color})`,
              'aria-hidden': 'true',
            })
          : makeIcon(entry.icon || 'inbox', 'icon--sm');

        const option = el(
          'button',
          {
            type: 'button',
            id: `palette-opt-${idx}`,
            class: `palette-item${entry.done ? ' is-done' : ''}`,
            role: 'option',
            tabindex: '-1',
            'aria-selected': 'false',
            onmousemove: () => {
              if (activeIndex !== idx) {
                activeIndex = idx;
                updateActiveOption(false);
              }
            },
            onclick: () => executeIndex(idx),
          },
          [
            el('span', { class: 'palette-item-left' }, [
              leading,
              el('span', { class: 'palette-item-label', text: entry.label }),
            ]),
            entry.hint ? el('span', { class: 'palette-item-hint', text: entry.hint }) : null,
          ],
        );
        listEl.appendChild(option);
      }
    }

    activeIndex = 0;
    updateActiveOption(false);
  }

  input.addEventListener('input', () => renderResults());

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      if (items.length === 0) return;
      e.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      updateActiveOption(true);
    } else if (e.key === 'ArrowUp') {
      if (items.length === 0) return;
      e.preventDefault();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      updateActiveOption(true);
    } else if (e.key === 'Enter') {
      if (items.length === 0) return;
      e.preventDefault();
      executeIndex(activeIndex);
    }
  });

  bindSafeBackdropClose(dialog);

  dialog.addEventListener('close', () => {
    const target = returnFocusTarget;
    const skipRestore = skipRestoreFocus;
    returnFocusTarget = null;
    skipRestoreFocus = false;
    input.removeAttribute('aria-activedescendant');
    if (!skipRestore && typeof onRestoreFocus === 'function') {
      onRestoreFocus(target);
    }
  });

  return {
    open(triggerTarget = null) {
      if (dialog.open) return;
      returnFocusTarget = triggerTarget;
      skipRestoreFocus = false;
      input.value = '';
      renderResults();
      dialog.showModal();
      input.focus();
    },
    isOpen() {
      return dialog.open;
    },
  };
}
