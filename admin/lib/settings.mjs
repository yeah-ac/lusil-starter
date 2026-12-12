import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './files.mjs';

/**
 * Machine-local settings (<localDir>/settings.json, never committed): things
 * that are about this computer or are sensitive, like privacy zones (home
 * coordinates), watch folders, backup targets and the phone-upload token.
 */
export const SETTINGS_DEFAULTS = {
  privacy: {
    zones: [], // [{ id, name, lat, lng, radiusKm, mode: 'hide' | 'coarse' }]
    stripGpsFromFiles: 'zones', // 'zones' | 'all' | 'off'
  },
  watch: {
    folders: [], // [{ id, path, album: 'auto' | '<name>', after: 'leave' | 'move', enabled }]
    intervalSeconds: 15,
  },
  backup: {
    type: 'folder', // 'folder' | 'command'
    target: '', // folder path, e.g. a synced cloud-drive folder or external disk
    command: '', // e.g. rclone copy "{originals}" remote:photos
    includeData: true,
    lastRun: null,
  },
  xmp: { auto: false },
  phone: { port: 4323 },
};

function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

export class LocalSettings {
  constructor(localDir) {
    this.path = join(localDir, 'settings.json');
    this.values = merge(SETTINGS_DEFAULTS, readJson(this.path, {}));
  }

  get(section) {
    return this.values[section];
  }

  update(section, patch) {
    this.values[section] = merge(this.values[section] || {}, patch);
    writeJsonAtomic(this.path, this.values);
    return this.values[section];
  }

  replace(section, value) {
    this.values[section] = value;
    writeJsonAtomic(this.path, this.values);
    return value;
  }

  all() {
    return this.values;
  }
}
