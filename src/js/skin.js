/*
 * WillDo — CSS Skin & Density Engine
 * Manages data-skin and data-density on <html> and dynamically loads/toggles
 * optional external skin sheets without removing the apple-hig.css fallback.
 */

export const SKINS = [
  {
    id: 'apple-hig',
    label: 'Apple HIG (Liquid Glass)',
    description: 'Yumuşak cam yüzeyler ve sistem mavisi',
    href: null,
  },
  {
    id: 'windows-fluent',
    label: 'Windows 11 Fluent',
    description: 'Mica/Acrylic tonları ve keskin köşeler',
    href: './styles/skins/windows-fluent.css',
  },
  {
    id: 'paper-ink',
    label: 'Kağıt & Mürekkep',
    description: 'Sıcak, bulanıklıksız, yüksek kontrastlı sakin tema',
    href: './styles/skins/paper-ink.css',
  },
];

export const THEME_MODES = [
  { id: 'system', label: 'Sistem' },
  { id: 'light', label: 'Açık' },
  { id: 'dark', label: 'Koyu' },
];

const VALID_THEME_MODES = new Set(['system', 'light', 'dark']);
const VALID_DENSITIES = new Set(['comfortable', 'compact']);

export function getSkinMeta(skinId) {
  return SKINS.find((s) => s.id === skinId) ?? SKINS[0];
}

export function getActiveSkin() {
  const current = document.documentElement.dataset.skin ?? document.documentElement.getAttribute('data-skin');
  return getSkinMeta(current).id;
}

export function applySkin(skinId) {
  const skin = getSkinMeta(skinId);
  document.documentElement.dataset.skin = skin.id;

  const existingLinks = document.querySelectorAll('link[data-skin-sheet]');
  for (const link of existingLinks) {
    link.disabled = link.getAttribute('data-skin-sheet') !== skin.id;
  }

  if (skin.href) {
    let targetLink = document.querySelector(`link[data-skin-sheet="${skin.id}"]`);
    if (!targetLink) {
      targetLink = document.createElement('link');
      targetLink.rel = 'stylesheet';
      targetLink.setAttribute('data-skin-sheet', skin.id);
      targetLink.href = skin.href;
      document.head.appendChild(targetLink);
    } else if (targetLink.getAttribute('href') !== skin.href) {
      targetLink.href = skin.href;
    }
    targetLink.disabled = false;
  }

  return skin.id;
}

export function applyThemeMode(mode) {
  const normalized = VALID_THEME_MODES.has(mode) ? mode : 'system';
  if (normalized === 'light' || normalized === 'dark') {
    document.documentElement.dataset.theme = normalized;
  } else {
    delete document.documentElement.dataset.theme;
  }
  return normalized;
}

export function getNextThemeMode(current) {
  if (current === 'system') return 'light';
  if (current === 'light') return 'dark';
  return 'system';
}

export function applyDensity(density) {
  const normalized = VALID_DENSITIES.has(density) ? density : 'comfortable';
  document.documentElement.dataset.density = normalized;
  return normalized;
}
