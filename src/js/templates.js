/*
 * WillDo — Reusable Task Templates & Templates Dialog Controller.
 * Zero innerHTML injection; uses el()/textContent only.
 */

import { announce, bindSafeBackdropClose, el, makeIcon } from './dom.js';
import { formatEstimate } from './nlp.js';
import { VALID_RECURRENCES } from './recurrence.js';
import { clampInt, isValidIsoDate, isoOffset, PRIORITY_LABELS, uid, VALID_PRIORITIES } from './schema.js';
import { normalizeTagList } from './tags.js';

export const MAX_TEMPLATES = 100;
const MAX_TEMPLATE_NAME_LEN = 80;
const MAX_TEMPLATE_TITLE_LEN = 200;
const MAX_TEMPLATE_NOTES_LEN = 2000;
const MAX_TEMPLATE_SUBTASKS = 40;

export const STARTER_TEMPLATES = [
  {
    id: 'tpl_weekly_release',
    name: 'Haftalık Yayın Kontrolü',
    title: 'Haftalık yayın kontrol listesi',
    notes: 'Sürüm çıkmadan önce temel doğrulama, yedekleme ve duyuru adımlarını tamamla.',
    priority: 'high',
    recurrence: 'weekly',
    tags: ['yayın', 'kontrol'],
    estimateMin: 60,
    subtasks: [
      { title: 'Değişiklik günlüğünü (CHANGELOG) güncelle' },
      { title: 'Kritik akışları ve regresyon testlerini çalıştır' },
      { title: 'Mevcut verilerin yedeğini al' },
      { title: 'Sürüm etiketini oluştur ve derlemeyi doğrula' },
      { title: 'Ekibe kısa yayın özetini paylaş' },
    ],
  },
  {
    id: 'tpl_deep_work_prep',
    name: 'Derin Çalışma Hazırlığı',
    title: 'Derin çalışma bloğu',
    notes: 'Bölünmeden odaklanmak için çalışma ortamını ve hedefi netleştir.',
    priority: 'medium',
    recurrence: 'none',
    tags: ['odak', 'planlama'],
    estimateMin: 15,
    subtasks: [
      { title: 'Bu blok için tek bir net çıktı tanımla' },
      { title: 'Telefon ve masaüstü bildirimlerini sessize al' },
      { title: 'İlgisiz sekmeleri ve mesajlaşma araçlarını kapat' },
      { title: 'Su hazırla ve odak sayacını başlat' },
    ],
  },
];

function normalizeTsMs(val, fallback = 0) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n);
}

function normalizeEstimate(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return null;
  return clampInt(n, 1, 1440, 1);
}

function normalizeTemplateSubtasks(rawSubtasks) {
  if (!Array.isArray(rawSubtasks)) return [];
  const out = [];
  for (const item of rawSubtasks) {
    const rawTitle = typeof item === 'string' ? item : item?.title;
    const title = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, MAX_TEMPLATE_TITLE_LEN) : '';
    if (!title) continue;
    out.push({ title });
    if (out.length >= MAX_TEMPLATE_SUBTASKS) break;
  }
  return out;
}

export function normalizeTemplates(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seenIds = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, MAX_TEMPLATE_TITLE_LEN) : '';
    const name = typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, MAX_TEMPLATE_NAME_LEN)
      : title.slice(0, MAX_TEMPLATE_NAME_LEN);
    if (!name || !title) continue;

    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uid('tpl');
    if (seenIds.has(id)) id = uid('tpl');
    seenIds.add(id);

    const priority =
      typeof raw.priority === 'string' && VALID_PRIORITIES.has(raw.priority) ? raw.priority : 'none';
    const recurrence =
      typeof raw.recurrence === 'string' && VALID_RECURRENCES.has(raw.recurrence) ? raw.recurrence : 'none';
    const notes = typeof raw.notes === 'string' ? raw.notes.slice(0, MAX_TEMPLATE_NOTES_LEN) : '';

    out.push({
      id,
      name,
      title,
      notes,
      priority,
      recurrence,
      tags: normalizeTagList(raw.tags),
      estimateMin: normalizeEstimate(raw.estimateMin),
      subtasks: normalizeTemplateSubtasks(raw.subtasks),
      updatedAt: normalizeTsMs(raw.updatedAt, normalizeTsMs(raw.createdAt, 0)),
    });

    if (out.length >= MAX_TEMPLATES) break;
  }
  return out;
}

export function taskToTemplate(task, name) {
  if (!task || typeof task !== 'object') return null;
  const title = typeof task.title === 'string' ? task.title.trim().slice(0, MAX_TEMPLATE_TITLE_LEN) : '';
  if (!title) return null;
  const templateName =
    typeof name === 'string' && name.trim()
      ? name.trim().slice(0, MAX_TEMPLATE_NAME_LEN)
      : title.slice(0, MAX_TEMPLATE_NAME_LEN);

  return {
    id: uid('tpl'),
    name: templateName,
    title,
    notes: typeof task.notes === 'string' ? task.notes.slice(0, MAX_TEMPLATE_NOTES_LEN) : '',
    priority:
      typeof task.priority === 'string' && VALID_PRIORITIES.has(task.priority) ? task.priority : 'none',
    recurrence:
      typeof task.recurrence === 'string' && VALID_RECURRENCES.has(task.recurrence) ? task.recurrence : 'none',
    tags: normalizeTagList(task.tags),
    estimateMin: normalizeEstimate(task.estimateMin),
    subtasks: normalizeTemplateSubtasks(task.subtasks),
    updatedAt: Date.now(),
  };
}

export function instantiateTemplate(template, listId = 'personal', todayIso = isoOffset(0), uidFn = uid) {
  if (!template || typeof template !== 'object') return null;
  const title = typeof template.title === 'string' ? template.title.trim() : '';
  if (!title) return null;
  const makeId = typeof uidFn === 'function' ? uidFn : uid;
  const due = isValidIsoDate(todayIso) ? todayIso : '';
  const subtasks = normalizeTemplateSubtasks(template.subtasks).map((st) => ({
    id: makeId('st'),
    title: st.title,
    done: false,
  }));

  const now = Date.now();
  return {
    id: makeId('t'),
    title,
    notes: typeof template.notes === 'string' ? template.notes : '',
    due,
    dueTime: '',
    snoozedUntil: null,
    notifiedAt: null,
    priority:
      typeof template.priority === 'string' && VALID_PRIORITIES.has(template.priority)
        ? template.priority
        : 'none',
    flagged: false,
    listId: typeof listId === 'string' && listId.trim() ? listId.trim() : 'personal',
    completed: false,
    completedAt: null,
    recurrence:
      typeof template.recurrence === 'string' && VALID_RECURRENCES.has(template.recurrence)
        ? template.recurrence
        : 'none',
    tags: normalizeTagList(template.tags),
    estimateMin: normalizeEstimate(template.estimateMin),
    dependsOn: null,
    bucket: 'active',
    timeBlock: null,
    streakCount: 0,
    lastStreakDate: null,
    order: 0,
    subtasks,
    createdAt: now,
    updatedAt: now,
  };
}

export function createTemplatesDialog({
  dialogEl,
  getTemplates = () => [],
  onUseTemplate = () => {},
  onDeleteTemplate = () => {},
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
    if (dialogEl.open) dialogEl.close();
  }

  function safeTemplates() {
    const raw = getTemplates();
    return Array.isArray(raw) ? raw : [];
  }

  function render() {
    const templates = safeTemplates();

    const header = el('header', { class: 'sheet-header' }, [
      el('div', {}, [
        el('h2', { id: 'templates-dialog-title', class: 't-title-3', text: 'Görev Şablonları' }),
        el('p', {
          class: 't-footnote t-secondary',
          text:
            templates.length > 0
              ? `${templates.length} kayıtlı şablon`
              : 'Henüz kayıtlı şablon yok.',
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

    const bodyContent =
      templates.length === 0
        ? [
            el('div', { class: 'empty-state' }, [
              el('div', { class: 'empty-icon' }, [makeIcon('inbox')]),
              el('p', { class: 't-subhead t-secondary', text: 'Bir görevi şablon olarak kaydederek tekrar kullanabilirsiniz.' }),
            ]),
          ]
        : [
            el(
              'ul',
              { class: 'template-list', role: 'list', 'aria-label': 'Şablonlar' },
              templates.map((tpl) => {
                const est = formatEstimate(tpl.estimateMin);
                const meta = [];
                if (Array.isArray(tpl.subtasks) && tpl.subtasks.length > 0) {
                  meta.push(
                    el('span', {
                      class: 'pill-badge',
                      text: `${tpl.subtasks.length} alt görev`,
                    }),
                  );
                }
                if (est) {
                  meta.push(
                    el('span', { class: 'pill-badge' }, [
                      makeIcon('clock', 'icon--xs'),
                      el('span', { text: `~${est}` }),
                    ]),
                  );
                }
                if (tpl.priority && tpl.priority !== 'none' && PRIORITY_LABELS[tpl.priority]) {
                  const pTone =
                    tpl.priority === 'high'
                      ? 'pill-badge pill-badge--danger'
                      : tpl.priority === 'medium'
                        ? 'pill-badge pill-badge--warn'
                        : 'pill-badge';
                  meta.push(
                    el('span', {
                      class: pTone,
                      text: PRIORITY_LABELS[tpl.priority],
                    }),
                  );
                }
                if (Array.isArray(tpl.tags)) {
                  for (const tag of tpl.tags) {
                    meta.push(
                      el('span', { class: 'pill-badge pill-badge--accent', text: `#${tag}` }),
                    );
                  }
                }

                return el('li', { class: 'template-card', 'data-template-id': tpl.id }, [
                  el('strong', { class: 't-headline', text: tpl.name }),
                  tpl.title && tpl.title !== tpl.name
                    ? el('span', { class: 't-footnote t-secondary', text: tpl.title })
                    : null,
                  meta.length > 0 ? el('div', { class: 'template-meta' }, meta) : null,
                  el('div', { class: 'template-card-actions' }, [
                    el('button', {
                      type: 'button',
                      class: 'btn btn--prominent btn--compact',
                      text: 'Kullan',
                      'aria-label': `${tpl.name} şablonunu kullan`,
                      onclick: () => {
                        onUseTemplate(tpl);
                        announce(`${tpl.name} şablonundan görev oluşturuldu.`);
                        closeDialog();
                      },
                    }),
                    el(
                      'button',
                      {
                        type: 'button',
                        class: 'btn btn--destructive-plain btn--compact',
                        'aria-label': `${tpl.name} şablonunu sil`,
                        onclick: () => {
                          onDeleteTemplate(tpl.id);
                          announce(`${tpl.name} şablonu silindi.`);
                          render();
                        },
                      },
                      [makeIcon('trash', 'icon--xs'), el('span', { text: 'Sil' })],
                    ),
                  ]),
                ]);
              }),
            ),
          ];

    const body = el('div', {}, bodyContent);

    const footer = el('footer', { class: 'sheet-actions sheet-actions--end' }, [
      el('button', {
        type: 'button',
        class: 'btn btn--plain',
        text: 'Kapat',
        onclick: () => closeDialog(),
      }),
    ]);

    dialogEl.setAttribute('aria-labelledby', 'templates-dialog-title');
    dialogEl.replaceChildren(el('div', { class: 'sheet' }, [header, body, footer]));
  }

  return {
    open() {
      render();
      if (!dialogEl.open && typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      }
      const count = safeTemplates().length;
      announce(`Şablonlar penceresi açıldı. ${count} şablon mevcut.`);
    },

    close() {
      closeDialog();
    },

    refresh() {
      if (dialogEl.open) render();
    },

    isOpen() {
      return Boolean(dialogEl.open);
    },
  };
}
