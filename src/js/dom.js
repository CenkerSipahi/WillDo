/*
 * WillDo — Shared DOM, SVG icon, date formatting, and accessibility helpers.
 */

import { COLOR_TOKENS, isValidIsoDate, isoOffset } from './schema.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function makeIcon(name, sizeClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', sizeClass ? `icon ${sizeClass}` : 'icon');

  const add = (tag, attrs) => {
    const p = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, String(v));
    svg.appendChild(p);
  };

  switch (name) {
    case 'home':
      add('path', { d: 'M3 10.5 12 3l9 7.5' });
      add('path', { d: 'M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5' });
      add('path', { d: 'M9 21v-6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v6' });
      break;
    case 'moon':
      add('path', { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' });
      break;
    case 'monitor':
      add('rect', { x: 2, y: 3, width: 20, height: 14, rx: 2 });
      add('line', { x1: 8, y1: 21, x2: 16, y2: 21 });
      add('line', { x1: 12, y1: 17, x2: 12, y2: 21 });
      break;
    case 'sun':
      add('circle', { cx: 12, cy: 12, r: 4 });
      add('path', { d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41' });
      break;
    case 'calendar':
      add('rect', { x: 3, y: 4, width: 18, height: 18, rx: 3 });
      add('line', { x1: 16, y1: 2, x2: 16, y2: 6 });
      add('line', { x1: 8, y1: 2, x2: 8, y2: 6 });
      add('line', { x1: 3, y1: 10, x2: 21, y2: 10 });
      break;
    case 'clock':
      add('circle', { cx: 12, cy: 12, r: 9 });
      add('polyline', { points: '12 7 12 12 15.5 14' });
      break;
    case 'flag':
      add('path', { d: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z' });
      add('line', { x1: 4, y1: 22, x2: 4, y2: 15 });
      break;
    case 'flag-filled':
      svg.setAttribute('fill', 'currentColor');
      add('path', { d: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z' });
      add('line', { x1: 4, y1: 22, x2: 4, y2: 15 });
      break;
    case 'inbox':
      add('polyline', { points: '22 12 16 12 14 15 10 15 8 12 2 12' });
      add('path', { d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' });
      break;
    case 'check':
      add('polyline', { points: '20 6 9 17 4 12' });
      break;
    case 'check-circle':
      add('circle', { cx: 12, cy: 12, r: 9 });
      add('polyline', { points: '9 12 11 14 15 10' });
      break;
    case 'trash':
      add('polyline', { points: '3 6 5 6 21 6' });
      add('path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' });
      add('path', { d: 'M10 11v6M14 11v6' });
      break;
    case 'plus':
      add('line', { x1: 12, y1: 5, x2: 12, y2: 19 });
      add('line', { x1: 5, y1: 12, x2: 19, y2: 12 });
      break;
    case 'x':
      add('line', { x1: 18, y1: 6, x2: 6, y2: 18 });
      add('line', { x1: 6, y1: 6, x2: 18, y2: 18 });
      break;
    case 'repeat':
      add('polyline', { points: '17 1 21 5 17 9' });
      add('path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' });
      add('polyline', { points: '7 23 3 19 7 15' });
      add('path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' });
      break;
    case 'bell':
      add('path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9' });
      add('path', { d: 'M13.73 21a2 2 0 0 1-3.46 0' });
      break;
    case 'play':
      svg.setAttribute('fill', 'currentColor');
      add('polygon', { points: '6 4 20 12 6 20 6 4' });
      break;
    case 'pause':
      svg.setAttribute('fill', 'currentColor');
      add('rect', { x: 6, y: 4, width: 4, height: 16, rx: 1 });
      add('rect', { x: 14, y: 4, width: 4, height: 16, rx: 1 });
      break;
    case 'settings':
      add('circle', { cx: 12, cy: 12, r: 3 });
      add('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' });
      break;
    case 'tag':
      add('path', { d: 'M20.59 13.41 11 3H4v7l9.59 9.59a2 2 0 0 0 2.82 0l4.18-4.18a2 2 0 0 0 0-2.82z' });
      add('circle', { cx: 7.5, cy: 7.5, r: 1.5 });
      break;
    case 'timer':
      add('circle', { cx: 12, cy: 13, r: 8 });
      add('line', { x1: 12, y1: 9, x2: 12, y2: 13 });
      add('line', { x1: 12, y1: 13, x2: 14.5, y2: 15 });
      add('line', { x1: 9, y1: 2, x2: 15, y2: 2 });
      break;
    case 'chart':
      add('line', { x1: 18, y1: 20, x2: 18, y2: 10 });
      add('line', { x1: 12, y1: 20, x2: 12, y2: 4 });
      add('line', { x1: 6, y1: 20, x2: 6, y2: 14 });
      break;
    case 'pin':
      add('path', { d: 'M12 17v5' });
      add('path', { d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z' });
      break;
    case 'refresh':
      add('path', { d: 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' });
      add('path', { d: 'M3 3v5h5' });
      add('path', { d: 'M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16' });
      add('path', { d: 'M16 16h5v5' });
      break;
    case 'window':
      add('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 });
      add('line', { x1: 3, y1: 9, x2: 21, y2: 9 });
      break;
    default:
      add('circle', { cx: 12, cy: 12, r: 9 });
  }
  return svg;
}

export function getColorCss(colorId) {
  return COLOR_TOKENS.find((c) => c.id === colorId)?.css ?? 'var(--accent)';
}

export function formatShortDate(iso) {
  if (!isValidIsoDate(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
}

export function formatDue(iso, dueTime = '') {
  if (!isValidIsoDate(iso)) return null;
  const today = isoOffset(0);
  const tomorrow = isoOffset(1);
  const suffix = dueTime ? ` ${dueTime}` : '';
  if (iso < today) return { label: `Gecikti (${formatShortDate(iso)})${suffix}`, tone: 'danger' };
  if (iso === today) return { label: `Bugün${suffix}`, tone: 'warn' };
  if (iso === tomorrow) return { label: `Yarın${suffix}`, tone: 'neutral' };
  return { label: `${formatShortDate(iso)}${suffix}`, tone: 'neutral' };
}

export function announce(message) {
  const live = document.getElementById('sr-status');
  if (!live || !message) return;
  live.textContent = '';
  requestAnimationFrame(() => {
    live.textContent = message;
  });
}

export function bindSafeBackdropClose(dialog) {
  let pointerDownOnBackdrop = false;
  dialog.addEventListener('pointerdown', (e) => {
    pointerDownOnBackdrop = e.target === dialog;
  });
  dialog.addEventListener('pointercancel', () => {
    pointerDownOnBackdrop = false;
  });
  dialog.addEventListener('click', (e) => {
    if (pointerDownOnBackdrop && e.target === dialog) {
      dialog.close();
    }
    pointerDownOnBackdrop = false;
  });
}

export async function copyTextSafe(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback below for Android WebView / restricted contexts
  }
  let ta = null;
  try {
    ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    return Boolean(document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

export function bindRadioGroupKeys(groupEl, getItems, onSelect) {
  groupEl.addEventListener('keydown', (e) => {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const items = getItems();
    if (items.length === 0) return;
    const currentIndex = Math.max(0, items.indexOf(document.activeElement));
    let nextIndex = currentIndex;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIndex = (currentIndex + 1) % items.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = items.length - 1;
    e.preventDefault();
    onSelect(items[nextIndex], nextIndex);
  });
}

export function installWebViewHardening(isDesktopMode) {
  // Disable default browser context menu outside editable controls
  document.addEventListener('contextmenu', (e) => {
    const target = e.target;
    const editable =
      target instanceof HTMLElement &&
      Boolean(target.closest('input, textarea, [contenteditable="true"]'));
    if (!editable) {
      e.preventDefault();
    }
  });

  // Prevent accidental file drops from navigating the WebView
  const isInternalDrag = (dt) => {
    if (!dt?.types) return false;
    return Array.from(dt.types).includes('application/x-willdo-task-id');
  };
  window.addEventListener('dragover', (e) => {
    if (!isInternalDrag(e.dataTransfer)) {
      e.preventDefault();
    }
  });
  window.addEventListener('drop', (e) => {
    if (!isInternalDrag(e.dataTransfer)) {
      e.preventDefault();
    }
  });

  // Disable F5 and Ctrl/Cmd+R reload inside Tauri desktop mode
  if (isDesktopMode) {
    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'F5' || (mod && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
      }
    });
  }
}

export function formatShortcutDisplay(accelerator) {
  if (typeof accelerator !== 'string') return '';
  return accelerator.replace(/CommandOrControl/gi, 'Ctrl');
}
