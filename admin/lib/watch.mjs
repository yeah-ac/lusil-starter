import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { IMPORT_EXTENSIONS } from './files.mjs';
import { readJson, writeJsonAtomic } from './files.mjs';

const expand = (p) => resolve(p.replace(/^~(?=$|\/)/, homedir()));
const IMPORTED_DIR = 'Imported';
const BATCH_GAP = 30 * 60 * 1000;

/**
 * Watch folders: any folder on this computer (a cloud-drive sync folder, a
 * camera card's DCIM, an "Inbox" folder) is polled; new photos that have
 * stopped changing are imported automatically. Polling works the same on
 * every OS and with network/cloud folders where file events are unreliable.
 */
export class Watcher extends EventEmitter {
  constructor({ settings, pipeline, store }) {
    super();
    this.settings = settings;
    this.pipeline = pipeline;
    this.store = store;
    this.statePath = join(store.config.localDir, 'watch-state.json');
    this.state = readJson(this.statePath, { files: {}, batches: {} });
    this.pending = new Map();
    this.timer = null;
    this.scanning = false;
    this.lastScan = null;
    this.errors = {};
  }

  get options() {
    return this.settings.get('watch');
  }

  start() {
    this.stop();
    const folders = this.options.folders.filter((f) => f.enabled !== false);
    if (folders.length === 0) return;
    this.timer = setInterval(() => this.scan(), Math.max(5, this.options.intervalSeconds || 15) * 1000);
    this.scan();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  listImages(dir, out = [], depth = 0) {
    if (depth > 6) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === IMPORTED_DIR) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) this.listImages(path, out, depth + 1);
      else if (IMPORT_EXTENSIONS.includes(entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase())) out.push(path);
    }
    return out;
  }

  /** Marks everything already in a folder as seen, so only photos added from now on are imported. */
  baseline(folder) {
    const dir = expand(folder.path);
    if (!existsSync(dir)) return 0;
    let count = 0;
    for (const path of this.listImages(dir)) {
      try {
        const stat = statSync(path);
        this.state.files[path] = { sig: `${stat.size}:${stat.mtimeMs}`, status: 'existing', at: Date.now() };
        count += 1;
      } catch {}
    }
    writeJsonAtomic(this.statePath, this.state);
    return count;
  }

  albumFor(folder) {
    if (folder.album && folder.album !== 'auto') return folder.album;
    // One new album per batch: files arriving within 30 minutes of each other share it.
    const batch = this.state.batches[folder.id];
    if (batch && Date.now() - batch.at < BATCH_GAP) {
      batch.at = Date.now();
      return batch.album;
    }
    const album = this.store.nextAlbum();
    this.state.batches[folder.id] = { album, at: Date.now() };
    return album;
  }

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      for (const folder of this.options.folders.filter((f) => f.enabled !== false)) {
        const dir = expand(folder.path);
        if (!existsSync(dir)) {
          this.errors[folder.id] = 'Folder not found';
          continue;
        }
        delete this.errors[folder.id];
        for (const path of this.listImages(dir)) {
          let stat;
          try {
            stat = statSync(path);
          } catch {
            continue;
          }
          const sig = `${stat.size}:${stat.mtimeMs}`;
          if (this.state.files[path]?.sig === sig) continue; // already handled
          // Only import once the file has stopped changing between two scans (syncing/copying).
          const seen = this.pending.get(path);
          if (!seen || seen.sig !== sig) {
            this.pending.set(path, { sig, at: Date.now() });
            continue;
          }
          this.pending.delete(path);
          const album = this.albumFor(folder);
          try {
            const result = await this.pipeline.importFile(path, { album });
            this.state.files[path] = { sig, status: result.status, rel: result.rel || result.existing || null, at: Date.now() };
            if (folder.after === 'move' && result.status !== 'rejected') {
              const target = join(dir, IMPORTED_DIR, new Date().toISOString().slice(0, 10), basename(path));
              mkdirSync(dirname(target), { recursive: true });
              renameSync(path, target);
            }
            this.emit('imported', { folder: folder.id, path, result });
          } catch (error) {
            this.state.files[path] = { sig, status: 'error', message: error.message, at: Date.now() };
          }
        }
      }
      writeJsonAtomic(this.statePath, this.state);
    } finally {
      this.scanning = false;
      this.lastScan = new Date().toISOString();
      this.emit('status', this.status());
    }
  }

  status() {
    const counts = {};
    for (const [path, f] of Object.entries(this.state.files)) {
      const folder = this.options.folders.find((x) => path.startsWith(expand(x.path)));
      if (!folder) continue;
      counts[folder.id] ??= { imported: 0, duplicate: 0, rejected: 0, error: 0, existing: 0 };
      counts[folder.id][f.status] = (counts[folder.id][f.status] || 0) + 1;
    }
    return {
      running: Boolean(this.timer),
      lastScan: this.lastScan,
      waiting: this.pending.size,
      folders: this.options.folders.map((f) => ({ ...f, exists: existsSync(expand(f.path)), error: this.errors[f.id] || null, counts: counts[f.id] || {} })),
    };
  }
}
