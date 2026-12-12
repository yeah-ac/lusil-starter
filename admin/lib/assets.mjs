import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { downloadFaceModels, downloadMobileNet, faceModelsInstalled, mobileNetCached } from './models.mjs';

const MB = 1e6;

/**
 * Every optional download in one place: what it is, how big, what it's for,
 * whether it's on disk, and what to run once it arrives. Downloads run one at
 * a time; the client shows them in the setup dialog, Settings → Downloads and
 * wherever a feature needs one.
 *
 * `features` are ids the client uses to gate UI: people, faces, similar,
 * describe, ideas, places.
 */
export class Assets extends EventEmitter {
  constructor({ config, store, ai, clip, places }) {
    super();
    const mobileNetDir = join(config.localDir, 'models', 'mobilenet');
    this.defs = [
      {
        id: 'faces',
        label: 'Face recognition',
        size: 12.4 * MB,
        recommended: true,
        features: ['people', 'faces'],
        uses: ['People', 'Names on faces'],
        installed: () => faceModelsInstalled(config.modelsDir),
        run: (progress) => downloadFaceModels(config.modelsDir, progress),
        after: async () => {
          await ai.reload();
          ai.queueJob('scanFaces');
        },
      },
      {
        id: 'similarity',
        label: 'Photo similarity',
        size: 14 * MB,
        recommended: true,
        features: ['similar'],
        uses: ['Similar shots', 'Tags from similar photos'],
        installed: () => mobileNetCached(mobileNetDir),
        run: (progress) => downloadMobileNet(mobileNetDir, progress),
        after: async () => {
          await ai.reload();
          if (store.suggester.degenerate || store.suggester.ids.length < store.byId.size) ai.queueJob('buildContentIndex');
        },
      },
      {
        id: 'places',
        label: 'Place names',
        size: 3.4 * MB,
        recommended: true,
        features: ['places'],
        uses: ['Town and country tags'],
        available: Boolean(places.source),
        installed: () => places.installed,
        run: (progress) => places.download((loaded, total) => progress(total ? loaded / total : 0)),
        after: async () => {
          store.refreshContext();
          store.emit('change', { all: true });
        },
      },
      {
        id: 'clip',
        label: 'Image understanding',
        size: 156 * MB,
        recommended: false,
        features: ['describe', 'ideas'],
        uses: ['Search by description', 'Tags from the image'],
        installed: () => clip.installed,
        run: (progress) => clip.install(progress),
        after: async () => {
          clip.index();
        },
      },
    ].filter((d) => d.available !== false);
    this.state = new Map(this.defs.map((d) => [d.id, { state: 'idle', progress: 0, message: '' }]));
    this.queue = [];
    this.running = null;
  }

  status() {
    return this.defs.map((d) => {
      const s = this.state.get(d.id);
      const installed = d.installed();
      return {
        id: d.id,
        label: d.label,
        size: d.size,
        recommended: d.recommended,
        features: d.features,
        uses: d.uses,
        installed,
        // idle | queued | downloading | error (installed wins once the files are there)
        state: installed && s.state !== 'downloading' ? 'installed' : s.state,
        progress: s.progress,
        message: s.message,
      };
    });
  }

  emitStatus() {
    this.emit('status', this.status());
  }

  /** Queues downloads (ids not yet installed); returns the ids queued. */
  download(ids) {
    const queued = [];
    for (const id of ids) {
      const def = this.defs.find((d) => d.id === id);
      if (!def || def.installed() || this.queue.includes(id) || this.running === id) continue;
      this.queue.push(id);
      this.state.set(id, { state: 'queued', progress: 0, message: '' });
      queued.push(id);
    }
    this.emitStatus();
    this.next();
    return queued;
  }

  async next() {
    if (this.running || this.queue.length === 0) return;
    const id = this.queue.shift();
    const def = this.defs.find((d) => d.id === id);
    this.running = id;
    const s = { state: 'downloading', progress: 0, message: '' };
    this.state.set(id, s);
    this.emitStatus();
    let last = 0;
    const progress = (fraction) => {
      s.progress = Math.max(0, Math.min(1, fraction || 0));
      if (Date.now() - last > 250) {
        last = Date.now();
        this.emitStatus();
      }
    };
    try {
      await def.run(progress);
      this.state.set(id, { state: 'idle', progress: 1, message: '' });
      this.running = null;
      this.emitStatus();
      await def.after().catch((error) => this.emit('log', `${def.label}: ${error.message}`));
    } catch (error) {
      this.state.set(id, { state: 'error', progress: 0, message: error instanceof Error ? error.message : String(error) });
      this.running = null;
      this.emit('log', `${def.label} download failed: ${error.message}`);
    }
    this.emitStatus();
    this.next();
  }
}
