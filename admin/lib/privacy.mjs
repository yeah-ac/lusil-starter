import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import piexif from 'piexifjs';


let exifrPromise;
const loadExifr = () => (exifrPromise ??= import('exifr/dist/full.esm.mjs').then((m) => m.default || m));

export function km(a, b) {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Removes the GPS block from a JPEG's EXIF in place (no re-encode). Returns true if there was one. */
export function stripJpegGps(file) {
  const data = readFileSync(file).toString('binary');
  let exif;
  try {
    exif = piexif.load(data);
  } catch {
    return false;
  }
  if (!exif.GPS || Object.keys(exif.GPS).length === 0) return false;
  exif.GPS = {};
  delete exif['0th'][piexif.ImageIFD.GPSTag];
  writeFileSync(file, Buffer.from(piexif.insert(piexif.dump(exif), data), 'binary'));
  return true;
}

export async function readGps(file) {
  if (!existsSync(file)) return null;
  const exifr = await loadExifr();
  const gps = await exifr.gps(file).catch(() => null);
  return gps && Number.isFinite(gps.latitude) ? { lat: gps.latitude, lng: gps.longitude } : null;
}

const isJpeg = (p) => /\.jpe?g$/i.test(p);

/**
 * Privacy zones: places (e.g. home) where photos must not reveal an exact
 * location. Inside a zone, GPS is removed from the published image files and
 * the location shown on the site is either hidden or rounded to ~1 km.
 * Optionally GPS can be removed from every published file, with the
 * coordinates kept in the metadata so the site's map still works.
 */
export class Privacy {
  constructor({ store, settings }) {
    this.store = store;
    this.settings = settings;
  }

  get options() {
    return this.settings.get('privacy');
  }

  zoneFor(point) {
    if (!point || point.lat == null || point.lng == null) return null;
    return this.options.zones.find((z) => km(point, z) <= Number(z.radiusKm || 0.5)) || null;
  }

  /** Strips GPS from rel's derived JPEGs if a zone (or the "all" setting) says so. Returns the GPS that was in the files. */
  async protectFiles(rel) {
    const mode = this.options.stripGpsFromFiles;
    if (mode === 'off') return null;
    const gps = await readGps(this.store.adapter.previewPath(rel));
    if (!gps) return null;
    if (mode === 'zones' && !this.zoneFor(gps)) return null;
    for (const file of this.store.adapter.outputs(rel)) if (isJpeg(file) && existsSync(file)) stripJpegGps(file);
    // The file no longer carries GPS: forget the cached "value in the file" so overrides compare correctly.
    this.store.embedded.delete(this.store.adapter.key(rel));
    return gps;
  }

  /** What the site should show for a location, or undefined to leave it as is. */
  publicLocation(point) {
    const zone = this.zoneFor(point);
    if (!zone) return undefined;
    if (zone.mode === 'coarse') return { lat: Math.round(point.lat * 100) / 100, lng: Math.round(point.lng * 100) / 100 };
    return null;
  }

  /** After processing or a location edit: make the entry's location respect the zones. */
  async protectEntry(key, gpsFromFiles) {
    const entry = this.store.byKey.get(key);
    if (!entry) return;
    const current = entry.latitude === '' || entry.latitude == null ? null : { lat: Number(entry.latitude), lng: Number(entry.longitude) };
    const point = current || gpsFromFiles;
    if (!point) return;
    const target = this.publicLocation(point);
    if (target === undefined) {
      // Outside zones: if the files were stripped ("all" mode), keep the coordinates in the metadata.
      if (gpsFromFiles) await this.store.pinLocation(key, point);
      return;
    }
    if (target === null) {
      if (current) await this.store.edit([key], { type: 'clearLocation' });
    } else if (!current || current.lat !== target.lat || current.lng !== target.lng) {
      await this.store.edit([key], { type: 'setLocation', lat: target.lat, lng: target.lng });
    }
  }

  /** Published photos that currently break the privacy settings. */
  async audit() {
    const mode = this.options.stripGpsFromFiles;
    const issues = [];
    for (const entry of this.store.photos) {
      const rel = this.store.relFor(entry);
      const point = entry.latitude === '' || entry.latitude == null ? null : { lat: Number(entry.latitude), lng: Number(entry.longitude) };
      const reasons = [];
      const target = point ? this.publicLocation(point) : undefined;
      if (target === null) reasons.push('exact location shown inside a privacy zone');
      else if (target && (target.lat !== point.lat || target.lng !== point.lng)) reasons.push('location not rounded inside a privacy zone');
      if (mode !== 'off') {
        const files = this.store.adapter.outputs(rel).filter((f) => isJpeg(f) && existsSync(f));
        for (const file of files) {
          const gps = await readGps(file);
          if (gps && (mode === 'all' || this.zoneFor(gps))) {
            reasons.push('GPS in the published image file');
            break;
          }
        }
      }
      if (reasons.length) issues.push({ key: entry.smallFile, reasons });
    }
    return issues;
  }

  async apply(keys) {
    let fixed = 0;
    for (const key of keys) {
      const entry = this.store.byKey.get(key);
      if (!entry) continue;
      const gps = await this.protectFiles(this.store.relFor(entry));
      await this.protectEntry(key, gps);
      fixed += 1;
    }
    return fixed;
  }
}
