/**
 * Tag colours taken from the photos themselves: each tag gets the most colourful
 * swatch of its newest photo's palette, lifted until it reads against the page
 * background. Replaces a hash of the tag name, which gave unrelated rainbow hues.
 */
type Photo = { Keywords?: string[] | string; colors?: string[] };

const PAGE_BG = '#1a1628';
const FALLBACK = '#bbb0e3';

function rgb(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(c: number[]) {
  return `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

function luminance(c: number[]) {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number[], b: number[]) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const chroma = (c: number[]) => Math.max(...c) - Math.min(...c);

function readable(hex: string) {
  let c = rgb(hex);
  const bg = rgb(PAGE_BG)!;
  if (!c) return FALLBACK;
  for (let i = 0; i < 12 && contrast(c, bg) < 3.2; i++) {
    c = c.map((v) => v + (255 - v) * 0.15);
  }
  return toHex(c);
}

export function keywords(photo: Photo): string[] {
  if (Array.isArray(photo.Keywords)) return photo.Keywords;
  return photo.Keywords ? [photo.Keywords] : [];
}

/** Map of tag → colour. `photos` should be newest first (as photos.json is). */
export function tagColors(photos: Photo[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const photo of photos) {
    for (const tag of keywords(photo)) {
      if (result.has(tag)) continue;
      const swatches = (photo.colors || []).map((hex) => ({ hex, c: rgb(hex) })).filter((s) => s.c);
      const pick = swatches.sort((a, b) => chroma(b.c!) - chroma(a.c!))[0];
      result.set(tag, pick ? readable(pick.hex) : FALLBACK);
    }
  }
  return result;
}
