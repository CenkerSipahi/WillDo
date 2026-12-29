/*
 * WillDo — Compact Quick-Add Window (460x188)
 * Calls add_quick_task IPC ONLY — never overwrites full data.json!
 */

import { parseQuickInput } from './nlp.js';
import { isValidIsoDate, isValidTime, isoOffset } from './schema.js';
import { applyDensity, applySkin } from './skin.js';
import { el, installWebViewHardening } from './dom.js';
import { createVoiceDictation, isVoiceSupported } from './voice.js';
import {
  addQuickTaskIPC,
  hideQuickAddWindow,
  isDesktop,
  listenEvent,
  loadInitialState,
  reloadDesktopState,
} from './storage.js';

const form = document.getElementById('qa-form');
const titleInput = document.getElementById('qa-title');
const voiceBtn = document.getElementById('qa-voice-btn');
const previewEl = document.getElementById('qa-preview');
const listSelect = document.getElementById('qa-list');
const dueInput = document.getElementById('qa-due');
const timeInput = document.getElementById('qa-time');
const errorEl = document.getElementById('qa-error');
const submitBtn = document.getElementById('qa-submit');
const cancelBtn = document.getElementById('qa-cancel');

installWebViewHardening(isDesktop());

let submitting = false;
let voiceBaseText = '';
let voiceController = null;

if (voiceBtn && isVoiceSupported()) {
  voiceBtn.hidden = false;
  voiceController = createVoiceDictation({
    lang: 'tr-TR',
    onStateChange: (listening) => {
      voiceBtn.classList.toggle('is-listening', listening);
      voiceBtn.setAttribute('aria-pressed', String(listening));
      voiceBtn.setAttribute('title', listening ? 'Dinlemeyi durdur' : 'Sesle görev yaz');
      if (listening) {
        voiceBaseText = titleInput.value.trim();
        setError('');
      }
    },
    onInterim: (text) => {
      titleInput.value = voiceBaseText ? `${voiceBaseText} ${text}` : text;
      renderPreview();
    },
    onFinal: (text) => {
      const merged = voiceBaseText ? `${voiceBaseText} ${text}` : text;
      titleInput.value = merged;
      voiceBaseText = merged.trim();
      renderPreview();
      titleInput.focus();
    },
    onError: (msg) => {
      setError(msg);
    },
  });
  voiceBtn.addEventListener('click', () => {
    voiceController?.start();
  });
}

function setError(msg) {
  if (!errorEl) return;
  errorEl.textContent = msg || '';
  errorEl.hidden = !msg;
}

function renderPreview() {
  if (!previewEl || !titleInput) return;
  const parsed = parseQuickInput(titleInput.value, isoOffset(0));
  previewEl.innerHTML = '';
  if (!parsed.tokens.length) {
    previewEl.hidden = true;
    return;
  }
  for (const token of parsed.tokens.slice(0, 6)) {
    previewEl.appendChild(
      el('span', { class: `nlp-chip nlp-chip--${token.kind}`, text: token.label }),
    );
  }
  previewEl.hidden = false;
}

function applyStateAppearance(s) {
  if (!s?.settings) return;
  applySkin(s.settings.skin);
  applyDensity(s.settings.density);
}

async function refreshLists() {
  if (!listSelect) return;
  try {
    const loaded = isDesktop() ? await reloadDesktopState() : await loadInitialState();
    const s = loaded?.state;
    if (!s) return;
    applyStateAppearance(s);
    if (!s.lists?.length) return;
    const prev = listSelect.value;
    listSelect.innerHTML = '';
    for (const list of s.lists) {
      const opt = document.createElement('option');
      opt.value = list.id;
      opt.textContent = list.name;
      if (list.id === prev) opt.selected = true;
      listSelect.appendChild(opt);
    }
  } catch {
    // Keep existing list options if read fails temporarily
  }
}

function focusInput() {
  setError('');
  renderPreview();
  titleInput?.focus();
  titleInput?.select();
}

async function closeWindow() {
  voiceController?.stop();
  voiceBaseText = '';
  setError('');
  form?.reset();
  renderPreview();
  if (isDesktop()) {
    try {
      await hideQuickAddWindow();
    } catch {
      // Ignore hide failure
    }
  }
}

titleInput?.addEventListener('input', renderPreview);

form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (submitting) return;

  const todayIso = isoOffset(0);
  const parsed = parseQuickInput(titleInput.value, todayIso);
  if (!parsed.title) {
    setError('Görev başlığı boş olamaz.');
    titleInput.focus();
    return;
  }

  // Manual field selectors take precedence over NLP tokens
  const manualDue = isValidIsoDate(dueInput.value) ? dueInput.value : '';
  const manualTime = isValidTime(timeInput.value) ? timeInput.value : '';
  const due = manualDue || parsed.due || (manualTime ? todayIso : null);
  const dueTime = due ? (manualTime || parsed.dueTime || null) : null;

  const listId = listSelect.value || null;
  const payload = {
    title: parsed.title,
    listId,
    due,
    dueTime,
    tags: parsed.tags,
  };
  if (parsed.priority !== 'none') payload.priority = parsed.priority;
  if (parsed.recurrence !== 'none') payload.recurrence = parsed.recurrence;
  if (parsed.estimateMin !== null) payload.estimateMin = parsed.estimateMin;

  submitting = true;
  submitBtn.disabled = true;
  setError('');

  try {
    if (!isDesktop()) {
      setError('Bu pencere masaüstü uygulamasında çalışır.');
      return;
    }
    await addQuickTaskIPC(payload);
    await closeWindow();
  } catch {
    setError('Görev kaydedilemedi. Tekrar deneyin.');
  } finally {
    submitting = false;
    submitBtn.disabled = false;
  }
});

cancelBtn?.addEventListener('click', () => {
  closeWindow();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeWindow();
  }
});

async function init() {
  await refreshLists();
  focusInput();

  if (isDesktop()) {
    await listenEvent('quick-add:focus-input', async () => {
      await refreshLists();
      focusInput();
    });
    await listenEvent('data:updated', async () => {
      await refreshLists();
    });
  }
}

init();
