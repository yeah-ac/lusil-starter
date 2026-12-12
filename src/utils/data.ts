/**
 * The data files the pages read: photos.json (written by `npm run metadata`
 * and by Lusil Studio) and studio.json (picks, ratings and the site theme,
 * written by Studio). They're loaded with import.meta.glob so that a missing
 * file, as in a new site before its first build, reads as empty instead of
 * failing the build. Vite still watches them, so Studio's edits show in
 * `astro dev`.
 */
// The fields every entry has (see @lusil/studio/pipeline). The EXIF fields vary
// from file to file, so the rest are loosely typed.
export type Photo = {
  id: string;
  slug: string;
  file: string;
  smallFile: string;
  ExifImageWidth: number;
  ExifImageHeight: number;
  Keywords?: string[] | string;
  colors: string[];
  ImageDescription?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [field: string]: any;
};

export type Studio = {
  albums?: Record<string, { title?: string; notes?: string }>;
  flags?: Record<string, string>;
  ratings?: Record<string, number>;
  site?: { theme?: string };
  [key: string]: unknown;
};

const files = import.meta.glob(['../data/photos.json', '../data/studio.json', '../data/published.json'], { eager: true, import: 'default' });

import { visiblePhotos, publicPhoto } from './publication.mjs';
import { site } from './site.mjs';
export const studio = (files['../data/studio.json'] ?? {}) as Studio;

const catalog = import.meta.env.PROD && site.imageBaseUrl ? '../data/published.json' : '../data/photos.json';
const entries = (files[catalog] ?? []) as Photo[];
export const photos: Photo[] = visiblePhotos(entries, studio).map((photo: Photo) =>
  publicPhoto(photo, import.meta.env.DEV ? { ...site, imageBaseUrl: '' } : site)
);
export const albums = Object.entries(studio.albums ?? {}).flatMap(([id, album]) => {
  const title = album.title?.trim();
  if (!title || !/^[a-zA-Z0-9_-]+$/.test(id)) return [];
  const items = photos.filter(photo => photo.id.startsWith(id + '/'));
  if (!items.length) return [];
  const dates = items.map(photo => photo.date).filter(Boolean);
  return [{ id, title, notes: album.notes, items, range: [...new Set([dates.at(-1), dates[0]])].filter(Boolean).join(' – ') }];
});
