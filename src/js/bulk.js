/*
 * WillDo — Multi-Select & Floating Bulk Action Bar Controller.
 * Zero innerHTML injection; uses el()/textContent only.
 */

import { announce, el, makeIcon } from './dom.js';
import { normalizeTag } from './tags.js';

export function createBulkController({
  barEl,
  getOrderedVisibleTaskIds = () => [],
  onBulkAction = () => {},
  onSelectionChange = () => {},
  getLists = () => [],
} = {}) {
  const selected = new Set();
  let selectionMode = false;
  let anchorId = null;
  let tagPopoverOpen = false;
  let currentLists = null;

  function visibleIds() {
    const ids = getOrderedVisibleTaskIds();
    return Array.isArray(ids) ? ids : [];
  }

  function resolveLists() {
    if (Array.isArray(currentLists)) return currentLists;
    const raw = getLists?.();
    return Array.isArray(raw) ? raw : [];
  }

  function orderedSelectedIds() {
    const out = [];
    const seen = new Set();
    for (const id of visibleIds()) {
      if (selected.has(id) && !seen.has(id)) {
        out.push(id);
        seen.add(id);
      }
    }
    for (const id of selected) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
  }

  function notify() {
    render();
    onSelectionChange(orderedSelectedIds(), { selectionMode });
  }

  function selectRangeTo(targetId) {
    const ids = visibleIds();
    const targetIdx = ids.indexOf(targetId);
    if (targetIdx === -1) {
      selected.add(targetId);
      anchorId = targetId;
      return;
    }
    const anchorIdx = anchorId !== null ? ids.indexOf(anchorId) : -1;
    if (anchorIdx === -1) {
      selected.add(targetId);
      anchorId = targetId;
      return;
    }
    const start = Math.min(anchorIdx, targetIdx);
    const end = Math.max(anchorIdx, targetIdx);
    for (let i = start; i <= end; i += 1) {
      selected.add(ids[i]);
    }
  }

  function fireAction(action, payload) {
    const ids = orderedSelectedIds();
    if (ids.length === 0) return;
    tagPopoverOpen = false;
    onBulkAction(action, ids, payload);
  }

  function buildTagPopover(disabled) {
    if (!tagPopoverOpen || disabled) return null;
    const input = el('input', {
      type: 'text',
      class: 'field',
      placeholder: 'etiket',
      maxlength: '32',
      'aria-label': 'Eklenecek etiket',
    });

    const submit = () => {
      const tag = normalizeTag(input.value);
      if (!tag) {
        input.focus();
        return;
      }
      fireAction('tag', tag);
    };

    const form = el(
      'form',
      {
        class: 'bulk-tag-popover',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
        onkeydown: (e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            tagPopoverOpen = false;
            render();
          }
        },
      },
      [
        input,
        el('button', { type: 'submit', class: 'btn btn--prominent btn--compact', text: 'Ekle' }),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--icon',
            'aria-label': 'İptal',
            onclick: () => {
              tagPopoverOpen = false;
              render();
            },
          },
          [makeIcon('x', 'icon--xs')],
        ),
      ],
    );

    queueMicrotask(() => {
      input.focus();
    });
    return form;
  }

  function render() {
    if (!barEl) return;
    const count = selected.size;
    const active = selectionMode || count > 0;
    barEl.hidden = !active;
    barEl.setAttribute('aria-hidden', active ? 'false' : 'true');
    if (!active) {
      barEl.replaceChildren();
      return;
    }

    const disabled = count === 0;
    const labelText =
      count > 0 ? `${count} görev seçili` : 'Seçim modu — görevlere tıklayın';

    const lists = resolveLists();
    const moveSelect = el(
      'select',
      {
        class: 'field bulk-select',
        'aria-label': 'Listeye taşı',
        disabled: disabled || lists.length === 0,
        onchange: (e) => {
          const listId = e.target.value;
          if (!listId) return;
          e.target.value = '';
          fireAction('move', listId);
        },
      },
      [
        el('option', { value: '', text: 'Listeye taşı…' }),
        ...lists.map((l) => el('option', { value: l.id, text: l.name })),
      ],
    );

    const actions = el('div', { class: 'bulk-bar-actions' }, [
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--tinted btn--compact',
          disabled,
          onclick: () => fireAction('today'),
        },
        [makeIcon('sun', 'icon--xs'), el('span', { text: 'Bugüne al' })],
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--tinted btn--compact',
          disabled,
          onclick: () => fireAction('tomorrow'),
        },
        [makeIcon('calendar', 'icon--xs'), el('span', { text: 'Yarına ertele' })],
      ),
      moveSelect,
      el('div', { class: 'bulk-tag-wrap' }, [
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--tinted btn--compact',
            disabled,
            'aria-expanded': tagPopoverOpen ? 'true' : 'false',
            onclick: () => {
              tagPopoverOpen = !tagPopoverOpen;
              render();
            },
          },
          [makeIcon('tag', 'icon--xs'), el('span', { text: 'Etiket ekle' })],
        ),
        buildTagPopover(disabled),
      ]),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--tinted btn--compact',
          disabled,
          onclick: () => fireAction('complete'),
        },
        [makeIcon('check', 'icon--xs'), el('span', { text: 'Tamamla' })],
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--destructive-plain btn--compact',
          disabled,
          onclick: () => fireAction('delete'),
        },
        [makeIcon('trash', 'icon--xs'), el('span', { text: 'Sil' })],
      ),
      el('button', {
        type: 'button',
        class: 'btn btn--plain btn--compact',
        text: 'Seçimi temizle',
        onclick: () => {
          controller.clear();
          announce('Seçim temizlendi.');
        },
      }),
    ]);

    barEl.replaceChildren(
      el('span', { class: 'bulk-bar-count', role: 'status', 'aria-live': 'polite', text: labelText }),
      actions,
    );
  }

  const controller = {
    setSelectionMode(enabled) {
      const next = Boolean(enabled);
      if (selectionMode === next) return;
      selectionMode = next;
      if (!next) {
        selected.clear();
        anchorId = null;
        tagPopoverOpen = false;
      }
      notify();
    },

    toggleSelectionMode() {
      controller.setSelectionMode(!selectionMode);
      return selectionMode;
    },

    isSelectionMode() {
      return selectionMode;
    },

    handleItemClick(taskId, event) {
      if (!taskId) return false;
      const mod = Boolean(event?.ctrlKey || event?.metaKey);
      const shift = Boolean(event?.shiftKey);

      if (shift) {
        selectionMode = true;
        selectRangeTo(taskId);
        notify();
        return true;
      }
      if (mod || selectionMode) {
        selectionMode = true;
        if (selected.has(taskId)) selected.delete(taskId);
        else selected.add(taskId);
        anchorId = taskId;
        notify();
        return true;
      }
      return false;
    },

    toggle(taskId) {
      if (!taskId) return;
      if (selected.has(taskId)) selected.delete(taskId);
      else selected.add(taskId);
      anchorId = taskId;
      notify();
    },

    select(taskId) {
      if (!taskId) return;
      selected.add(taskId);
      anchorId = taskId;
      notify();
    },

    selectAll() {
      const ids = visibleIds();
      selected.clear();
      for (const id of ids) selected.add(id);
      if (ids.length > 0) {
        selectionMode = true;
        anchorId = ids[0];
      }
      notify();
    },

    clear() {
      selected.clear();
      anchorId = null;
      tagPopoverOpen = false;
      selectionMode = false;
      notify();
    },

    prune(validIds) {
      const allowed = validIds instanceof Set ? validIds : new Set(validIds || []);
      let changed = false;
      for (const id of selected) {
        if (!allowed.has(id)) {
          selected.delete(id);
          changed = true;
        }
      }
      if (anchorId !== null && !allowed.has(anchorId)) anchorId = null;
      if (changed) notify();
    },

    has(id) {
      return selected.has(id);
    },

    getSelectedIds() {
      return orderedSelectedIds();
    },

    size() {
      return selected.size;
    },

    setLists(lists) {
      currentLists = Array.isArray(lists) ? lists : null;
      if (barEl && !barEl.hidden) render();
    },

    render,
  };

  render();
  return controller;
}
