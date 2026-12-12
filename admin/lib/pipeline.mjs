import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, extname, join } from 'node:path';
import { convertHeif } from './convert.mjs';
import sharp from 'sharp';
import { IMPORT_EXTENSIONS, SEGMENT_PATTERN } from './files.mjs';

const CONCURRENCY = 2;
const UNSUPPORTED_HINTS = {
  '.dng': 'RAW files aren’t supported. Export a JPEG from your editor first.',
  '.raf': 'RAW files aren’t supported. Export a JPEG from your editor first.',
  '.webp': 'WebP uploads aren’t supported. Use the JPEG or PNG version.',
};

function sha1File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha1');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

function safeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const ext = extname(base).toLowerCase();
  const stem = base.slice(0, base.length - ext.length)
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return { stem: stem || `photo-${Date.now()}`, ext, original: base };
}

const stemOf = (name) => name.replace(/\.[^.]+$/, '').toLowerCase();

/**
 * Import + processing queue. All file layout knowledge comes from the
 * pipeline adapter (config.adapter); originals live in config.originalsDir.
 */
export class Pipeline extends EventEmitter {
  constructor({ store, ai, privacy }) {
    super();
    this.store = store;
    this.config = store.config;
    this.adapter = store.adapter;
    this.ai = ai;
    this.privacy = privacy;
    this.queue = [];
    this.active = 0;
    this.items = new Map();
    this.sizeIndex = null;
    this.hashCache = new Map();
  }

  original(...parts) {
    return join(this.config.originalsDir, ...parts);
  }

  // --- Duplicate detection -------------------------------------------------------

  buildSizeIndex() {
    this.sizeIndex = new Map();
    for (const album of this.store.originalAlbums()) {
      const dir = this.original(album);
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.')) continue;
        try {
          const { size } = statSync(join(dir, name));
          if (!this.sizeIndex.has(size)) this.sizeIndex.set(size, []);
          this.sizeIndex.get(size).push(`${album}/${name}`);
        } catch {}
      }
    }
  }

  async findDuplicate(size, hash) {
    if (!this.sizeIndex) this.buildSizeIndex();
    for (const rel of this.sizeIndex.get(size) || []) {
      const path = this.original(rel);
      if (!existsSync(path)) continue;
      const cacheKey = `${rel}:${statSync(path).mtimeMs}`;
      if (!this.hashCache.has(cacheKey)) this.hashCache.set(cacheKey, await sha1File(path));
      if (this.hashCache.get(cacheKey) === hash) return rel;
    }
    return null;
  }

  /** A stem is taken if any original or derived file in the album uses it (AVIF/WebP copies are named by stem). */
  stemTaken(album, stem) {
    const lower = stem.toLowerCase();
    const probe = `${album}/${stem}.jpg`;
    const dirs = new Set([this.original(album), ...this.adapter.outputs(probe).map((p) => dirname(p))]);
    for (const dir of dirs) {
      if (existsSync(dir) && readdirSync(dir).some((name) => stemOf(name) === lower)) return true;
    }
    const id = `${album}/${stem}`;
    if (this.store.byId.has(id)) return true;
    const slug = id.replace(/\//g, '-');
    return this.store.photos.some((p) => p.slug === slug);
  }

  nextAlbumName() {
    return this.store.nextAlbum();
  }

  // --- Import ----------------------------------------------------------------------

  /** Streams one file into originals/<album>/ and queues it for processing. */
  async importStream(stream, { album, name }) {
    if (!SEGMENT_PATTERN.test(album || '')) {
      throw new Error('Album names may only contain letters, numbers, dashes and underscores.');
    }
    const { stem, ext, original } = safeFileName(name);
    if (!IMPORT_EXTENSIONS.includes(ext)) {
      stream.resume?.();
      return { status: 'rejected', name: original, message: UNSUPPORTED_HINTS[ext] || `Only JPEG, PNG and HEIC files can be added (got “${ext || 'no extension'}”).` };
    }

    const dir = this.original(album);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.upload-${randomBytes(6).toString('hex')}.part`);
    const hash = createHash('sha1');
    let size = 0;
    const tap = new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });

    try {
      await pipeline(stream, tap, createWriteStream(tmp));
    } catch (error) {
      if (existsSync(tmp)) unlinkSync(tmp);
      throw error;
    }

    const heif = ext === '.heic' || ext === '.heif';
    // Reject anything that isn't a decodable image before it lands in the originals.
    try {
      const meta = heif ? null : await sharp(tmp).metadata();
      if (!heif && (!meta.width || !meta.height || !['jpeg', 'png'].includes(meta.format))) throw new Error('no dimensions');
    } catch {
      unlinkSync(tmp);
      return { status: 'rejected', name: original, message: 'This file isn’t a readable JPEG or PNG image.' };
    }

    const digest = hash.digest('hex');
    const duplicate = await this.findDuplicate(size, digest);
    if (duplicate) {
      unlinkSync(tmp);
      const [dupAlbum, dupName] = duplicate.split('/');
      return { status: 'duplicate', name: original, message: `Already in album ${dupAlbum} as ${dupName}.`, existing: duplicate };
    }

    const converted = tmp + '.jpg';
    if (heif) {
      try { await convertHeif(tmp, converted); }
      catch (error) {
        unlinkSync(tmp);
        return { status: 'rejected', name: original, message: error.message };
      }
    }
    let finalStem = stem;
    for (let n = 2; this.stemTaken(album, finalStem); n++) finalStem = `${stem}-${n}`;
    const fileName = finalStem + (heif ? '.jpg' : ext);
    const rel = `${album}/${fileName}`;
    const sourceRel = album + '/' + finalStem + ext;
    renameSync(tmp, this.original(sourceRel));
    if (heif) renameSync(converted, join(dir, fileName));

    if (!this.sizeIndex) this.buildSizeIndex();
    if (!this.sizeIndex.has(size)) this.sizeIndex.set(size, []);
    this.sizeIndex.get(size).push(sourceRel);
    this.hashCache.set(`${sourceRel}:${statSync(this.original(sourceRel)).mtimeMs}`, digest);

    this.enqueue(rel);
    return {
      status: 'imported',
      name: original,
      rel,
      key: this.adapter.key(rel),
      message: finalStem === stem ? '' : `Renamed to ${fileName} (name already used in album ${album}).`,
    };
  }

  /** Imports a file already on disk (watch folders, phone uploads). */
  importFile(path, { album }) {
    return this.importStream(createReadStream(path), { album, name: basename(path) });
  }

  // --- Processing queue ------------------------------------------------------------

  enqueue(rel, { force = false, analyse = true } = {}) {
    const existing = this.items.get(rel);
    if (existing && (existing.state === 'queued' || existing.state === 'processing')) return;
    this.items.set(rel, { rel, key: this.adapter.key(rel), state: 'queued', message: '', at: Date.now() });
    this.queue.push({ rel, force, analyse });
    this.emitQueue();
    this.pump();
  }

  pump() {
    while (this.active < CONCURRENCY && this.queue.length > 0) {
      const job = this.queue.shift();
      this.active += 1;
      this.run(job).finally(() => {
        this.active -= 1;
        this.pruneDone();
        this.emitQueue();
        this.pump();
      });
    }
  }

  async run({ rel, force, analyse }) {
    const item = this.items.get(rel);
    item.state = 'processing';
    this.emitQueue();
    const outputs = this.adapter.outputs(rel);
    const created = outputs.filter((p) => !existsSync(p));
    try {
      const hasOriginal = existsSync(this.original(rel));
      if (!hasOriginal && !existsSync(this.adapter.previewPath(rel))) throw new Error('The original file is missing.');
      if (force && hasOriginal && this.adapter.name !== 'default') for (const path of outputs) if (existsSync(path)) unlinkSync(path);
      if (hasOriginal) await this.adapter.processOriginal(rel, { force });
      const gps = this.privacy ? await this.privacy.protectFiles(rel) : null;
      const raw = await this.adapter.describe(rel, { overrides: {} });
      if (!raw) {
        throw new Error('Could not read the processed image. Check the original and retry.');
      }
      this.store.upsert(raw);
      if (this.privacy) await this.privacy.protectEntry(raw.smallFile, gps);
      item.state = 'done';
      item.at = Date.now();
      if (analyse) this.ai.enqueue([raw.smallFile]);
      this.emit('processed', { rel, key: raw.smallFile });
    } catch (error) {
      for (const path of created) if (existsSync(path)) unlinkSync(path);
      item.state = 'error';
      item.message = error instanceof Error ? error.message : String(error);
      item.at = Date.now();
    }
  }

  pruneDone() {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [rel, item] of this.items) {
      if (item.state === 'done' && item.at < cutoff) this.items.delete(rel);
    }
  }

  dismissItem(rel) {
    const item = this.items.get(rel);
    if (item && (item.state === 'error' || item.state === 'done')) this.items.delete(rel);
    this.emitQueue();
  }

  snapshot() {
    const items = [...this.items.values()];
    return {
      queued: items.filter((i) => i.state === 'queued').length,
      processing: items.filter((i) => i.state === 'processing').length,
      done: items.filter((i) => i.state === 'done').length,
      errors: items.filter((i) => i.state === 'error'),
      items: items.slice(-200),
    };
  }

  emitQueue() {
    this.emit('queue', this.snapshot());
  }

  // --- Discarding unpublished photos ----------------------------------------------------

  /**
   * Removes a photo that was never committed: the original is moved to
   * <originals>/.discarded/ (not deleted), derived files are removed.
   */
  async discard(key, { allowPublished = false } = {}) {
    const entry = this.store.byKey.get(key);
    if (!entry) throw new Error('Photo not found.');
    if (this.store.statusFor(entry) !== 'new' && !allowPublished) {
      throw new Error('Only photos that haven’t been published yet can be discarded here.');
    }
    const rel = this.adapter.rel(key);
    const original = this.original(rel);
    if (existsSync(original)) {
      let target = this.original('.discarded', rel);
      if (existsSync(target)) target = target.replace(/(\.[^.]+)$/, `-${Date.now()}$1`);
      mkdirSync(dirname(target), { recursive: true });
      renameSync(original, target);
      for (const ext of ['.heic', '.heif']) {
        if (!original.endsWith('.jpg')) break;
        const companion = original.slice(0, -4) + ext;
        if (!existsSync(companion)) continue;
        let destination = target.slice(0, -4) + ext;
        if (existsSync(destination)) destination = target.slice(0, -4) + '-' + randomBytes(6).toString('hex') + ext;
        renameSync(companion, destination);
      }
    }
    // Stem-named copies (AVIF/WebP) may be shared with a same-named sibling (X.JPG + X.jpeg): rebuild those after.
    const siblings = (this.store.byId.get(entry.id) || []).filter((e) => e.smallFile !== key);
    for (const path of this.adapter.outputs(rel)) if (existsSync(path)) unlinkSync(path);
    this.store.remove(key);
    for (const sibling of siblings) this.enqueue(this.adapter.rel(sibling.smallFile), { analyse: false });
    if (this.sizeIndex) this.buildSizeIndex();
  }
}
