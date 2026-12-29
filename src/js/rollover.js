/*
 * WillDo — "Dünü Devret" Overdue Task Triage Dialog Controller.
 * Zero innerHTML injection; uses el()/textContent only.
 */

import { announce, bindSafeBackdropClose, el, formatShortDate, makeIcon } from './dom.js';
import { formatEstimate } from './nlp.js';
import { PRIORITY_LABELS } from './schema.js';

export function createRolloverDialog({
  dialogEl,
  getOverdueTasks = () => [],
  onAction = () => {},
  onMoveAllToday = () => {},
  onRestoreFocus = () => {},
} = {}) {
  if (!dialogEl) {
    return {
      open() {},
      close() {},
      refresh() {},
      isOpen: () => false,
    };
  }

  bindSafeBackdropClose(dialogEl);

  dialogEl.addEventListener('close', () => {
    onRestoreFocus?.();
  });

  function closeDialog() {
    if (!dialogEl.open) return;
    dialogEl.close();
  }

  function invokeAndRefresh(fn) {
    const result = fn();
    if (result && typeof result.then === 'function') {
      result.then(() => afterAction());
    } else {
      afterAction();
    }
  }

  function afterAction() {
    const remaining = safeTasks();
    if (remaining.length === 0) {
      announce('Gecikmiş görev kalmadı.');
      closeDialog();
      return;
    }
    render(remaining);
    announce(`${remaining.length} gecikmiş görev kaldı.`);
  }

  function safeTasks() {
    const list = getOverdueTasks();
    return Array.isArray(list) ? list : [];
  }

  function buildMetaChips(task) {
    const chips = [];
    if (task.due) {
      chips.push(
        el('span', { class: 'pill-badge pill-badge--danger' }, [
          makeIcon('calendar', 'icon--xs'),
          el('span', { text: formatShortDate(task.due) }),
        ]),
      );
    }
    if (task.listName) {
      chips.push(
        el('span', { class: 'pill-badge', text: task.listName }),
      );
    }
    const est = formatEstimate(task.estimateMin);
    if (est) {
      chips.push(
        el('span', { class: 'pill-badge' }, [
          makeIcon('clock', 'icon--xs'),
          el('span', { text: `~${est}` }),
        ]),
      );
    }
    if (task.priority && task.priority !== 'none' && PRIORITY_LABELS[task.priority]) {
      const pTone =
        task.priority === 'high'
          ? 'pill-badge pill-badge--danger'
          : task.priority === 'medium'
            ? 'pill-badge pill-badge--warn'
            : 'pill-badge';
      chips.push(
        el('span', {
          class: pTone,
          text: PRIORITY_LABELS[task.priority],
        }),
      );
    }
    return chips;
  }

  function buildActionButton(label, iconName, cls, onClick, ariaLabel) {
    return el(
      'button',
      {
        type: 'button',
        class: `btn btn--compact ${cls}`.trim(),
        'aria-label': ariaLabel || label,
        onclick: onClick,
      },
      [iconName ? makeIcon(iconName, 'icon--xs') : null, el('span', { text: label })],
    );
  }

  function render(tasks = safeTasks()) {
    const header = el('header', { class: 'sheet-header' }, [
      el('div', {}, [
        el('h2', { id: 'rollover-dialog-title', class: 't-title-3', text: 'Dünü Devret' }),
        el('p', {
          class: 't-footnote t-secondary',
          text:
            tasks.length > 0
              ? `${tasks.length} gecikmiş görev kararınızı bekliyor.`
              : 'Gecikmiş görev kalmadı.',
        }),
      ]),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--icon',
          'aria-label': 'Kapat',
          onclick: () => closeDialog(),
        },
        [makeIcon('x', 'icon--sm')],
      ),
    ]);

    const bodyChildren = [];
    if (tasks.length === 0) {
      bodyChildren.push(
        el('div', { class: 'empty-state' }, [
          el('div', { class: 'empty-icon' }, [makeIcon('check-circle')]),
          el('p', { class: 't-subhead t-secondary', text: 'Tüm gecikmiş görevler temizlendi.' }),
        ]),
      );
    } else {
      const list = el(
        'ul',
        { class: 'rollover-list', role: 'list', 'aria-label': 'Gecikmiş görevler' },
        tasks.map((task) =>
          el('li', { class: 'rollover-item', 'data-task-id': task.id }, [
            el('div', { class: 'rollover-item-main' }, [
              el('span', { class: 'rollover-item-title', text: task.title }),
              el('div', { class: 'rollover-item-meta' }, buildMetaChips(task)),
            ]),
            el('div', { class: 'rollover-actions' }, [
              buildActionButton(
                'Bugüne al',
                'sun',
                'btn--tinted',
                () => invokeAndRefresh(() => onAction(task.id, 'today')),
                `${task.title} görevini bugüne al`,
              ),
              buildActionButton(
                'Yarına ertele',
                'calendar',
                'btn--tinted',
                () => invokeAndRefresh(() => onAction(task.id, 'tomorrow')),
                `${task.title} görevini yarına ertele`,
              ),
              buildActionButton(
                'Tamamla',
                'check',
                'btn--plain',
                () => invokeAndRefresh(() => onAction(task.id, 'complete')),
                `${task.title} görevini tamamla`,
              ),
              buildActionButton(
                'Sil',
                'trash',
                'btn--destructive-plain',
                () => invokeAndRefresh(() => onAction(task.id, 'delete')),
                `${task.title} görevini sil`,
              ),
            ]),
          ]),
        ),
      );
      bodyChildren.push(list);
    }

    const body = el('div', {}, bodyChildren);

    const footer = el('footer', { class: 'sheet-actions sheet-actions--end' }, [
      el('button', {
        type: 'button',
        class: 'btn btn--plain',
        text: 'Daha sonra',
        onclick: () => closeDialog(),
      }),
      tasks.length > 0
        ? el('button', {
            type: 'button',
            class: 'btn btn--prominent',
            text: 'Tümünü bugüne al',
            onclick: () => invokeAndRefresh(() => onMoveAllToday()),
          })
        : null,
    ]);

    dialogEl.setAttribute('aria-labelledby', 'rollover-dialog-title');
    dialogEl.replaceChildren(el('div', { class: 'sheet' }, [header, body, footer]));
  }

  return {
    open() {
      const tasks = safeTasks();
      render(tasks);
      if (!dialogEl.open && typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      }
      announce(
        tasks.length > 0
          ? `Dünü Devret açıldı. ${tasks.length} gecikmiş görev var.`
          : 'Gecikmiş görev yok.',
      );
    },

    close() {
      closeDialog();
    },

    refresh() {
      const tasks = safeTasks();
      if (tasks.length === 0 && dialogEl.open) {
        announce('Gecikmiş görev kalmadı.');
        closeDialog();
        return;
      }
      render(tasks);
    },

    isOpen() {
      return Boolean(dialogEl.open);
    },
  };
}
