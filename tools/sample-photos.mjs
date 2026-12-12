#!/usr/bin/env node
/**
 * Writes a few generated "photos" (gradient landscapes with real EXIF: dates,
 * camera settings, GPS) into the originals folder, for CI and for trying a new
 * site before adding real photos. Nobody's faces or homes are in them.
 *
 *   node tools/sample-photos.mjs [--root <site>] [--out <originals folder>]
 *
 * Then `node admin/build.mjs` resizes them and writes photos.json. If the site
 * has no photo-overrides.json yet, one is written with tags for the samples.
 * One file is named with an upper-case .JPG, as cameras do, so builds on Linux
 * (where file names are case-sensitive) are checked to include it.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const root = resolve(flag('--root', process.cwd()));
const out = resolve(root, flag('--out', 'public/original'));
const overridesPath = join(root, 'src/data/photo-overrides.json');

// sky, horizon, land, shadow; sun position; size; when; where; caption; tags
const SAMPLES = [
  { file: '1/sample-01.jpg', colors: ['#7fb3e0', '#f3d9a4', '#3d6b4f', '#1f3a2b'], sun: [0.75, 0.28], size: [1800, 1200], when: '2026:05:02 07:41:10', gps: [51.4769, -0.0005], caption: 'Morning over the hill', tags: ['hills', 'morning'] },
  { file: '1/sample-02.jpg', colors: ['#f6b07a', '#f9e1b5', '#6c5b4b', '#2e2620'], sun: [0.3, 0.55], size: [1800, 1200], when: '2026:05:02 19:12:44', gps: [51.4812, -0.0081], caption: '', tags: ['hills', 'evening'] },
  { file: '1/SAMPLE-03.JPG', colors: ['#9ec9d9', '#e8f1f2', '#4f7a8a', '#22343b'], sun: [0.5, 0.2], size: [1200, 1800], when: '2026:05:03 11:05:00', gps: null, caption: 'Upper-case file name', tags: ['sea'] },
  { file: '2/sample-04.jpg', colors: ['#2b2d5c', '#5d4a7a', '#1b1b2f', '#0d0d18'], sun: [0.62, 0.3], size: [1800, 1200], when: '2026:08:14 22:30:15', gps: [55.9533, -3.1883], caption: 'Night', tags: ['night', 'city'] },
  { file: '2/sample-05.jpg', colors: ['#c4dbe8', '#fdfaf0', '#8aa36b', '#4b5d36'], sun: [0.18, 0.22], size: [1800, 1200], when: '2026:08:15 09:00:00', gps: [55.9486, -3.2008], caption: '', tags: ['city', 'morning'] },
  { file: '2/sample-06.jpg', colors: ['#e9c46a', '#f4a261', '#2a9d8f', '#264653'], sun: [0.85, 0.4], size: [1800, 1200], when: '2026:08:15 17:45:30', gps: null, caption: '', tags: ['sea', 'evening'] },
];

const svg = ({ colors: [sky, horizon, land, shadow], sun: [sx, sy], size: [w, h] }) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="${horizon}"/>
    </linearGradient>
    <linearGradient id="land" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${land}"/><stop offset="1" stop-color="${shadow}"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  <circle cx="${sx * w}" cy="${sy * h}" r="${Math.min(w, h) * 0.06}" fill="#fff6dc" opacity="0.9"/>
  <path d="M0 ${h * 0.62} Q ${w * 0.25} ${h * 0.5} ${w * 0.5} ${h * 0.6} T ${w} ${h * 0.58} V ${h} H 0 Z" fill="url(#land)"/>
  <path d="M0 ${h * 0.78} Q ${w * 0.4} ${h * 0.68} ${w} ${h * 0.8} V ${h} H 0 Z" fill="${shadow}" opacity="0.7"/>
</svg>`;

/** Degrees as an EXIF rational triple: "51/1 28/1 3684/100". */
const dms = (value) => {
  const a = Math.abs(value);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = Math.round(((a - d) * 60 - m) * 60 * 100);
  return `${d}/1 ${m}/1 ${s}/100`;
};

for (const sample of SAMPLES) {
  const target = join(out, sample.file);
  mkdirSync(dirname(target), { recursive: true });
  const [w, h] = sample.size;
  const exif = {
    IFD0: { Make: 'Sample', Model: 'Generated', ...(sample.caption ? { ImageDescription: sample.caption } : {}) },
    IFD2: {
      DateTimeOriginal: sample.when,
      DateTimeDigitized: sample.when,
      ExposureTime: '1/250',
      FNumber: '8/1',
      ISOSpeedRatings: '200',
      FocalLength: '23/1',
      PixelXDimension: String(w),
      PixelYDimension: String(h),
    },
  };
  if (sample.gps) {
    const [lat, lng] = sample.gps;
    exif.IFD3 = { GPSLatitudeRef: lat >= 0 ? 'N' : 'S', GPSLatitude: dms(lat), GPSLongitudeRef: lng >= 0 ? 'E' : 'W', GPSLongitude: dms(lng) };
  }
  await sharp(Buffer.from(svg(sample))).jpeg({ quality: 92 }).withExif(exif).toFile(target);
}
console.log(`Wrote ${SAMPLES.length} sample photos to ${out}`);

if (!existsSync(overridesPath)) {
  const overrides = Object.fromEntries(SAMPLES.map((s) => [s.file.replace(/\.(jpe?g)$/i, ''), { Keywords: s.tags }]));
  mkdirSync(dirname(overridesPath), { recursive: true });
  writeFileSync(overridesPath, `${JSON.stringify(overrides, null, 2)}\n`);
  console.log(`Wrote tags for them to ${overridesPath}`);
}
