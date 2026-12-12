import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { faceModelsInstalled, mobileNetCached } from './models.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A pool of analysis workers (face detection + MobileNet embeddings). Tasks
 * only do the work they need: a re-index computes embeddings only, a face
 * scan only faces, a new photo both. Jobs can be cancelled. Models come from
 * the downloads manager (assets.mjs); without them a task skips that part.
 */
export class Ai extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.size = Math.max(1, Number(store.config.ai?.workers) || Math.min(4, cpus().length - 2));
    this.workers = [];
    this.queue = [];
    this.progress = { done: 0, total: 0 };
    this.job = null;
    this.jobs = [];
    this.jobQueue = [];
    this.started = false;
    this.message = '';
    this.startedAt = null;
  }

  get state() {
    if (!this.started) return 'stopped';
    if (this.workers.some((w) => w.ready)) return 'ready';
    return this.message ? 'error' : 'starting';
  }

  get mobileNetDir() {
    return join(this.store.config.localDir, 'models', 'mobilenet');
  }

  /** Which models are on disk. */
  get installed() {
    return { faces: faceModelsInstalled(this.store.config.modelsDir), similarity: mobileNetCached(this.mobileNetDir) };
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.message = '';
    while (this.workers.length < this.size) this.spawn();
    this.emitStatus();
  }

  /** Restarts the workers so they pick up newly downloaded models (queued work is kept). */
  async reload() {
    if (!this.started) return this.start();
    this.started = false;
    await Promise.all(this.workers.map((w) => new Promise((done) => {
      w.proc.once('exit', done);
      w.proc.kill();
    })));
    this.start();
  }

  spawn() {
    const worker = { proc: null, ready: false, task: null, stderr: '' };
    worker.proc = fork(join(here, 'ai-worker.mjs'), [], {
      env: {
        ...process.env,
        LUSIL_STUDIO_MODELS: this.store.config.modelsDir,
        LUSIL_STUDIO_MOBILENET: this.mobileNetDir,
        TF_CPP_MIN_LOG_LEVEL: '2',
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      execArgv: ['--no-deprecation'],
    });
    worker.proc.stderr.on('data', (c) => {
      worker.stderr = (worker.stderr + c).slice(-3000);
    });
    worker.proc.on('message', (m) => this.onMessage(worker, m));
    worker.proc.on('exit', (code) => {
      this.workers = this.workers.filter((w) => w !== worker);
      if (worker.task) this.queue.unshift(worker.task);
      if (code && this.started) {
        this.message = `An analysis worker stopped (exit ${code}). ${worker.stderr.split('\n').filter(Boolean).slice(-2).join(' ')}`;
        if (this.workers.length === 0) this.started = false;
      }
      this.emitStatus();
    });
    worker.proc.send({ type: 'init' });
    this.workers.push(worker);
  }

  stop() {
    this.started = false;
    for (const w of this.workers) w.proc.disconnect();
  }

  onMessage(worker, m) {
    if (m.type === 'status') {
      worker.ready = m.state === 'ready';
      this.emitStatus();
      this.pump();
      return;
    }
    if (m.type === 'result') this.store.setAnalysis(m.key, m.result);
    if (m.type === 'error' && m.key) {
      if (this.job) {
        this.job.failed = (this.job.failed || 0) + 1;
        this.job.lastError = m.message;
      } else this.emit('log', `Couldn’t analyse ${m.key}: ${m.message}`);
    }
    worker.task = null;
    this.progress.done += 1;
    if (this.queue.length === 0 && !this.busy) this.progress = { done: 0, total: 0 };
    this.emitStatus();
    this.pump();
  }

  get busy() {
    return this.workers.some((w) => w.task);
  }

  /**
   * Queues files for analysis.
   * @param keys small-file keys
   * @param needs { faces, embed } — defaults to whatever each photo is missing (both for new photos)
   */
  enqueue(keys, needs = null) {
    const queued = new Set([...this.queue, ...this.workers.map((w) => w.task)].filter(Boolean).map((t) => t.key));
    const installed = this.installed;
    const tasks = [];
    for (const key of keys) {
      const entry = this.store.byKey.get(key);
      if (!entry || queued.has(key)) continue;
      const faces = installed.faces && (needs ? needs.faces : !this.store.faceIndex.photos[key]);
      const embed = installed.similarity && (needs ? needs.embed : !this.store.suggester.has(entry.id));
      if (faces || embed) tasks.push({ key, id: entry.id, faces, embed });
    }
    if (tasks.length === 0) return 0;
    this.queue.push(...tasks);
    this.progress.total += tasks.length;
    if (!this.started) this.start();
    this.emitStatus();
    this.pump();
    return tasks.length;
  }

  pump() {
    for (const worker of this.workers) {
      if (!worker.ready || worker.task) continue;
      const task = this.queue.shift();
      if (!task) break;
      worker.task = task;
      worker.proc.send({ type: 'analyse', reqId: task.key, key: task.key, id: task.id, imagePath: this.store.absolute(task.key), faces: task.faces, embed: task.embed });
    }
  }

  /** Stops queued work (photos already being analysed finish). */
  cancel() {
    const dropped = this.queue.length;
    this.queue = [];
    this.progress = { done: 0, total: 0 };
    this.jobQueue = [];
    if (this.job) this.job.cancelled = true;
    this.emitStatus();
    return dropped;
  }

  snapshot() {
    const active = this.workers.filter((w) => w.task).length;
    return {
      state: this.state,
      message: this.message,
      faces: this.installed.faces,
      content: this.installed.similarity,
      workers: this.workers.length,
      queue: this.queue.length + active,
      progress: this.progress,
      job: this.job,
      jobs: this.jobs.slice(0, 5),
      files: this.store.fileTimes(),
      faceStats: this.store.faceStats(),
      indexSize: this.store.suggester.ids.length,
      indexBroken: this.store.suggester.degenerate,
      modelsInstalled: this.installed.faces,
      jobQueue: this.jobQueue,
    };
  }

  emitStatus() {
    this.emit('status', this.snapshot());
  }

  /** Runs a job now, or after the current one. */
  queueJob(action) {
    if (!this.job) return this.runJob(action);
    if (this.job.action !== action && !this.jobQueue.includes(action)) this.jobQueue.push(action);
    this.emitStatus();
    return null;
  }

  runJob(action) {
    const labels = {
      scanFaces: 'Scanning for faces',
      buildContentIndex: 'Re-indexing photos',
    };
    if (!labels[action]) throw new Error('Unknown job.');
    if (this.job) throw new Error('Another job is already running.');
    if (action === 'scanFaces' && !this.installed.faces) throw new Error('Face recognition isn’t downloaded.');
    if (action === 'buildContentIndex' && !this.installed.similarity) throw new Error('Photo similarity isn’t downloaded.');
    const job = { id: Date.now(), action, label: labels[action], state: 'running', log: [], startedAt: new Date().toISOString() };
    this.job = job;
    const finish = (state) => {
      job.state = state;
      job.finishedAt = new Date().toISOString();
      job.seconds = Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000);
      this.job = null;
      this.jobs.unshift(job);
      this.jobs = this.jobs.slice(0, 5);
      this.emitStatus();
      this.pump();
      const next = this.jobQueue.shift();
      if (next) setTimeout(() => this.runJob(next), 50);
    };
    this.emitStatus();

    // Re-index: embeddings only (every photo). Face scan: faces only (photos never scanned).
    const keys = this.store.photos.map((e) => e.smallFile);
    const needs = action === 'buildContentIndex' ? { faces: false, embed: true } : { faces: true, embed: false };
    const pending = action === 'scanFaces' ? keys.filter((k) => !this.store.faceIndex.photos[k]) : keys;
    // Embeddings are replaced as they arrive, so a cancelled re-index keeps the rest of the old index.
    job.total = this.enqueue(pending, needs);
    const timer = setInterval(() => {
      if (job.cancelled) {
        clearInterval(timer);
        finish('cancelled');
      } else if (this.queue.length === 0 && !this.busy) {
        clearInterval(timer);
        this.store.saveContentIndex.flush();
        finish('done');
      } else {
        job.done = this.progress.done;
        this.emitStatus();
      }
    }, 700);
    return job;
  }
}
