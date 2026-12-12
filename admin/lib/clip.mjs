import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { debounce, readJson, writeJsonAtomic } from './files.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function dot(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

/**
 * Optional CLIP index: natural-language search ("dog on the beach") and
 * image-only tag ideas. Everything runs locally; the model (~150 MB) is
 * downloaded only through the downloads manager (assets.mjs).
 */
export class Clip extends EventEmitter {
  constructor({ config, store }) {
    super();
    this.config = config;
    this.store = store;
    this.model = config.clip?.model || 'Xenova/clip-vit-base-patch32';
    this.cacheDir = join(config.localDir, 'models', 'transformers');
    this.indexPath = join(config.localDir, 'clip-index.json');
    const saved = readJson(this.indexPath, null);
    this.vectors = new Map(saved?.model === this.model ? Object.entries(saved.vectors) : []);
    this.save = debounce(() => writeJsonAtomic(this.indexPath, { model: this.model, vectors: Object.fromEntries(this.vectors) }, { pretty: false }), 3000);
    this.state = this.installed ? 'stopped' : 'not-installed';
    this.message = '';
    this.download = null;
    this.worker = null;
    this.pending = new Map();
    this.queue = [];
    this.busy = false;
    this.tagVectors = null;
  }

  get installed() {
    const dir = join(this.cacheDir, ...this.model.split('/'), 'onnx');
    return existsSync(dir) && readdirSync(dir).filter((f) => f.endsWith('.onnx')).length >= 2;
  }

  /** Downloads the model (if needed) and starts it; resolves once it's ready. @param onProgress (fraction 0–1) */
  async install(onProgress = () => {}, expected = 156e6) {
    if (this.state === 'ready') return;
    if (this.worker && this.state !== 'loading') {
      await new Promise((done) => {
        this.worker.once('exit', done);
        this.worker.disconnect();
      });
    }
    const files = new Map();
    await new Promise((resolve, reject) => {
      const onStatus = (st) => {
        if (st.download) {
          files.set(st.download.file, st.download);
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded || 0;
            total += f.total || 0;
          }
          onProgress(loaded / Math.max(total, expected));
        }
        if (st.state === 'ready' || st.state === 'error' || (st.state !== 'loading' && !this.worker)) {
          this.off('status', onStatus);
          if (st.state === 'ready') resolve();
          else reject(new Error(st.message || 'The model didn’t load.'));
        }
      };
      this.on('status', onStatus);
      this.start({ allowDownload: true });
    });
  }

  status() {
    return {
      state: this.state,
      message: this.message,
      model: this.model,
      installed: this.installed,
      indexed: this.vectors.size,
      total: this.store.byId.size,
      queue: this.queue.length,
      download: this.download,
    };
  }

  emitStatus() {
    this.emit('status', this.status());
  }

  /** Starts the worker; downloads the model first if allowed. */
  start({ allowDownload = false } = {}) {
    if (this.worker) return;
    this.state = 'loading';
    this.emitStatus();
    this.worker = fork(join(here, 'clip-worker.mjs'), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: ['--no-deprecation'] });
    let stderr = '';
    this.worker.stderr.on('data', (c) => {
      stderr = (stderr + c).slice(-2000);
    });
    this.worker.on('message', (m) => this.onMessage(m));
    this.worker.on('exit', (code) => {
      this.worker = null;
      if (this.state !== 'error') this.state = this.installed ? 'stopped' : 'not-installed';
      if (code) this.message = stderr.split('\n').filter(Boolean).slice(-2).join(' ');
      for (const { reject } of this.pending.values()) reject(new Error('CLIP worker stopped.'));
      this.pending.clear();
      this.emitStatus();
    });
    this.worker.send({ type: 'init', model: this.model, cacheDir: this.cacheDir, allowDownload });
  }

  stop() {
    this.worker?.disconnect();
  }

  onMessage(m) {
    if (m.type === 'status') {
      this.state = m.state;
      this.message = m.message || '';
      if (m.state === 'ready') {
        this.download = null;
        this.tagVectors = null;
        this.pump();
      }
      this.emitStatus();
    } else if (m.type === 'progress') {
      this.download = { file: m.file, loaded: m.loaded, total: m.total };
      this.emitStatus();
    } else if (m.type === 'result' || m.type === 'error') {
      const p = this.pending.get(m.reqId);
      this.pending.delete(m.reqId);
      if (!p) return;
      if (m.type === 'error') p.reject(new Error(m.message));
      else p.resolve(m.vector || m.vectors);
    }
  }

  call(message) {
    if (!this.worker || this.state !== 'ready') return Promise.reject(new Error('CLIP isn’t running.'));
    const reqId = `${Date.now()}-${Math.random()}`;
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.worker.send({ ...message, reqId });
    });
  }

  /** Queues photos (by id) that have no embedding yet, or `all`. */
  index({ all = false } = {}) {
    const ids = [...this.store.byId.keys()].filter((id) => all || !this.vectors.has(id));
    const queued = new Set(this.queue);
    for (const id of ids) if (!queued.has(id)) this.queue.push(id);
    this.emitStatus();
    this.pump();
    return ids.length;
  }

  async pump() {
    if (this.busy || this.state !== 'ready') return;
    this.busy = true;
    let processed = 0;
    try {
      while (this.queue.length && this.state === 'ready') {
        const id = this.queue.shift();
        const entry = this.store.byId.get(id)?.[0];
        if (!entry) continue;
        try {
          this.vectors.set(id, await this.call({ type: 'image', path: this.store.absolute(entry.smallFile) }));
          processed += 1;
          this.save();
        } catch (error) {
          this.message = error.message;
        }
        if (this.queue.length % 10 === 0) this.emitStatus();
      }
    } finally {
      this.busy = false;
      this.emitStatus();
      if (processed) this.emit('indexed');
    }
  }

  cancel() {
    const dropped = this.queue.length;
    this.queue = [];
    this.emitStatus();
    return dropped;
  }

  /** Photos ranked by similarity to a text query. */
  async search(text, limit = 120) {
    const [q] = await this.call({ type: 'text', texts: [text] });
    return [...this.vectors.entries()]
      .map(([id, v]) => ({ id, score: dot(q, v) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /** Text embeddings for any prompts, cached in memory and on disk (they never change for a model). */
  async embedTexts(texts) {
    if (!this.textCache) {
      const saved = readJson(join(this.config.localDir, 'clip-text.json'), null);
      this.textCache = new Map(saved?.model === this.model ? Object.entries(saved.vectors) : []);
    }
    const missing = [...new Set(texts)].filter((t) => !this.textCache.has(t));
    for (let i = 0; i < missing.length; i += 64) {
      const batch = missing.slice(i, i + 64);
      const vectors = await this.call({ type: 'text', texts: batch });
      batch.forEach((t, j) => this.textCache.set(t, vectors[j]));
    }
    if (missing.length) writeJsonAtomic(join(this.config.localDir, 'clip-text.json'), { model: this.model, vectors: Object.fromEntries(this.textCache) }, { pretty: false });
    return new Map(texts.map((t) => [t, this.textCache.get(t)]));
  }

  /** Text embeddings for tags ("a photo of {tag}"), cached until the tag list changes. */
  async tagEmbeddings(tags) {
    const key = tags.join('\u0000');
    if (this.tagVectors?.key === key) return this.tagVectors.map;
    const vectors = await this.call({ type: 'text', texts: tags.map((t) => `a photo of ${t}`) });
    const map = new Map(tags.map((t, i) => [t, vectors[i]]));
    this.tagVectors = { key, map };
    return map;
  }

  /**
   * Zero-shot tag scores for one photo: softmax over the tag list
   * (temperature 100, as in CLIP), so scores are comparable across photos.
   */
  zeroShot(id, tagMap, { top = 3, min = 0.25 } = {}) {
    const v = this.vectors.get(id);
    if (!v || !tagMap) return [];
    const logits = [...tagMap.entries()].map(([tag, t]) => ({ tag, l: 100 * dot(v, t) }));
    const max = Math.max(...logits.map((x) => x.l));
    const sum = logits.reduce((s, x) => s + Math.exp(x.l - max), 0);
    return logits
      .map((x) => ({ tag: x.tag, score: Math.exp(x.l - max) / sum }))
      .sort((a, b) => b.score - a.score)
      .slice(0, top)
      .filter((x) => x.score >= min);
  }
}
