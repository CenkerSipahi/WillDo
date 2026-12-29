/*
 * WillDo — Turkish Natural-Language Quick Input Parser (Zero Dependencies)
 * Extracts recurrence, due date, time, duration estimate, priority, and #tags
 * while preserving the original casing of the cleaned task title.
 */

import { formatLocalDate, isValidIsoDate, isoOffset } from './schema.js';
import { extractTagsFromText } from './tags.js';

const TIME_EXACT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ISO_EXACT_RE = /^\d{4}-\d{2}-\d{2}$/;
const DM_EXACT_RE = /^(\d{1,2})\.(\d{1,2})$/;
const DURATION_HM_RE = /^~?(\d+)sa(\d+)dk$/;
const DURATION_H_RE = /^~?(\d+(?:[.,]\d+)?)sa$/;
const DURATION_M_RE = /^~?(\d+)dk$/;
const TRAILING_PUNCT_RE = /[,.;:]+$/;

const MIN_ESTIMATE_MIN = 1;
const MAX_ESTIMATE_MIN = 1440;

/**
 * Formats a duration in minutes into a concise Turkish label (e.g. "30 dk", "1 sa", "1 sa 30 dk").
 * @param {number|null|undefined} minutes
 * @returns {string}
 */
export function formatEstimate(minutes) {
  if (minutes === null || minutes === undefined || minutes === '') return '';
  const n = Math.round(Number(minutes));
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 60) return `${n} dk`;
  const hours = Math.floor(n / 60);
  const mins = n % 60;
  return mins > 0 ? `${hours} sa ${mins} dk` : `${hours} sa`;
}

function parseDurationToken(token) {
  let match = DURATION_HM_RE.exec(token);
  if (match) {
    const total = Number(match[1]) * 60 + Number(match[2]);
    return total >= MIN_ESTIMATE_MIN && total <= MAX_ESTIMATE_MIN ? total : null;
  }
  match = DURATION_H_RE.exec(token);
  if (match) {
    const hours = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(hours)) return null;
    const total = Math.round(hours * 60);
    return total >= MIN_ESTIMATE_MIN && total <= MAX_ESTIMATE_MIN ? total : null;
  }
  match = DURATION_M_RE.exec(token);
  if (match) {
    const total = Number(match[1]);
    return total >= MIN_ESTIMATE_MIN && total <= MAX_ESTIMATE_MIN ? total : null;
  }
  return null;
}

function stripTrailingPunct(word) {
  return word.replace(TRAILING_PUNCT_RE, '');
}

const PRIORITY_TOKENS = new Map([
  ['!yüksek', { value: 'high', label: 'Yüksek' }],
  ['!yuksek', { value: 'high', label: 'Yüksek' }],
  ['!y', { value: 'high', label: 'Yüksek' }],
  ['!!!', { value: 'high', label: 'Yüksek' }],
  ['!orta', { value: 'medium', label: 'Orta' }],
  ['!o', { value: 'medium', label: 'Orta' }],
  ['!!', { value: 'medium', label: 'Orta' }],
  ['!düşük', { value: 'low', label: 'Düşük' }],
  ['!dusuk', { value: 'low', label: 'Düşük' }],
  ['!d', { value: 'low', label: 'Düşük' }],
  ['!', { value: 'low', label: 'Düşük' }],
]);

const WEEKDAY_TOKENS = new Map([
  ['pazartesi', { dow: 1, label: 'Pazartesi' }],
  ['pzt', { dow: 1, label: 'Pazartesi' }],
  ['salı', { dow: 2, label: 'Salı' }],
  ['sali', { dow: 2, label: 'Salı' }],
  ['sal', { dow: 2, label: 'Salı' }],
  ['çarşamba', { dow: 3, label: 'Çarşamba' }],
  ['carsamba', { dow: 3, label: 'Çarşamba' }],
  ['çar', { dow: 3, label: 'Çarşamba' }],
  ['car', { dow: 3, label: 'Çarşamba' }],
  ['perşembe', { dow: 4, label: 'Perşembe' }],
  ['persembe', { dow: 4, label: 'Perşembe' }],
  ['per', { dow: 4, label: 'Perşembe' }],
  ['cuma', { dow: 5, label: 'Cuma' }],
  ['cum', { dow: 5, label: 'Cuma' }],
  ['cumartesi', { dow: 6, label: 'Cumartesi' }],
  ['cmt', { dow: 6, label: 'Cumartesi' }],
  ['pazar', { dow: 0, label: 'Pazar' }],
  ['paz', { dow: 0, label: 'Pazar' }],
]);

const RECURRENCE_PHRASES = [
  { words: ['her', 'gün'], value: 'daily', label: 'Her gün' },
  { words: ['her', 'gun'], value: 'daily', label: 'Her gün' },
  { words: ['hafta', 'içi'], value: 'weekdays', label: 'Hafta içi' },
  { words: ['hafta', 'ici'], value: 'weekdays', label: 'Hafta içi' },
  { words: ['her', 'hafta'], value: 'weekly', label: 'Her hafta' },
  { words: ['her', 'ay'], value: 'monthly', label: 'Her ay' },
];

function parseBaseDate(todayIso) {
  const valid = isValidIsoDate(todayIso) ? todayIso : isoOffset(0);
  const [y, m, d] = valid.split('-').map(Number);
  return {
    iso: valid,
    y,
    m,
    d,
    dt: new Date(y, m - 1, d, 12, 0, 0, 0),
  };
}

function addDaysIso(base, days) {
  const dt = new Date(base.y, base.m - 1, base.d + days, 12, 0, 0, 0);
  return formatLocalDate(dt);
}

function nextWeekdayIso(base, targetDow) {
  const currentDow = base.dt.getDay();
  let delta = (targetDow - currentDow + 7) % 7;
  if (delta === 0) delta = 7;
  return addDaysIso(base, delta);
}

function parseDayMonthIso(base, rawWord) {
  const match = DM_EXACT_RE.exec(rawWord);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const padM = String(month).padStart(2, '0');
  const padD = String(day).padStart(2, '0');
  let iso = `${base.y}-${padM}-${padD}`;
  if (!isValidIsoDate(iso)) return null;
  if (iso < base.iso) {
    const nextYearIso = `${base.y + 1}-${padM}-${padD}`;
    if (!isValidIsoDate(nextYearIso)) return null;
    iso = nextYearIso;
  }
  return { iso, label: `${padD}.${padM}` };
}

function formatShortIsoLabel(iso) {
  if (!isValidIsoDate(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'short',
  });
}

function matchesPhraseAt(normWords, cleanNormWords, used, startIdx, phraseWords) {
  if (startIdx + phraseWords.length > normWords.length) return false;
  for (let i = 0; i < phraseWords.length; i += 1) {
    if (used[startIdx + i]) return false;
    const candidate = i === phraseWords.length - 1 ? cleanNormWords[startIdx + i] : normWords[startIdx + i];
    if (candidate !== phraseWords[i]) return false;
  }
  return true;
}

/**
 * Parses Turkish quick-add input into structured task fields + preview tokens.
 * @param {string} raw
 * @param {string} [todayIso] Local YYYY-MM-DD anchor (defaults to today)
 */
export function parseQuickInput(raw, todayIso = isoOffset(0)) {
  const empty = {
    title: '',
    due: '',
    dueTime: '',
    estimateMin: null,
    priority: 'none',
    recurrence: 'none',
    tags: [],
    tokens: [],
  };
  if (typeof raw !== 'string') return empty;

  const original = raw.trim();
  if (!original) return empty;

  const base = parseBaseDate(todayIso);

  // 1) Extract #tags first using tags.js helper
  const { cleanTitle: afterTags, tags } = extractTagsFromText(original);
  const tagOnlyInput = tags.length > 0 && afterTags === original;

  const words = tagOnlyInput ? [] : afterTags.split(/\s+/).filter(Boolean);
  const norm = words.map((w) => w.toLocaleLowerCase('tr'));
  const cleanWords = words.map(stripTrailingPunct);
  const cleanNorm = norm.map(stripTrailingPunct);
  const used = new Array(words.length).fill(false);

  let due = '';
  let dueLabel = '';
  let dueTime = '';
  let estimateMin = null;
  let priority = 'none';
  let priorityLabel = '';
  let recurrence = 'none';
  let recurrenceLabel = '';

  // 2) Multi-word recurrence phrases first
  for (let i = 0; i < norm.length && recurrence === 'none'; i += 1) {
    for (const phrase of RECURRENCE_PHRASES) {
      if (matchesPhraseAt(norm, cleanNorm, used, i, phrase.words)) {
        recurrence = phrase.value;
        recurrenceLabel = phrase.label;
        for (let k = 0; k < phrase.words.length; k += 1) used[i + k] = true;
        break;
      }
    }
  }

  // 3) Single-token priority, time, and dates (including "gelecek hafta" in left-to-right order)
  for (let i = 0; i < norm.length; i += 1) {
    if (used[i]) continue;
    const token = cleanNorm[i];
    const rawWord = cleanWords[i];

    // Priority
    if (priority === 'none' && PRIORITY_TOKENS.has(token)) {
      const hit = PRIORITY_TOKENS.get(token);
      priority = hit.value;
      priorityLabel = hit.label;
      used[i] = true;
      continue;
    }

    // Time (HH:MM, 00:00–23:59)
    if (!dueTime && TIME_EXACT_RE.test(rawWord)) {
      dueTime = rawWord;
      used[i] = true;
      continue;
    }

    // Duration estimate (~30dk, 45dk, ~1.5sa, ~1,5sa, ~2sa, ~1sa30dk)
    if (estimateMin === null) {
      const parsedDuration = parseDurationToken(token);
      if (parsedDuration !== null) {
        estimateMin = parsedDuration;
        used[i] = true;
        continue;
      }
    }

    // Dates (left-to-right, including multi-word "gelecek hafta")
    if (!due) {
      if (matchesPhraseAt(norm, cleanNorm, used, i, ['gelecek', 'hafta'])) {
        due = addDaysIso(base, 7);
        dueLabel = 'Gelecek hafta';
        used[i] = true;
        used[i + 1] = true;
        continue;
      }
      if (token === 'bugün' || token === 'bugun') {
        due = base.iso;
        dueLabel = 'Bugün';
        used[i] = true;
        continue;
      }
      if (token === 'yarın' || token === 'yarin') {
        due = addDaysIso(base, 1);
        dueLabel = 'Yarın';
        used[i] = true;
        continue;
      }
      if (ISO_EXACT_RE.test(rawWord) && isValidIsoDate(rawWord)) {
        due = rawWord;
        dueLabel = formatShortIsoLabel(rawWord);
        used[i] = true;
        continue;
      }
      const dm = parseDayMonthIso(base, rawWord);
      if (dm) {
        due = dm.iso;
        dueLabel = dm.label;
        used[i] = true;
        continue;
      }
      if (WEEKDAY_TOKENS.has(token)) {
        const wd = WEEKDAY_TOKENS.get(token);
        due = nextWeekdayIso(base, wd.dow);
        dueLabel = wd.label;
        used[i] = true;
      }
    }
  }

  const cleaned = words
    .filter((_, i) => !used[i])
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const tokens = [];
  if (due) tokens.push({ kind: 'due', label: dueLabel });
  if (dueTime) tokens.push({ kind: 'time', label: dueTime });
  if (estimateMin !== null) tokens.push({ kind: 'estimate', label: `~${formatEstimate(estimateMin)}` });
  if (priority !== 'none') tokens.push({ kind: 'priority', label: priorityLabel });
  if (recurrence !== 'none') tokens.push({ kind: 'recurrence', label: recurrenceLabel });
  for (const tag of tags) {
    tokens.push({ kind: 'tag', label: `#${tag}` });
  }

  return {
    title: cleaned || original,
    due,
    dueTime,
    estimateMin,
    priority,
    recurrence,
    tags,
    tokens,
  };
}
