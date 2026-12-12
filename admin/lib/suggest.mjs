import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Non-person tag suggestions, computed live from the library:
 *   time    — tags on photos taken within ±6 h
 *   place   — tags on photos taken within 3 km (both need GPS)
 *   similar — tags on the 10 most visually similar tagged photos (MobileNet)
 * blended 1 : 2 : 1. Measured on this library: when a quarter of a shoot is
 * tagged, ~94% of the rest get a correct suggestion (precision ~83%), versus
 * ~4% for similarity alone at the old 0.6 threshold.
 */
export const SUGGEST_PARAMS = { timeWindow: 6 * 3600e3, placeKm: 3, k: 10, weights: { similar: 1, time: 2, place: 1 }, threshold: 0.3, max: 6 };

function normalise(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}

function dot(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

function km(a, b) {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export class Suggester {
  /** @param indexPath content-index.json ({ id, tags, embedding }[]), or null */
  constructor(indexPath, params = SUGGEST_PARAMS) {
    this.params = params;
    this.path = indexPath && indexPath.endsWith('.json') ? indexPath : indexPath ? join(indexPath, 'content-index.json') : null;
    this.reset();
    if (this.path) this.load();
  }

  reset() {
    this.ids = [];
    this.index = new Map();
    this.vectors = [];
    this.capacity = 0;
    this.matrix = new Float32Array(0);
  }

  load() {
    this.reset();
    if (!this.path || !existsSync(this.path)) return;
    try {
      for (const entry of JSON.parse(readFileSync(this.path, 'utf-8'))) {
        if (entry.embedding) this.addEmbedding(entry.id, entry.embedding);
      }
    } catch {}
  }

  has(id) {
    return this.index.has(id);
  }

  /**
   * Embeddings built before the MobileNet input fix are all ~0.99 alike, which
   * makes "similar" meaningless. Checks a sample of random pairs.
   */
  get degenerate() {
    if (this._degenerate !== undefined && this._checkedAt === this.ids.length) return this._degenerate;
    const n = this.ids.length;
    if (n < 20) return (this._degenerate = false);
    const sims = [];
    for (let i = 0; i < 60; i++) {
      const a = this.ids[(i * 7919) % n];
      const b = this.ids[(i * 104729 + 13) % n];
      if (a !== b) sims.push(this.sim(a, b));
    }
    sims.sort((x, y) => x - y);
    this._checkedAt = n;
    return (this._degenerate = sims[sims.length >> 1] > 0.97);
  }

  grow(min) {
    const capacity = Math.max(min, Math.ceil(this.capacity * 1.5), 64);
    const next = new Float32Array(capacity * capacity).fill(NaN);
    for (let i = 0; i < this.ids.length; i++) {
      next.set(this.matrix.subarray(i * this.capacity, i * this.capacity + this.ids.length), i * capacity);
    }
    this.matrix = next;
    this.capacity = capacity;
  }

  addEmbedding(id, embedding) {
    let i = this.index.get(id);
    if (i === undefined) {
      i = this.ids.length;
      if (i + 1 > this.capacity) this.grow(i + 1);
      this.ids.push(id);
      this.index.set(id, i);
    }
    this.vectors[i] = normalise(embedding);
    for (let j = 0; j < this.capacity; j++) {
      this.matrix[i * this.capacity + j] = NaN;
      this.matrix[j * this.capacity + i] = NaN;
    }
  }

  /** Cosine similarity (vectors are normalised), cached in a dense matrix. */
  sim(a, b) {
    const i = this.index.get(a);
    const j = this.index.get(b);
    if (i === undefined || j === undefined) return null;
    const cell = i * this.capacity + j;
    let value = this.matrix[cell];
    if (Number.isNaN(value)) {
      value = dot(this.vectors[i], this.vectors[j]);
      this.matrix[cell] = value;
      this.matrix[j * this.capacity + i] = value;
    }
    return value;
  }

  /** Index the pool (photos whose tags may be borrowed). */
  prepare(pool) {
    const tagged = pool.filter((p) => p.tags.length);
    return {
      tagged,
      timed: tagged.filter((p) => p.t != null).sort((a, b) => a.t - b.t),
      located: tagged.filter((p) => p.lat != null),
    };
  }

  /** Suggestions for one photo: [{ tag, score, reasons }] */
  suggestOne(p, ctx) {
    const { timeWindow, placeKm, k, weights, threshold, max } = this.params;
    const parts = { similar: new Map(), time: new Map(), place: new Map() };

    if (this.index.has(p.id) && !this.degenerate) {
      // Keep the k best without sorting the whole pool.
      const top = [];
      for (const q of ctx.tagged) {
        if (q.id === p.id) continue;
        const s = this.sim(p.id, q.id);
        if (s == null || (top.length === k && s <= top[k - 1].s)) continue;
        let i = top.length < k ? top.length : k - 1;
        while (i > 0 && top[i - 1].s < s) {
          if (i < k) top[i] = top[i - 1];
          i--;
        }
        top[i] = { q, s };
        if (top.length > k) top.length = k;
      }
      const total = top.reduce((sum, n) => sum + n.s, 0);
      for (const { q, s } of top) for (const tag of q.tags) parts.similar.set(tag, (parts.similar.get(tag) || 0) + s / total);
    }

    if (p.t != null) {
      let lo = 0;
      let hi = ctx.timed.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ctx.timed[mid].t < p.t - timeWindow) lo = mid + 1;
        else hi = mid;
      }
      const near = [];
      for (let i = lo; i < ctx.timed.length && ctx.timed[i].t <= p.t + timeWindow; i++) {
        if (ctx.timed[i].id !== p.id) near.push(ctx.timed[i]);
      }
      for (const q of near) for (const tag of q.tags) parts.time.set(tag, (parts.time.get(tag) || 0) + 1 / near.length);
    }

    if (p.lat != null) {
      const near = ctx.located.filter((q) => q.id !== p.id && km(p, q) <= placeKm);
      for (const q of near) for (const tag of q.tags) parts.place.set(tag, (parts.place.get(tag) || 0) + 1 / near.length);
    }

    const total = weights.similar + weights.time + weights.place;
    const scores = new Map();
    for (const [kind, map] of Object.entries(parts)) {
      for (const [tag, s] of map) {
        const entry = scores.get(tag) || { tag, score: 0, reasons: [] };
        entry.score += (s * weights[kind]) / total;
        if (s >= 0.2) entry.reasons.push(kind);
        scores.set(tag, entry);
      }
    }
    const have = new Set(p.tags);
    return [...scores.values()]
      .filter((s) => s.score >= threshold && !have.has(s.tag))
      .sort((a, b) => b.score - a.score)
      .slice(0, max)
      .map((s) => ({ tag: s.tag, score: Math.round(s.score * 100) / 100, reasons: s.reasons }));
  }

  /** @returns Map id -> suggestions, for every photo in `photos` */
  compute(photos) {
    const ctx = this.prepare(photos);
    const out = new Map();
    for (const p of photos) {
      const list = this.suggestOne(p, ctx);
      if (list.length) out.set(p.id, list);
    }
    return out;
  }

  /**
   * Bursts and near-duplicates: photos in the same album taken within
   * `seconds` of each other that look at least `threshold` alike.
   * @param photos [{ id, key, album, t }]
   * @returns [[key, ...], ...] groups of 2+, newest first
   */
  bursts(photos, { seconds = 120, threshold = 0.85 } = {}) {
    if (this.degenerate) return [];
    const timed = photos.filter((p) => p.t != null && this.index.has(p.id)).sort((a, b) => a.t - b.t);
    const parent = new Map(timed.map((p) => [p.key, p.key]));
    const find = (k) => {
      while (parent.get(k) !== k) k = parent.get(k);
      return k;
    };
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length && timed[j].t - timed[i].t <= seconds * 1000; j++) {
        if (timed[i].album !== timed[j].album) continue;
        if (this.sim(timed[i].id, timed[j].id) >= threshold) parent.set(find(timed[j].key), find(timed[i].key));
      }
    }
    const groups = new Map();
    for (const p of timed) {
      const root = find(p.key);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(p);
    }
    return [...groups.values()]
      .filter((g) => g.length > 1)
      .sort((a, b) => b[0].t - a[0].t)
      .map((g) => g.map((p) => p.key));
  }
}
