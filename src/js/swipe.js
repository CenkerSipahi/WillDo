/*
 * WillDo — Horizontal Touch Swipe Actions for Task Rows
 * Touch-only (ignores desktop mouse drag), respects vertical scrolling and prefers-reduced-motion.
 */

import { el, makeIcon } from './dom.js';

const SWIPE_THRESHOLD = 72;
const AXIS_LOCK_PX = 8;
const MAX_RIGHT_PULL = 112;
const SNOOZE_PRESETS = [
  { id: 'evening', label: 'Akşama' },
  { id: 'tomorrow', label: 'Yarına' },
  { id: 'next-week', label: 'Haftaya' },
];

function prefersReducedMotion() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
}

/**
 * Attaches horizontal touch swipe gestures to a task row element.
 * - Swipe right > 72px: triggers onComplete() + subtle vibrate(15)
 * - Swipe left < -72px: reveals inline snooze action strip (Akşama, Yarına, Haftaya)
 * @param {HTMLElement} rowEl
 * @param {{ onComplete?: () => void, onSnooze?: (preset: 'evening'|'tomorrow'|'next-week') => void, disabled?: boolean }} options
 * @returns {() => void} Cleanup function
 */
export function attachTaskSwipe(rowEl, { onComplete, onSnooze, disabled = false } = {}) {
  if (!rowEl || disabled) return () => {};

  const targetEl = rowEl.querySelector('.task-row') ?? rowEl;
  const reduced = prefersReducedMotion();

  rowEl.classList.add('swipe-row');
  if (reduced) rowEl.classList.add('swipe-reduced-motion');

  const completeHint = el('div', { class: 'swipe-complete-hint', 'aria-hidden': 'true' }, [
    makeIcon('check', 'icon--sm'),
    el('span', { class: 't-caption-1', text: 'Tamamla' }),
  ]);

  let isOpen = false;
  let openWidth = 188;

  let outsideCleanup = null;

  const collapse = () => {
    if (!isOpen && !targetEl.style.transform) return;
    isOpen = false;
    rowEl.classList.remove('is-swipe-open', 'is-swipe-right', 'is-swipe-left');
    targetEl.classList.toggle('is-swipe-animating', !reduced);
    targetEl.style.transform = '';
    if (outsideCleanup) {
      outsideCleanup();
      outsideCleanup = null;
    }
  };

  const bindOutsideClose = () => {
    if (outsideCleanup) return;
    const onPointerDown = (e) => {
      if (!rowEl.contains(e.target)) {
        collapse();
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        collapse();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('touchstart', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    outsideCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('touchstart', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  };

  const snoozeStrip = el(
    'div',
    { class: 'swipe-snooze-strip', role: 'group', 'aria-label': 'Görevi ertele' },
    SNOOZE_PRESETS.map((preset) =>
      el('button', {
        type: 'button',
        class: 'swipe-snooze-btn',
        'data-snooze-preset': preset.id,
        text: preset.label,
        onclick: (e) => {
          e.stopPropagation();
          collapse();
          onSnooze?.(preset.id);
        },
      }),
    ),
  );

  // Avoid duplicate overlay nodes if re-attached
  rowEl.querySelector('.swipe-complete-hint')?.remove();
  rowEl.querySelector('.swipe-snooze-strip')?.remove();
  rowEl.prepend(completeHint);
  rowEl.append(snoozeStrip);

  const openSnooze = () => {
    openWidth = snoozeStrip.offsetWidth > 0 ? snoozeStrip.offsetWidth : 188;
    isOpen = true;
    rowEl.classList.add('is-swipe-open', 'is-swipe-left');
    rowEl.classList.remove('is-swipe-right');
    targetEl.classList.toggle('is-swipe-animating', !reduced);
    targetEl.style.transform = `translate3d(-${openWidth}px, 0, 0)`;
    bindOutsideClose();
  };

  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let axis = null; // null | 'x' | 'y'
  let tracking = false;

  const onTouchStart = (e) => {
    if (e.touches.length !== 1) return;
    if (e.target instanceof HTMLElement && e.target.closest('.swipe-snooze-strip')) return;
    const touch = e.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    currentDx = isOpen ? -openWidth : 0;
    axis = null;
    tracking = true;
    targetEl.classList.remove('is-swipe-animating');
  };

  const onTouchMove = (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;

    if (axis === null) {
      if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) < AXIS_LOCK_PX) return;
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axis === 'y') {
        tracking = false;
        return;
      }
    }

    if (axis === 'x') {
      e.preventDefault();
      const base = isOpen ? -openWidth : 0;
      const rawOffset = base + dx;
      const maxLeft = -(snoozeStrip.offsetWidth > 0 ? snoozeStrip.offsetWidth : openWidth) - 24;
      const clamped = Math.max(maxLeft, Math.min(MAX_RIGHT_PULL, rawOffset));
      currentDx = clamped;

      rowEl.classList.toggle('is-swipe-right', clamped > 8);
      rowEl.classList.toggle('is-swipe-left', clamped < -8);
      targetEl.style.transform = `translate3d(${clamped}px, 0, 0)`;
    }
  };

  const onTouchEnd = () => {
    if (!tracking) return;
    tracking = false;
    if (axis !== 'x') return;

    if (currentDx > SWIPE_THRESHOLD) {
      rowEl.classList.remove('is-swipe-open', 'is-swipe-right', 'is-swipe-left');
      targetEl.classList.toggle('is-swipe-animating', !reduced);
      targetEl.style.transform = '';
      isOpen = false;
      if (outsideCleanup) {
        outsideCleanup();
        outsideCleanup = null;
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(15);
        } catch {
          // ignore vibrate failures
        }
      }
      onComplete?.();
    } else if (currentDx < -SWIPE_THRESHOLD) {
      openSnooze();
    } else {
      collapse();
    }
    axis = null;
  };

  const onTouchCancel = () => {
    tracking = false;
    axis = null;
    collapse();
  };

  rowEl.addEventListener('touchstart', onTouchStart, { passive: true });
  rowEl.addEventListener('touchmove', onTouchMove, { passive: false });
  rowEl.addEventListener('touchend', onTouchEnd, { passive: true });
  rowEl.addEventListener('touchcancel', onTouchCancel, { passive: true });

  return () => {
    collapse();
    rowEl.removeEventListener('touchstart', onTouchStart);
    rowEl.removeEventListener('touchmove', onTouchMove);
    rowEl.removeEventListener('touchend', onTouchEnd);
    rowEl.removeEventListener('touchcancel', onTouchCancel);
    completeHint.remove();
    snoozeStrip.remove();
    rowEl.classList.remove('swipe-row', 'swipe-reduced-motion');
  };
}
