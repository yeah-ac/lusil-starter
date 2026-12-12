/**
 * Small text helpers shared by the grid, the photo page and the home lead:
 * accessible names, contact-sheet edge print, and Studio curation flags.
 */
import { studio } from './data';

type Photo = {
  localKey?: string;
  smallFile?: string;
  ImageDescription?: string;
  Keywords?: string[] | string;
  date?: string;
  FocalLength?: number;
  FNumber?: number;
  ExposureTime?: number;
  ISO?: number | string;
  Make?: string;
  Model?: string;
  latitude?: number | string;
  longitude?: number | string;
  time?: string;
};

const flags = (studio as { flags?: Record<string, string> }).flags || {};
const ratings = (studio as { ratings?: Record<string, number> }).ratings || {};

function tags(photo: Photo): string[] {
  if (Array.isArray(photo.Keywords)) return photo.Keywords;
  return photo.Keywords ? [photo.Keywords] : [];
}

export function exposure(seconds?: number) {
  if (!seconds || seconds <= 0) return '';
  return seconds < 1 ? `1/${Math.round(1 / seconds)}` : `${seconds}s`;
}

/**
 * Text for the image's alt (and so the link's accessible name). Uses the caption
 * when there is one, otherwise a few tags and the date, so no photo link is
 * announced as an unnamed link.
 */
export function altText(photo: Photo) {
  if (photo.ImageDescription) return photo.ImageDescription;
  const words = tags(photo).slice(0, 3).join(', ');
  const parts = [words ? `Photo: ${words}` : 'Photo', photo.date].filter(Boolean);
  return parts.join(', ');
}

/** "39.62° N, 19.92° E": two decimals (about 1 km), like the privacy rounding. */
export function coordinates(photo: Photo) {
  const lat = Number(photo.latitude);
  const lng = Number(photo.longitude);
  if (!photo.latitude || !photo.longitude || !Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(2)}° ${lng >= 0 ? 'E' : 'W'}`;
}

/** "19:02" from "19:02:12". */
export function shortTime(photo: Photo) {
  return (photo.time || '').slice(0, 5);
}

/** Picked in Studio, or rated 4+ stars. */
export function isPicked(photo: Photo) {
  const key = photo.localKey || photo.smallFile || '';
  return flags[key] === 'pick' || (ratings[key] || 0) >= 4;
}

export function rating(photo: Photo) {
  return ratings[photo.localKey || photo.smallFile || ''] || 0;
}
