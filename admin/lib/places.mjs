import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { download } from './models.mjs';
import { readJson, writeJsonAtomic } from './files.mjs';
import { km } from './privacy.mjs';

/** Extracts one file from a .zip buffer (stored or deflated entries). */
export function unzipEntry(buffer, wanted) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file.');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt zip directory.');
    const method = buffer.readUInt16LE(p + 10);
    const size = buffer.readUInt32LE(p + 20);
    const nameLength = buffer.readUInt16LE(p + 28);
    const extraLength = buffer.readUInt16LE(p + 30);
    const commentLength = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf-8', p + 46, p + 46 + nameLength);
    if (!wanted || name === wanted) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`${wanted} not found in zip.`);
}

/**
 * Offline place names from GeoNames (cities with 15,000+ people, CC BY 4.0).
 * Nothing leaves the machine: coordinates are looked up in a local copy.
 */
export class Places {
  constructor(config) {
    this.dir = join(config.localDir, 'places');
    this.file = join(this.dir, 'cities.json');
    this.source = config.places?.source;
    this.countriesSource = config.places?.countries || 'https://download.geonames.org/export/dump/countryInfo.txt';
    this.cities = null;
    this.grid = null;
    this.state = 'idle';
    this.message = '';
  }

  get installed() {
    return existsSync(this.file);
  }

  status() {
    return { installed: this.installed, state: this.state, message: this.message, cities: this.cities?.length || null };
  }

  async download(onProgress = () => {}) {
    if (!this.source) throw new Error('No place-name source configured.');
    this.state = 'downloading';
    this.message = '';
    mkdirSync(this.dir, { recursive: true });
    const zipPath = join(this.dir, 'cities.zip');
    const countryPath = join(this.dir, 'countryInfo.txt');
    try {
      await download(this.source, zipPath, onProgress);
      await download(this.countriesSource, countryPath);
      const text = unzipEntry(readFileSync(zipPath), null).toString('utf-8');
      const countries = {};
      for (const line of readFileSync(countryPath, 'utf-8').split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const cols = line.split('\t');
        countries[cols[0]] = cols[4];
      }
      const cities = [];
      for (const line of text.split('\n')) {
        const c = line.split('\t');
        if (c.length < 15) continue;
        cities.push([c[1], +Number(c[4]).toFixed(4), +Number(c[5]).toFixed(4), c[8], Number(c[14]) || 0]);
      }
      writeJsonAtomic(this.file, { countries, cities }, { pretty: false });
      unlinkSync(zipPath);
      this.cities = null;
      this.load();
      this.state = 'ready';
    } catch (error) {
      this.state = 'error';
      this.message = error.message;
      throw error;
    }
  }

  load() {
    if (this.cities || !this.installed) return Boolean(this.cities);
    const data = readJson(this.file, null);
    if (!data) return false;
    this.countries = data.countries;
    this.cities = data.cities.map(([name, lat, lng, cc, pop]) => ({ name, lat, lng, cc, pop }));
    this.grid = new Map();
    for (const city of this.cities) {
      const cell = `${Math.floor(city.lat)},${Math.floor(city.lng)}`;
      if (!this.grid.has(cell)) this.grid.set(cell, []);
      this.grid.get(cell).push(city);
    }
    this.state = 'ready';
    return true;
  }

  /** Nearest city within maxKm and its country, or null. */
  lookup(lat, lng, maxKm = 25) {
    if (!this.load()) return null;
    let best = null;
    const la = Math.floor(lat);
    const lo = Math.floor(lng);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const city of this.grid.get(`${la + dy},${lo + dx}`) || []) {
          const d = km({ lat, lng }, city);
          if (d <= maxKm && (!best || d < best.d)) best = { ...city, d };
        }
      }
    }
    if (!best) return null;
    return { city: best.name, country: this.countries[best.cc] || best.cc, km: Math.round(best.d * 10) / 10 };
  }
}
