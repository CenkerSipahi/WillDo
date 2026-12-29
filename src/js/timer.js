/*
 * WillDo — Drift-free Pomodoro Focus Timer & Statistics Dialog
 * Uses target timestamp (endsAt - Date.now()) so tab/window throttling never drifts.
 */

import { formatLocalDate, isoOffset, uid } from './schema.js';
import { createAmbientMixer } from './ambient.js';
import {
  computeHeatmapData,
  computeWeeklyReport,
  renderHeatmap,
  renderWeeklyReport,
} from './analytics.js';
import { announce, bindSafeBackdropClose, el, makeIcon } from './dom.js';

const FOCUS_PROFILES = {
  '25-5': { pomodoroMinutes: 25, breakMinutes: 5, label: '25/5' },
  '50-10': { pomodoroMinutes: 50, breakMinutes: 10, label: '50/10' },
  '15-3': { pomodoroMinutes: 15, breakMinutes: 3, label: '15/3' },
};

function formatClock(totalSeconds) {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function createFocusTimer({
  getState,
  onSessionCompleted,
  onUpdateSettings = () => {},
  onQuietStateChange = () => {},
  onToggleSubtask = () => {},
  onOpenCustomSettings = () => {},
}) {
  const barEl = document.getElementById('focus-bar');
  const phaseEl = document.getElementById('focus-phase-badge');
  const countdownEl = document.getElementById('focus-countdown');
  const taskLabelEl = document.getElementById('focus-task-label');
  const hudSubtasksEl = document.getElementById('focus-hud-subtasks');
  const startPauseBtn = document.getElementById('btn-focus-toggle');
  const resetBtn = document.getElementById('btn-focus-reset');
  const skipBtn = document.getElementById('btn-focus-skip');
  const statsBtn = document.getElementById('btn-focus-stats');
  const hudBtn = document.getElementById('btn-focus-hud');
  const ambientBtn = document.getElementById('btn-ambient-toggle');
  const ambientPopover = document.getElementById('ambient-popover');
  const ambientMasterSwitch = document.getElementById('ambient-master-switch');
  const closeBarBtn = document.getElementById('btn-focus-close');

  const ambientMixer = createAmbientMixer();
  const profileButtons = barEl ? [...barEl.querySelectorAll('.focus-profile-btn[data-focus-profile]')] : [];

  const statsDialog = document.getElementById('focus-stats-dialog');
  const statsBody = document.getElementById('focus-stats-body');
  const statsCloseBtn = document.getElementById('btn-close-focus-stats');

  let open = false;
  let hudMode = false;
  let ambientOpen = false;
  let lastQuietActive = null;
  let phase = 'work'; // 'work' | 'break'
  let running = false;
  let endsAt = null;
  let remainingMs = getPhaseDurationMs('work');
  let sessionStartedAt = null;
  let linkedTaskId = null;
  let tickTimer = null;
  let lastPomodoroMinutes = getPhaseDurationMin('work');
  let lastBreakMinutes = getPhaseDurationMin('break');

  function getPhaseDurationMin(p) {
    const settings = getState()?.settings;
    if (p === 'break') return settings?.breakMinutes ?? 5;
    return settings?.pomodoroMinutes ?? 25;
  }

  function getPhaseDurationMs(p) {
    return getPhaseDurationMin(p) * 60 * 1000;
  }

  function getLinkedTask() {
    if (!linkedTaskId) return null;
    return getState()?.tasks?.find((t) => t.id === linkedTaskId) ?? null;
  }

  function getLinkedTaskTitle() {
    const task = getLinkedTask();
    return task ? task.title : 'Serbest odak oturumu';
  }

  function syncQuietState() {
    const quietEnabled = getState()?.settings?.focusQuietMode !== false;
    const nextQuiet = Boolean(running && phase === 'work' && quietEnabled);
    if (nextQuiet !== lastQuietActive) {
      lastQuietActive = nextQuiet;
      onQuietStateChange(nextQuiet);
    }
  }

  function setHudMode(enabled) {
    hudMode = Boolean(enabled);
    document.documentElement.classList.toggle('is-focus-hud', hudMode);
    if (barEl) barEl.classList.toggle('is-hud', hudMode);
    if (hudBtn) {
      hudBtn.setAttribute('aria-pressed', String(hudMode));
      hudBtn.textContent = hudMode ? 'HUD çık' : 'Odak HUD';
    }
    renderHudSubtasks();
  }

  function setAmbientOpen(enabled) {
    ambientOpen = Boolean(enabled);
    if (ambientPopover) ambientPopover.hidden = !ambientOpen;
    if (ambientBtn) ambientBtn.setAttribute('aria-expanded', String(ambientOpen));
  }

  function renderProfileButtons() {
    const settings = getState()?.settings;
    const activeProfile = settings?.focusProfile || '25-5';
    for (const btn of profileButtons) {
      const id = btn.getAttribute('data-focus-profile');
      btn.setAttribute('aria-pressed', String(id === activeProfile));
    }
  }

  function renderHudSubtasks() {
    if (!hudSubtasksEl) return;
    hudSubtasksEl.innerHTML = '';
    const task = hudMode ? getLinkedTask() : null;
    const subtasks = Array.isArray(task?.subtasks) ? task.subtasks : [];
    if (!hudMode || subtasks.length === 0) {
      hudSubtasksEl.hidden = true;
      return;
    }
    hudSubtasksEl.hidden = false;
    for (const st of subtasks) {
      hudSubtasksEl.appendChild(
        el('div', { class: `subtask-item${st.done ? ' is-done' : ''}` }, [
          el(
            'button',
            {
              type: 'button',
              class: 'task-check',
              role: 'checkbox',
              'aria-checked': String(Boolean(st.done)),
              'aria-label': st.done ? `"${st.title}" alt görevini yeniden aç` : `"${st.title}" alt görevini tamamla`,
              onclick: () => {
                onToggleSubtask(task.id, st.id);
                renderHudSubtasks();
              },
            },
            [el('span', { class: 'task-check-circle' }, st.done ? [makeIcon('check', 'icon--sm')] : [])],
          ),
          el('span', { text: st.title }),
        ]),
      );
    }
  }

  function clearTick() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function renderBar() {
    if (!barEl) return;
    barEl.hidden = !open;
    if (!open) {
      if (hudMode) setHudMode(false);
      if (ambientOpen) setAmbientOpen(false);
      return;
    }

    phaseEl.textContent = phase === 'work' ? 'Odak' : 'Mola';
    phaseEl.classList.toggle('is-break', phase === 'break');

    const currentMs = running && endsAt !== null ? Math.max(0, endsAt - Date.now()) : remainingMs;
    countdownEl.textContent = formatClock(currentMs / 1000);
    taskLabelEl.textContent = getLinkedTaskTitle();

    startPauseBtn.textContent = running ? 'Duraklat' : currentMs < getPhaseDurationMs(phase) ? 'Devam et' : 'Başlat';
    startPauseBtn.setAttribute('aria-pressed', String(running));
    renderProfileButtons();
    renderHudSubtasks();
  }

  function finishPhase(autoCompleted) {
    clearTick();
    running = false;
    endsAt = null;

    if (phase === 'work' && autoCompleted) {
      const durationMin = getPhaseDurationMin('work');
      const endedAt = Date.now();
      const session = {
        id: uid('fs'),
        taskId: linkedTaskId,
        startedAt: sessionStartedAt ?? endedAt - durationMin * 60_000,
        endedAt,
        durationMin,
        completed: true,
      };
      onSessionCompleted(session);
      announce(`Odak oturumu tamamlandı (${durationMin} dk). Mola zamanı!`);
    } else if (phase === 'break' && autoCompleted) {
      announce('Mola bitti. Yeni odak oturumuna hazırsınız.');
    }

    phase = phase === 'work' ? 'break' : 'work';
    remainingMs = getPhaseDurationMs(phase);
    sessionStartedAt = null;
    syncQuietState();
    renderBar();
  }

  function startTick() {
    clearTick();
    tickTimer = setInterval(() => {
      if (!running || endsAt === null) return;
      const left = endsAt - Date.now();
      if (left <= 0) {
        finishPhase(true);
      } else {
        renderBar();
      }
    }, 250);
  }

  function toggleRun() {
    if (running) {
      remainingMs = Math.max(0, (endsAt ?? Date.now()) - Date.now());
      endsAt = null;
      running = false;
      clearTick();
      announce('Odak sayacı duraklatıldı.');
    } else {
      if (remainingMs <= 0) remainingMs = getPhaseDurationMs(phase);
      if (sessionStartedAt === null) sessionStartedAt = Date.now();
      endsAt = Date.now() + remainingMs;
      running = true;
      startTick();
      announce(phase === 'work' ? 'Odak sayacı başlatıldı.' : 'Mola sayacı başlatıldı.');
    }
    syncQuietState();
    renderBar();
  }

  function reset() {
    clearTick();
    running = false;
    endsAt = null;
    sessionStartedAt = null;
    remainingMs = getPhaseDurationMs(phase);
    syncQuietState();
    renderBar();
    announce('Sayaç sıfırlandı.');
  }

  function skip() {
    finishPhase(false);
    announce(phase === 'work' ? 'Odak fazına geçildi.' : 'Mola fazına geçildi.');
  }

  function openForTask(taskId = null) {
    open = true;
    if (taskId !== null && taskId !== undefined) {
      linkedTaskId = taskId;
      if (!running) {
        phase = 'work';
        remainingMs = getPhaseDurationMs('work');
        sessionStartedAt = null;
      }
    }
    renderBar();
    startPauseBtn?.focus();
  }

  function renderStatsDialog() {
    if (!statsBody) return;
    statsBody.innerHTML = '';
    const state = getState();
    const sessions = (state?.focusSessions || []).filter((s) => s.completed);
    const todayIso = isoOffset(0);

    const todaySessions = sessions.filter((s) => formatLocalDate(new Date(s.startedAt)) === todayIso);
    const todayMinutes = todaySessions.reduce((sum, s) => sum + (s.durationMin || 0), 0);

    const days = [];
    let maxMin = 1;
    for (let i = 6; i >= 0; i -= 1) {
      const iso = isoOffset(-i);
      const mins = sessions
        .filter((s) => formatLocalDate(new Date(s.startedAt)) === iso)
        .reduce((sum, s) => sum + (s.durationMin || 0), 0);
      if (mins > maxMin) maxMin = mins;
      const [y, m, d] = iso.split('-').map(Number);
      const label = i === 0
        ? 'Bugün'
        : new Date(y, m - 1, d, 12, 0, 0, 0).toLocaleDateString('tr-TR', { weekday: 'short', day: 'numeric' });
      days.push({ iso, label, mins });
    }

    const weekMinutes = days.reduce((sum, d) => sum + d.mins, 0);

    const byTask = new Map();
    for (const s of sessions) {
      if (!s.taskId) continue;
      byTask.set(s.taskId, (byTask.get(s.taskId) ?? 0) + (s.durationMin || 0));
    }
    let topTaskText = 'Henüz bağlı odak oturumu yok.';
    if (byTask.size > 0) {
      const [topId, topMin] = [...byTask.entries()].sort((a, b) => b[1] - a[1])[0];
      const t = state.tasks.find((x) => x.id === topId);
      topTaskText = `${t ? t.title : 'Silinmiş görev'} (${topMin} dk)`;
    }

    statsBody.appendChild(
      el('div', { class: 'stats-grid' }, [
        el('div', { class: 'stat-card' }, [
          el('span', { class: 't-caption-1 t-secondary', text: 'Bugün oturum' }),
          el('span', { class: 'stat-value', text: String(todaySessions.length) }),
        ]),
        el('div', { class: 'stat-card' }, [
          el('span', { class: 't-caption-1 t-secondary', text: 'Bugün süre' }),
          el('span', { class: 'stat-value', text: `${todayMinutes} dk` }),
        ]),
      ]),
    );

    statsBody.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { class: 'form-label', text: `Son 7 gün (${weekMinutes} dk)` }),
        el(
          'div',
          { class: 'stats-days' },
          days.map((d) =>
            el('div', { class: 'stats-day-row' }, [
              el('span', { class: 't-secondary', text: d.label }),
              el('div', { class: 'stats-bar-track', 'aria-hidden': 'true' }, [
                el('div', {
                  class: 'stats-bar-fill',
                  style: `width:${Math.round((d.mins / maxMin) * 100)}%`,
                }),
              ]),
              el('span', { class: 't-tabular', text: `${d.mins} dk` }),
            ]),
          ),
        ),
      ]),
    );

    statsBody.appendChild(
      el('div', { class: 'stat-card' }, [
        el('span', { class: 't-caption-1 t-secondary', text: 'En çok odaklanılan görev' }),
        el('span', { class: 't-subhead', text: topTaskText }),
      ]),
    );

    const heatmapHost = el('div', { id: 'stats-heatmap-host', class: 'form-group' });
    const heatmapData = computeHeatmapData(state?.tasks || [], state?.focusSessions || [], todayIso, 26);
    renderHeatmap(heatmapHost, heatmapData);
    statsBody.appendChild(
      el('div', { class: 'form-group' }, [
        el('span', { class: 'form-label', text: 'Etkinlik ısı haritası (son 26 hafta)' }),
        heatmapHost,
      ]),
    );

    const weeklyHost = el('div', { id: 'stats-weekly-host', class: 'form-group' });
    const weeklyData = computeWeeklyReport(state?.tasks || [], state?.focusSessions || [], todayIso);
    renderWeeklyReport(weeklyHost, weeklyData);
    statsBody.appendChild(weeklyHost);
  }

  function openStats() {
    if (!statsDialog) return;
    renderStatsDialog();
    statsDialog.showModal();
  }

  startPauseBtn?.addEventListener('click', toggleRun);
  resetBtn?.addEventListener('click', reset);
  skipBtn?.addEventListener('click', skip);
  statsBtn?.addEventListener('click', openStats);
  hudBtn?.addEventListener('click', () => {
    setHudMode(!hudMode);
    announce(hudMode ? 'Odak HUD mini modu açıldı.' : 'Odak HUD mini modu kapatıldı.');
  });
  ambientBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAmbientOpen(!ambientOpen);
  });
  closeBarBtn?.addEventListener('click', () => {
    open = false;
    setHudMode(false);
    setAmbientOpen(false);
    renderBar();
  });

  for (const btn of profileButtons) {
    btn.addEventListener('click', () => {
      const profileId = btn.getAttribute('data-focus-profile');
      if (profileId === 'custom') {
        onUpdateSettings((s) => {
          s.focusProfile = 'custom';
        });
        renderProfileButtons();
        onOpenCustomSettings();
        return;
      }
      const preset = FOCUS_PROFILES[profileId];
      if (!preset) return;
      onUpdateSettings((s) => {
        s.focusProfile = profileId;
        s.pomodoroMinutes = preset.pomodoroMinutes;
        s.breakMinutes = preset.breakMinutes;
      });
      if (!running) {
        remainingMs = getPhaseDurationMs(phase);
        sessionStartedAt = null;
      }
      renderBar();
      announce(`Odak profili ${preset.label} olarak seçildi.`);
    });
  }

  ambientMasterSwitch?.addEventListener('click', () => {
    const next = !ambientMixer.isEnabled();
    ambientMixer.setMasterEnabled(next);
    ambientMasterSwitch.setAttribute('aria-checked', String(next));
    announce(next ? 'Ortam sesi açıldı.' : 'Ortam sesi kapatıldı.');
  });

  if (ambientPopover) {
    const channels = [
      { id: 'ambient-rain', key: 'rain', valId: 'ambient-rain-val' },
      { id: 'ambient-brown', key: 'brown', valId: 'ambient-brown-val' },
      { id: 'ambient-library', key: 'library', valId: 'ambient-library-val' },
    ];
    for (const ch of channels) {
      const slider = document.getElementById(ch.id);
      const valEl = document.getElementById(ch.valId);
      slider?.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(slider.value) || 0)));
        if (valEl) valEl.textContent = `%${pct}`;
        ambientMixer.setVolume(ch.key, pct / 100);
      });
    }

    document.addEventListener('click', (e) => {
      if (!ambientOpen) return;
      const target = e.target;
      if (target instanceof Node && !ambientPopover.contains(target) && !ambientBtn?.contains(target)) {
        setAmbientOpen(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (ambientOpen && e.key === 'Escape') {
        e.stopPropagation();
        setAmbientOpen(false);
        ambientBtn?.focus();
      }
    });
  }

  const cleanupAmbient = () => {
    ambientMixer.dispose();
  };
  window.addEventListener('pagehide', cleanupAmbient);
  window.addEventListener('beforeunload', cleanupAmbient);

  if (statsDialog) {
    bindSafeBackdropClose(statsDialog);
    statsCloseBtn?.addEventListener('click', () => statsDialog.close());
  }

  return {
    openForTask,
    openStats,
    toggleBar() {
      open = !open;
      if (!open) {
        setHudMode(false);
        setAmbientOpen(false);
      }
      renderBar();
      if (open) startPauseBtn?.focus();
    },
    syncSettings() {
      const nextPomodoroMin = getPhaseDurationMin('work');
      const nextBreakMin = getPhaseDurationMin('break');
      const phaseDurationChanged =
        phase === 'work'
          ? nextPomodoroMin !== lastPomodoroMinutes
          : nextBreakMin !== lastBreakMinutes;
      lastPomodoroMinutes = nextPomodoroMin;
      lastBreakMinutes = nextBreakMin;

      if (!running && (sessionStartedAt === null || phaseDurationChanged)) {
        remainingMs = getPhaseDurationMs(phase);
        if (phaseDurationChanged) sessionStartedAt = null;
      }
      syncQuietState();
      renderBar();
    },
    refreshTaskLabel() {
      if (open) renderBar();
    },
  };
}
