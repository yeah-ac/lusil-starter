import { h } from 'preact';
import htm from 'htm';

export const html = htm.bind(h);

export const FILTERS = [
  { id: 'all', label: 'All photos', test: () => true },
  { id: 'unpublished', label: 'Not published', test: (p) => p.status !== 'published' },
  { id: 'untagged', label: 'No tags', test: (p) => p.keywords.length === 0 },
  { id: 'nolocation', label: 'No location', test: (p) => p.lat == null },
  { id: 'nocaption', label: 'No caption', test: (p) => !p.description },
  { id: 'suggestions', label: 'Suggestions', test: (p) => Boolean(p.suggestions) },
  { id: 'favourites', label: 'Captioned', test: (p) => Boolean(p.description) },
  { id: 'picks', label: 'Picks', test: (p) => p.flag === 'pick' },
  { id: 'rejects', label: 'Rejects', test: (p) => p.flag === 'reject' },
  { id: 'unreviewed', label: 'Not reviewed', test: (p) => !p.flag && !p.rating },
  { id: 'hidden', label: 'Hidden from site', test: (p) => p.hidden },
];

export function matchesSearch(photo, query) {
  if (!query) return true;
  const haystack = [photo.id, photo.name, photo.description, photo.camera, photo.date, ...photo.keywords].join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((term) => haystack.includes(term));
}

export function sortPhotos(list, sort) {
  const byDate = (a, b) => (b.createdAt || '').localeCompare(a.createdAt || '');
  if (sort === 'oldest') return list.sort((a, b) => byDate(b, a));
  if (sort === 'name') return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (sort === 'rating') return list.sort((a, b) => (b.rating || 0) - (a.rating || 0) || byDate(a, b));
  return list.sort(byDate);
}

export function albumLabel(id) {
  return /^\d+$/.test(id) ? `Album ${id}` : id;
}

export function monthLabel(iso) {
  if (!iso) return 'No date';
  return new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}

export function dateRange(from, to) {
  if (!from) return '';
  const f = new Date(from);
  const t = new Date(to || from);
  const opts = { month: 'short', year: 'numeric' };
  const a = f.toLocaleDateString('en-GB', opts);
  const b = t.toLocaleDateString('en-GB', opts);
  return a === b ? a : `${a} – ${b}`;
}

export function exposureLabel(seconds) {
  if (!seconds) return '';
  return seconds >= 1 ? `${seconds}s` : `1/${Math.round(1 / seconds)}s`;
}

export function formatBytes(value) {
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let amount = value;
  let i = 0;
  while (amount >= 1024 && i < units.length - 1) {
    amount /= 1024;
    i += 1;
  }
  return `${amount.toFixed(amount >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function plural(n, word, pluralWord = `${word}s`) {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

export function minutesBetween(a, b) {
  return Math.round(Math.abs(new Date(a) - new Date(b)) / 60000);
}

export function durationLabel(minutes) {
  if (minutes < 1) return 'same minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} h`;
}

/** Tag name list ordered for autocomplete: prefix matches first, then most used. */
export function rankTags(allTags, query, exclude = []) {
  const q = query.trim().toLowerCase();
  const skip = new Set(exclude.map((t) => t.toLowerCase()));
  return allTags
    .filter((t) => !skip.has(t.name.toLowerCase()) && (!q || t.name.toLowerCase().includes(q)))
    .map((t) => ({ ...t, rank: !q ? 1 : t.name.toLowerCase() === q ? 0 : t.name.toLowerCase().startsWith(q) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || b.count - a.count || a.name.localeCompare(b.name));
}

const ICONS = {
  tag: 'M3 3h7l9 9-7 7-9-9V3zm4 4a1.5 1.5 0 1 0 0 .01',
  pin: 'M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12zm0-9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z',
  quote: 'M7 7h4v4c0 3-1.5 5-4 6M15 7h4v4c0 3-1.5 5-4 6',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9a7 7 0 0 1 14 0',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  upload: 'M12 16V4m0 0l-4 4m4-4l4 4M4 20h16',
  check: 'M5 12l5 5L20 7',
  warn: 'M12 3l10 18H2L12 3zm0 7v5m0 3v.01',
  search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm10 3l-5-5',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  chevronL: 'M15 18l-6-6 6-6',
  chevronR: 'M9 18l6-6-6-6',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  folder: 'M3 6h6l2 2h10v11H3V6z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  map: 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zm0 0v14m6-12v14',
  cpu: 'M7 7h10v10H7zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  keyboard: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3z',
  flag: 'M5 21V4m0 0h11l-2 4 2 4H5',
  eyeOff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7a13 13 0 0 1-3.2 4.2M6.6 6.6C4.4 8 2.8 10.2 2 12c1 2.5 5 7 10 7 1.6 0 3.1-.4 4.4-1.1',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm4 17h.01',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.4 7.4 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.4 7.4 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.4 7.4 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  layers: 'M12 3l9 5-9 5-9-5 9-5zm-9 9l9 5 9-5M3 16l9 5 9-5',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm12-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V9a4 4 0 0 1 4-4h6M18 9v6a4 4 0 0 1-4 4H8',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  pencil: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  download: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14',
};

export function Icon({ name, size = 16, title }) {
  return html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden=${title ? undefined : 'true'}>
    ${title ? html`<title>${title}</title>` : null}
    <path d=${ICONS[name] || ''} />
  </svg>`;
}

export function storageGet(key, fallback) {
  try {
    const value = localStorage.getItem(`lusil-studio:${key}`);
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function storageSet(key, value) {
  try {
    localStorage.setItem(`lusil-studio:${key}`, JSON.stringify(value));
  } catch {}
}
