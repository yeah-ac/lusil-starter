import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { debounce, readJson, writeJsonAtomic, IMAGE_EXTENSIONS } from './files.mjs';
import { readGitState } from './git.mjs';
import { Suggester } from './suggest.mjs';
import { buildProfiles, clusterFaces, describeFaces, iou, labelFaces } from './faces.mjs';
import { buildCandidates, embedCandidates, ideasFor } from './ideas.mjs';

/**
 * Fields the admin edits. They are stored in photo-overrides.json, which the
 * build spreads over the values read from the file. `hidden` keeps a photo off
 * the site (the build skips it); the date fields fix wrong or missing dates.
 */
export const EDITABLE = ['Keywords', 'ImageDescription', 'latitude', 'longitude', 'hidden', 'CreateDate', 'date', 'time'];

export function defaultFormatDate(d, locale = 'en-GB') {
  return {
    date: d ? d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' }) : '',
    time: d ? d.toLocaleTimeString(locale) : '',
  };
}

let exifrPromise;
function loadExifr() {
  exifrPromise ??= import('exifr/dist/full.esm.mjs').then((m) => m.default || m);
  return exifrPromise;
}

function toKeywords(value) {
  if (Array.isArray(value)) return value.map(String);
  return value ? [String(value)] : [];
}

/** The editable values embedded in the image file itself, read the same way the pipeline (images.mjs) does. */
export async function readEmbedded(filePath, formatDate = defaultFormatDate) {
  const exifr = await loadExifr();
  const buffer = await readFile(filePath);
  const parse = await exifr.parse(buffer, { iptc: true }).catch(() => null);
  const gps = await exifr.gps(buffer).catch(() => null);
  const date = parse?.CreateDate ?? parse?.DateTimeOriginal;
  const d = date && Number.isFinite(+new Date(date)) ? new Date(date) : null;
  return {
    Keywords: toKeywords(parse?.Keywords),
    ImageDescription: parse?.ImageDescription ?? '',
    latitude: gps?.latitude ?? '',
    longitude: gps?.longitude ?? '',
    hidden: false,
    CreateDate: d?.toISOString() ?? '',
    ...formatDate(d),
  };
}

export function pickEditable(entry) {
  return {
    Keywords: toKeywords(entry.Keywords),
    ImageDescription: entry.ImageDescription ?? '',
    latitude: entry.latitude ?? '',
    longitude: entry.longitude ?? '',
    hidden: Boolean(entry.hidden),
    CreateDate: entry.CreateDate ?? '',
    date: entry.date ?? '',
    time: entry.time ?? '',
  };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const same = (a, b) => stableStringify(a) === stableStringify(b);

function byDateDesc(a, b) {
  if (!a.CreateDate && !b.CreateDate) return 0;
  if (!a.CreateDate) return 1;
  if (!b.CreateDate) return -1;
  return new Date(b.CreateDate).getTime() - new Date(a.CreateDate).getTime();
}

function unique(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const lower = item.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(item);
    }
  }
  return out;
}

function roundCoord(value) {
  return Math.round(Number(value) * 1e6) / 1e6;
}

function nextValues(current, op, ctx = {}) {
  const lower = (list) => new Set(list.map((t) => t.toLowerCase()));
  switch (op.type) {
    case 'addTags': {
      const Keywords = unique([...current.Keywords, ...op.tags]);
      return Keywords.length === current.Keywords.length ? null : { Keywords };
    }
    case 'removeTags': {
      const drop = lower(op.tags);
      const Keywords = current.Keywords.filter((t) => !drop.has(t.toLowerCase()));
      return Keywords.length === current.Keywords.length ? null : { Keywords };
    }
    case 'setTags': {
      const Keywords = unique(op.tags);
      return same(Keywords, current.Keywords) ? null : { Keywords };
    }
    case 'replaceTag': {
      const from = op.from.toLowerCase();
      if (!current.Keywords.some((t) => t.toLowerCase() === from)) return null;
      return { Keywords: unique(current.Keywords.map((t) => (t.toLowerCase() === from ? op.to : t))) };
    }
    case 'setDescription': {
      const ImageDescription = String(op.value ?? '').trim();
      return ImageDescription === current.ImageDescription ? null : { ImageDescription };
    }
    case 'setLocation': {
      const latitude = roundCoord(op.lat);
      const longitude = roundCoord(op.lng);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('Invalid coordinates.');
      if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error('Coordinates out of range.');
      return latitude === current.latitude && longitude === current.longitude ? null : { latitude, longitude };
    }
    case 'clearLocation':
      return current.latitude === '' && current.longitude === '' ? null : { latitude: '', longitude: '' };
    case 'setHidden':
      return Boolean(op.value) === current.hidden ? null : { hidden: Boolean(op.value) };
    case 'setDate':
    case 'shiftTime': {
      let d;
      if (op.type === 'setDate') d = new Date(op.iso);
      else if (current.CreateDate) d = new Date(new Date(current.CreateDate).getTime() + Number(op.minutes) * 60000);
      else return null;
      if (Number.isNaN(d.getTime())) throw new Error('Invalid date.');
      const CreateDate = d.toISOString();
      return CreateDate === current.CreateDate ? null : { CreateDate, ...(ctx.formatDate || defaultFormatDate)(d) };
    }
    default:
      throw new Error(`Unknown edit: ${op.type}`);
  }
}

export class Store extends EventEmitter {
  /** @param config result of loadConfig() */
  constructor(config) {
    super();
    this.config = config;
    this.root = config.root;
    this.adapter = config.adapter;
    this.paths = config.data;
    this.hiddenPath = join(config.localDir, 'hidden-photos.json');
    this.formatDate = config.adapter.formatDate || ((d) => defaultFormatDate(d, config.locale));
    this.embedded = new Map();
    this.git = { available: false, tracked: new Set(), changed: new Map(), headOverrides: {} };
    this.flushPhotos = debounce(() => this.writePhotos(), 1200);
    this.suggester = new Suggester(this.paths.contentIndex);
    // Embeddings arrive from several workers; the store is the only writer of the index file.
    this.saveContentIndex = debounce(() => {
      const tags = this.tagsById();
      const entries = this.suggester.ids.map((id, i) => ({ id, tags: tags[id] || [], embedding: Array.from(this.suggester.vectors[i], (v) => +v.toFixed(5)) }));
      writeJsonAtomic(this.paths.contentIndex, entries, { pretty: false });
    }, 5000);
    this.context = new Map();
    this.faceInfo = new Map();
    this.saveFaceIndex = debounce(() => writeJsonAtomic(this.paths.faceIndex, this.faceIndex, { pretty: false }), 2000);
    this.loadFaces();
    this.load();
  }

  // --- Loading & saving -----------------------------------------------------

  load() {
    this.studio = { albums: {}, flags: {}, ratings: {}, presets: [], people: {}, ...readJson(this.paths.studio, {}) };
    this.studio.people ??= {};
    this.studio.site ??= {};
    // photos.json mirrors the build output (visible photos only); hidden ones are kept locally.
    const visible = readJson(this.paths.photos, []);
    const seen = new Set(visible.map((e) => e.smallFile));
    this.photos = [...visible, ...readJson(this.hiddenPath, []).filter((e) => !seen.has(e.smallFile))];
    for (const e of this.photos) if (e.hidden === false) delete e.hidden;
    this.photos.sort(byDateDesc);
    this.overrides = readJson(this.paths.overrides, {});
    this.taxonomy = readJson(this.paths.taxonomy, { tags: [] });
    if (!Array.isArray(this.taxonomy.tags)) this.taxonomy.tags = [];
    this.suggestions = readJson(this.paths.suggestions, {});
    this.reindex();
  }

  reindex() {
    this.byKey = new Map();
    this.byId = new Map();
    for (const entry of this.photos) {
      this.byKey.set(entry.smallFile, entry);
      if (!this.byId.has(entry.id)) this.byId.set(entry.id, []);
      this.byId.get(entry.id).push(entry);
    }
  }

  writePhotos() {
    writeJsonAtomic(this.paths.photos, this.photos.filter((e) => !e.hidden));
    const hidden = this.photos.filter((e) => e.hidden);
    if (hidden.length || existsSync(this.hiddenPath)) writeJsonAtomic(this.hiddenPath, hidden);
  }

  saveOverrides() {
    writeJsonAtomic(this.paths.overrides, this.overrides);
  }

  saveTaxonomy() {
    writeJsonAtomic(this.paths.taxonomy, this.taxonomy);
  }

  saveSuggestions() {
    writeJsonAtomic(this.paths.suggestions, this.suggestions);
  }

  saveStudio() {
    writeJsonAtomic(this.paths.studio, this.studio);
  }

  /** Path relative to the project root, as git sees it. */
  gitPath(abs) {
    return relative(this.root, abs).split('\\').join('/');
  }

  relFor(entry) {
    return this.adapter.rel(entry.smallFile);
  }

  async refreshGit() {
    const watched = [this.gitPath(this.config.publicDir), ...Object.values(this.paths).map((p) => this.gitPath(p))];
    watched.overrides = this.gitPath(this.paths.overrides);
    watched.taxonomy = this.gitPath(this.paths.taxonomy);
    if (this.config.objectStorage) {
      watched.catalog = this.config.objectStorage.catalog;
      watched.push(watched.catalog);
    }
    this.git = await readGitState(this.root, watched);
    this.emit('change', { all: true });
  }

  // --- Lookups ----------------------------------------------------------------

  idsFor(keys) {
    const ids = [];
    const seen = new Set();
    for (const key of keys) {
      const entry = this.byKey.get(key);
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id);
        ids.push(entry.id);
      }
    }
    return ids;
  }

  keysForIds(ids) {
    return ids.flatMap((id) => (this.byId.get(id) || []).map((entry) => entry.smallFile));
  }

  absolute(publicPath) {
    return join(this.config.publicDir, publicPath.replace(/^\/+/, ''));
  }

  async ensureEmbedded(ids) {
    const missing = ids.flatMap((id) => this.byId.get(id) || []).filter((e) => !this.embedded.has(e.smallFile));
    const CONCURRENCY = 16;
    for (let i = 0; i < missing.length; i += CONCURRENCY) {
      await Promise.all(missing.slice(i, i + CONCURRENCY).map(async (entry) => {
        try {
          this.embedded.set(entry.smallFile, await readEmbedded(this.absolute(entry.smallFile), this.formatDate));
        } catch {
          // Unreadable file: treat the current values as embedded so edits still work.
          this.embedded.set(entry.smallFile, pickEditable(entry));
        }
      }));
    }
  }

  get people() {
    return Array.isArray(this.taxonomy.people) ? this.taxonomy.people : this.config.people || [];
  }

  tagCounts() {
    const counts = new Map();
    for (const [, entries] of this.byId) {
      for (const tag of new Set(toKeywords(entries[0].Keywords))) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return counts;
  }

  canonicalTag(raw) {
    const tag = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!tag) return '';
    const lower = tag.toLowerCase();
    const known = this.taxonomy.tags.find((t) => t.toLowerCase() === lower)
      || [...this.tagCounts().keys()].find((t) => t.toLowerCase() === lower);
    return known || tag;
  }

  addToTaxonomy(tags) {
    let changed = false;
    const known = new Set(this.taxonomy.tags.map((t) => t.toLowerCase()));
    for (const tag of tags) {
      if (!known.has(tag.toLowerCase())) {
        this.taxonomy.tags.push(tag);
        known.add(tag.toLowerCase());
        changed = true;
      }
    }
    if (changed) this.taxonomy.tags.sort(); // the site build (images.mjs) uses the default sort too
    return changed;
  }

  // --- Status -------------------------------------------------------------------

  statusFor(entry) {
    if (!this.git.available) return 'published';
    if (this.config.objectStorage) {
      const published = this.git.published?.get(entry.smallFile);
      const excluded = entry.hidden || this.studio.flags[entry.smallFile] === 'reject';
      if (excluded) return published ? 'modified' : 'published';
      if (!published) return 'new';
      const current = this.config.showLocations === false ? { ...entry, latitude: '', longitude: '' } : entry;
      return same(current, published) ? 'published' : 'modified';
    }
    // Excluded derivatives must never enter the Git publication queue.
    if (entry.hidden || this.studio.flags[entry.smallFile] === 'reject') return 'excluded';
    const small = this.gitPath(this.absolute(entry.smallFile));
    if (!this.git.tracked.has(small)) return 'new';
    if (!same(this.overrides[entry.id] ?? null, this.git.headOverrides[entry.id] ?? null)) return 'modified';
    if (this.git.changed.has(small) || this.git.changed.has(this.gitPath(this.absolute(entry.file)))) return 'modified';
    return 'published';
  }

  // --- Faces --------------------------------------------------------------------------

  loadFaces() {
    const index = readJson(this.paths.faceIndex, null);
    this.faceIndex = index && index.version === 1 ? index : { version: 1, photos: {} };
    this.faceLabels = readJson(this.paths.faceLabels, {});
  }

  saveFaceLabels() {
    writeJsonAtomic(this.paths.faceLabels, this.faceLabels);
  }

  /** Re-runs face matching for the whole library; returns keys whose faces changed. */
  refreshFaces() {
    const people = new Set(this.people.map((p) => p.toLowerCase()));
    const items = [];
    for (const entry of this.photos) {
      const scan = this.faceIndex.photos[entry.smallFile];
      if (!scan) continue;
      const labels = (this.faceLabels[entry.smallFile] || []).map((l) => ({
        ...l,
        person: l.person ? l.person.toLowerCase() : undefined,
        not: l.not ? l.not.map((p) => p.toLowerCase()) : undefined,
      }));
      items.push({
        key: entry.smallFile,
        people: toKeywords(entry.Keywords).map((t) => t.toLowerCase()).filter((t) => people.has(t)),
        faces: labelFaces(scan.faces, labels),
      });
    }
    const profiles = buildProfiles(items);
    this.faceItems = items;
    const next = new Map(items.map((item) => [item.key, describeFaces(item, profiles)]));
    const changed = [];
    for (const key of new Set([...next.keys(), ...this.faceInfo.keys()])) {
      if (JSON.stringify(next.get(key) || null) !== JSON.stringify(this.faceInfo.get(key) || null)) changed.push(key);
    }
    this.faceInfo = next;
    this.profileCount = new Set(profiles.map((p) => p.person)).size;
    return changed;
  }

  /** Stores a location as an override even when it equals what the entry shows (used after GPS is stripped from files). */
  async pinLocation(key, { lat, lng }) {
    const entry = this.byKey.get(key);
    if (!entry) return;
    await this.ensureEmbedded([entry.id]);
    this.setEditable(entry.id, { latitude: Math.round(lat * 1e6) / 1e6, longitude: Math.round(lng * 1e6) / 1e6 });
    this.saveOverrides();
    this.flushPhotos();
    this.emit('change', { keys: this.keysForIds([entry.id]) });
  }

  /** City and country for photos with GPS, from the offline GeoNames copy. */
  placeSuggestions(entry) {
    if (!this.places?.installed || entry.latitude === '' || entry.latitude == null) return [];
    const hit = this.places.lookup(Number(entry.latitude), Number(entry.longitude));
    if (!hit) return [];
    const lower = this.tagStyle() === 'lower';
    const style = (t) => (lower ? t.toLowerCase() : t);
    return [
      { tag: style(hit.city), score: 0.9, reasons: ['placename'] },
      { tag: style(hit.country), score: 0.85, reasons: ['placename'] },
    ];
  }

  /** "lower" when most existing tags are lower-case (so suggested place names match). */
  tagStyle() {
    if (this.config.places?.case) return this.config.places.case;
    const tags = this.taxonomy.tags;
    return tags.filter((t) => t === t.toLowerCase()).length >= tags.length / 2 ? 'lower' : 'title';
  }

  /**
   * Image-only tag ideas (CLIP) for every indexed photo, mapped onto existing
   * tags or written in the user's naming style. Returns ids that changed.
   */
  async refreshClip() {
    if (!this.clip || this.clip.state !== 'ready' || this.clip.vectors.size === 0) return [];
    const tags = [...new Set([...this.taxonomy.tags, ...this.tagCounts().keys()])].sort();
    const signature = tags.join('\u0000') + this.people.join('\u0000');
    if (this.ideaCandidates?.signature !== signature) {
      const { candidates } = buildCandidates(tags, this.people);
      await embedCandidates(candidates, (texts) => this.clip.embedTexts(texts));
      this.ideaCandidates = { signature, candidates };
    }
    const next = new Map();
    for (const [id, vector] of this.clip.vectors) {
      if (!this.byId.has(id)) continue;
      const list = ideasFor(vector, this.ideaCandidates.candidates, this.config.ideas || undefined);
      if (list.length) next.set(id, list);
    }
    const prev = this.imageIdeas || new Map();
    const changed = [...new Set([...next.keys(), ...prev.keys()])].filter((id) => JSON.stringify(next.get(id)) !== JSON.stringify(prev.get(id)));
    this.imageIdeas = next;
    return changed;
  }

  imageIdeasFor(entry) {
    const s = this.suggestions[entry.id];
    const have = new Set(toKeywords(entry.Keywords).map((t) => t.toLowerCase()));
    const dismissed = new Set((s?.dismissed || []).map((t) => t.toLowerCase()));
    return (this.imageIdeas?.get(entry.id) || []).filter((i) => !have.has(i.tag.toLowerCase()) && !dismissed.has(i.tag.toLowerCase()));
  }

  /** Bursts / near-duplicates (same album, within 2 minutes, very similar). */
  bursts() {
    const photos = [...this.byId.entries()].map(([id, list]) => ({
      id,
      key: list[0].smallFile,
      album: id.split('/')[0],
      t: list[0].CreateDate ? new Date(list[0].CreateDate).getTime() : null,
    }));
    return this.suggester.bursts(photos);
  }

  /** People view: every person's named and suggested faces, plus groups of unnamed faces. */
  peopleOverview() {
    const people = new Map(this.people.map((p) => [p.toLowerCase(), { name: p, named: [], suggested: [], photos: 0 }]));
    const unnamed = [];
    for (const item of this.faceItems || []) {
      const described = this.faceInfo.get(item.key) || [];
      described.forEach((face, i) => {
        if (face.state === 'named' || face.state === 'suggested') {
          const lower = face.person.toLowerCase();
          if (!people.has(lower)) people.set(lower, { name: this.canonicalTag(face.person), named: [], suggested: [], photos: 0 });
          const entry = { key: item.key, box: face.box, d: face.d, confidence: face.confidence };
          people.get(lower)[face.state === 'named' ? 'named' : 'suggested'].push(entry);
        } else if (face.state === 'unknown') {
          unnamed.push({ key: item.key, box: face.box, descriptor: item.faces[i].descriptor });
        }
      });
    }
    for (const [lower, p] of people) {
      p.photos = this.idsWithTag(lower).length;
      p.suggested.sort((a, b) => a.d - b.d);
      const cover = this.studio.people[lower]?.cover;
      p.cover = cover && p.named.some((f) => f.key === cover.key && iou(f.box, cover.box) >= 0.4) ? cover : p.named[0] || null;
      p.coverChosen = Boolean(cover && p.cover === cover);
    }
    return {
      people: [...people.values()].sort((a, b) => b.photos - a.photos || a.name.localeCompare(b.name)),
      groups: clusterFaces(unnamed),
      unnamed: unnamed.length,
    };
  }

  facesFor(key) {
    return (this.faceInfo.get(key) || [])
      .filter((f) => f.state !== 'small')
      .map((f) => ({ ...f, person: f.person ? this.canonicalTag(f.person) : undefined }));
  }

  /** Stores the worker's scan of one file. */
  setAnalysis(key, { faces, embedding }) {
    const entry = this.byKey.get(key);
    if (!entry) return;
    if (faces) {
      let mtime = null;
      try {
        mtime = statSync(this.absolute(key)).mtimeMs;
      } catch {}
      this.faceIndex.photos[key] = { id: entry.id, mtime, faces };
      this.saveFaceIndex();
    }
    if (embedding) {
      this.suggester.addEmbedding(entry.id, embedding);
      this.saveContentIndex();
    }
    this.emit('change', { keys: [key], faces: true });
  }

  /** Name, reject, ignore or clear one detected face. */
  async labelFace(key, box, action, personRaw) {
    const entry = this.byKey.get(key);
    if (!entry) throw new Error('Photo not found.');
    const current = this.faceLabels[key] || [];
    const existing = current.find((l) => iou(l.box, box) >= 0.4);
    const labels = current.filter((l) => l !== existing);
    const undo = { faceLabels: { [key]: current.length ? structuredClone(current) : null }, edits: {} };
    const person = personRaw ? this.canonicalTag(personRaw) : '';

    if (action === 'name') {
      if (!person) throw new Error('A name is required.');
      labels.push({ box, person });
      await this.ensureEmbedded([entry.id]);
      const next = nextValues(pickEditable(entry), { type: 'addTags', tags: [person] });
      if (next) this.change(entry.id, next, undo.edits);
      if (!this.people.some((p) => p.toLowerCase() === person.toLowerCase())) {
        undo.taxonomy = structuredClone(this.taxonomy);
        this.taxonomy.people = [...this.people, person].sort();
      }
      if (this.addToTaxonomy([person]) || undo.taxonomy) this.saveTaxonomy();
    } else if (action === 'reject') {
      labels.push({ box, not: unique([...(existing?.not || []), person]) });
    } else if (action === 'ignore') {
      labels.push({ box, ignore: true });
    } else if (action !== 'clear') {
      throw new Error('Unknown face action.');
    }

    if (labels.length) this.faceLabels[key] = labels;
    else delete this.faceLabels[key];
    this.saveFaceLabels();
    if (Object.keys(undo.edits).length) {
      this.saveOverrides();
      this.flushPhotos();
    }
    this.emit('change', { keys: this.keysForIds([entry.id]), faces: true, taxonomy: true });
    return { changed: 1, undo };
  }

  /** Applies fn to every stored face label; records changed keys for undo. */
  rewriteLabels(fn, undo) {
    undo.faceLabels ??= {};
    for (const [key, labels] of Object.entries(this.faceLabels)) {
      const next = labels.map(fn).filter(Boolean);
      if (JSON.stringify(next) !== JSON.stringify(labels)) {
        undo.faceLabels[key] = structuredClone(labels);
        if (next.length) this.faceLabels[key] = next;
        else delete this.faceLabels[key];
      }
    }
    this.saveFaceLabels();
  }

  /** Recomputes live tag suggestions; returns the ids whose suggestions changed. */
  refreshContext() {
    const people = new Set(this.people.map((p) => p.toLowerCase()));
    const photos = [...this.byId.entries()].map(([id, list]) => {
      const e = list[0];
      const lat = e.latitude === '' || e.latitude == null ? null : Number(e.latitude);
      const lng = e.longitude === '' || e.longitude == null ? null : Number(e.longitude);
      return {
        id,
        t: e.CreateDate ? new Date(e.CreateDate).getTime() : null,
        lat: Number.isFinite(lat) ? lat : null,
        lng: Number.isFinite(lng) ? lng : null,
        tags: toKeywords(e.Keywords).map((t) => t.toLowerCase()).filter((t) => !people.has(t)),
      };
    });
    const next = this.suggester.compute(photos);
    const changed = [];
    for (const id of new Set([...next.keys(), ...this.context.keys()])) {
      if (JSON.stringify(next.get(id) || null) !== JSON.stringify(this.context.get(id) || null)) changed.push(id);
    }
    this.context = next;
    return changed;
  }

  pendingSuggestions(entry) {
    // Only per-tag dismissals hide suggestions. An old whole-photo "rejected" status
    // (from the CLI or earlier admin) applied to auto-tag output that is no longer used.
    const s = this.suggestions[entry.id];
    const have = new Set(toKeywords(entry.Keywords).map((t) => t.toLowerCase()));
    const dismissed = new Set((s?.dismissed || []).map((t) => t.toLowerCase()));
    const keep = (item) => !have.has(item.tag.toLowerCase()) && !dismissed.has(item.tag.toLowerCase());
    // Live face matches; the old stored auto-tag face lists are ignored.
    const face = this.facesFor(entry.smallFile)
      .filter((f) => f.state === 'suggested')
      .map((f) => ({ tag: f.person, distance: f.d, confidence: f.confidence, box: f.box }))
      .filter(keep);
    // Tag suggestions merged by tag: same day / nearby / similar, and the place name from GPS.
    // Image-only ideas (CLIP) are kept separate: see imageIdeasFor().
    const merged = new Map();
    const add = (item) => {
      const lower = item.tag.toLowerCase();
      const existing = merged.get(lower);
      if (existing) {
        existing.score = Math.max(existing.score, item.score);
        existing.reasons = [...new Set([...existing.reasons, ...item.reasons])];
      } else merged.set(lower, { ...item, tag: this.canonicalTag(item.tag) });
    };
    for (const item of this.context.get(entry.id) || []) add(item);
    for (const item of this.placeSuggestions(entry)) add(item);
    const content = [...merged.values()].filter(keep).sort((a, b) => b.score - a.score).slice(0, 8);
    if (face.length === 0 && content.length === 0) return null;
    return { face, content };
  }

  summarize(entry) {
    const lat = entry.latitude === '' || entry.latitude == null ? null : Number(entry.latitude);
    const lng = entry.longitude === '' || entry.longitude == null ? null : Number(entry.longitude);
    const ov = this.overrides[entry.id] || {};
    return {
      key: entry.smallFile,
      id: entry.id,
      slug: entry.slug,
      album: entry.id.split('/')[0],
      name: basename(entry.smallFile),
      thumb: `/thumb${entry.smallFile}`,
      small: `/media${entry.smallFile}`,
      full: `/media${entry.file}`,
      width: entry.ExifImageWidth || null,
      height: entry.ExifImageHeight || null,
      date: entry.date || '',
      time: entry.time || '',
      createdAt: entry.CreateDate || '',
      camera: [entry.Make, entry.Model].filter(Boolean).join(' '),
      iso: entry.ISO || null,
      fNumber: entry.FNumber || null,
      exposure: entry.ExposureTime || null,
      focal: entry.FocalLength || null,
      colors: entry.colors || [],
      keywords: toKeywords(entry.Keywords),
      description: entry.ImageDescription || '',
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      status: this.statusFor(entry),
      overridden: EDITABLE.filter((f) => f in ov),
      suggestions: this.pendingSuggestions(entry),
      ideas: this.imageIdeasFor(entry),
      analysed: Boolean(this.faceIndex.photos[entry.smallFile]) && this.suggester.has(entry.id),
      faceScanned: Boolean(this.faceIndex.photos[entry.smallFile]),
      indexed: this.suggester.has(entry.id),
      faces: this.facesFor(entry.smallFile),
      conflict: (this.byId.get(entry.id) || []).length > 1,
      hidden: Boolean(entry.hidden),
      flag: this.studio.flags[entry.smallFile] || null,
      rating: this.studio.ratings[entry.smallFile] || 0,
    };
  }

  albums() {
    const map = new Map();
    for (const entry of this.photos) {
      const album = entry.id.split('/')[0];
      if (!map.has(album)) map.set(album, { id: album, title: this.studio.albums[album]?.title || '', notes: this.studio.albums[album]?.notes || '', count: 0, unpublished: 0, from: null, to: null, cover: `/thumb${entry.smallFile}` });
      const a = map.get(album);
      a.count += 1;
      if (this.statusFor(entry) !== 'published') a.unpublished += 1;
      if (entry.CreateDate) {
        if (!a.from || entry.CreateDate < a.from) a.from = entry.CreateDate;
        if (!a.to || entry.CreateDate > a.to) a.to = entry.CreateDate;
      }
    }
    for (const name of this.originalAlbums()) {
      if (!map.has(name)) map.set(name, { id: name, title: this.studio.albums[name]?.title || '', notes: this.studio.albums[name]?.notes || '', count: 0, unpublished: 0, from: null, to: null, cover: null });
    }
    return [...map.values()].sort((a, b) => {
      const na = Number(a.id);
      const nb = Number(b.id);
      if (Number.isFinite(na) && Number.isFinite(nb)) return nb - na;
      return a.id.localeCompare(b.id);
    });
  }

  originalAlbums() {
    const dir = this.config.originalsDir;
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  }

  nextAlbum() {
    if (this.config.albums?.naming === 'month') {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    const numbers = [...this.albums().map((a) => a.id)].map(Number).filter(Number.isInteger);
    return String(numbers.length ? Math.max(...numbers) + 1 : 1);
  }

  /** Originals with no resized copy, and resized copies with no metadata entry. */
  problems() {
    const unprocessed = [];
    const missingMetadata = [];
    const originalDir = this.config.originalsDir;
    for (const album of this.originalAlbums()) {
      for (const name of readdirSync(join(originalDir, album))) {
        if (name.startsWith('.') || !IMAGE_EXTENSIONS.includes(name.slice(name.lastIndexOf('.')).toLowerCase())) continue;
        const rel = `${album}/${name}`;
        if (!existsSync(this.adapter.previewPath(rel))) unprocessed.push(rel);
        else if (!this.byKey.has(this.adapter.key(rel))) missingMetadata.push(rel);
      }
    }
    const conflicts = [...this.byId.entries()].filter(([, list]) => list.length > 1).map(([id, list]) => ({
      id,
      keys: list.map((e) => e.smallFile),
    }));
    return { unprocessed, missingMetadata, conflicts };
  }

  // --- Editing ------------------------------------------------------------------

  setEditable(id, values) {
    const entries = this.byId.get(id) || [];
    const ov = { ...(this.overrides[id] || {}) };
    for (const field of EDITABLE) {
      if (!(field in values)) continue;
      const matchesFile = entries.every((e) => same(values[field], this.embedded.get(e.smallFile)?.[field]));
      if (matchesFile) delete ov[field];
      else ov[field] = values[field];
    }
    if (Object.keys(ov).length > 0) this.overrides[id] = ov;
    else delete this.overrides[id];
    for (const entry of entries) this.applyOverrides(entry);
  }

  applyOverrides(entry) {
    const embedded = this.embedded.get(entry.smallFile);
    const ov = this.overrides[entry.id] || {};
    for (const field of EDITABLE) {
      if (field in ov) entry[field] = ov[field];
      else if (embedded) entry[field] = embedded[field];
    }
    // The build only has `hidden` when an override sets it; match that exactly.
    if (!('hidden' in ov)) delete entry.hidden;
  }

  /** Applies `next` to one photo and records what changed, so undo can reverse just this change. */
  change(id, next, edits) {
    const entry = this.byId.get(id)?.[0];
    if (!entry) return;
    const before = pickEditable(entry);
    this.setEditable(id, next);
    const after = pickEditable(this.byId.get(id)[0]);
    const record = { before: {}, after: {} };
    for (const field of Object.keys(next)) {
      if (!same(before[field], after[field])) {
        record.before[field] = before[field];
        record.after[field] = after[field];
      }
    }
    if (Object.keys(record.before).length) edits[id] = record;
  }

  /** Reverses recorded edits against the current values (safe to undo out of order). */
  reverse(edits) {
    for (const [id, { before, after }] of Object.entries(edits)) {
      const entry = this.byId.get(id)?.[0];
      if (!entry) continue;
      const current = pickEditable(entry);
      const next = {};
      if ('Keywords' in before) {
        const lower = (list) => new Set(list.map((t) => t.toLowerCase()));
        const was = lower(before.Keywords);
        const now = lower(after.Keywords);
        const added = new Set([...now].filter((t) => !was.has(t)));
        const removed = before.Keywords.filter((t) => !now.has(t.toLowerCase()));
        const keep = lower([...current.Keywords.filter((t) => !added.has(t.toLowerCase())), ...removed]);
        // Original order first, so a full undo matches the file exactly again.
        next.Keywords = unique([...before.Keywords, ...current.Keywords].filter((t) => keep.has(t.toLowerCase())));
      }
      for (const field of ['ImageDescription', 'latitude', 'longitude', 'hidden', 'CreateDate', 'date', 'time']) {
        if (field in before && same(current[field], after[field])) next[field] = before[field];
      }
      // Location is one value: only restore both coordinates together.
      if (('latitude' in next) !== ('longitude' in next)) {
        delete next.latitude;
        delete next.longitude;
      }
      this.setEditable(id, next);
    }
  }

  snapshot(ids) {
    const overrides = {};
    const suggestions = {};
    for (const id of ids) {
      overrides[id] = this.overrides[id] ? structuredClone(this.overrides[id]) : null;
      suggestions[id] = this.suggestions[id] ? structuredClone(this.suggestions[id]) : null;
    }
    return { overrides, suggestions };
  }

  async edit(keys, op) {
    const ids = this.idsFor(keys);
    await this.ensureEmbedded(ids);

    if (op.tags) op.tags = op.tags.map((t) => this.canonicalTag(t)).filter(Boolean);
    if (op.to) op.to = this.canonicalTag(op.to);

    const undo = { edits: {} };
    const knownTags = new Set(this.taxonomy.tags.map((t) => t.toLowerCase()));

    for (const id of ids) {
      const entry = this.byId.get(id)?.[0];
      if (!entry) continue;
      const next = nextValues(pickEditable(entry), op, { formatDate: this.formatDate });
      if (next) this.change(id, next, undo.edits);
    }
    const changed = Object.keys(undo.edits);
    if (changed.length && (op.type === 'setDate' || op.type === 'shiftTime')) {
      this.photos.sort(byDateDesc);
      this.reindex();
    }

    if (changed.length > 0) {
      const added = [...(op.type === 'addTags' || op.type === 'setTags' ? op.tags : []), ...(op.to ? [op.to] : [])];
      undo.taxonomyAdded = added.filter((t) => !knownTags.has(t.toLowerCase()));
      if (this.addToTaxonomy(added)) this.saveTaxonomy();
      this.saveOverrides();
      this.flushPhotos();
      this.emit('change', { keys: this.keysForIds(changed), taxonomy: true });
    }

    return { changed: changed.length, undo };
  }

  dismissSuggestions(keys, tags) {
    const ids = this.idsFor(keys);
    const undo = { suggestions: this.snapshot(ids).suggestions };
    for (const id of ids) {
      // Live suggestions have no stored entry yet; create one to hold the dismissal.
      const shown = tags && tags.length ? tags : [...(this.pendingSuggestions(this.byId.get(id)[0])?.face || []), ...(this.pendingSuggestions(this.byId.get(id)[0])?.content || [])].map((i) => i.tag);
      this.suggestions[id] ??= { face: [], content: [], status: 'pending', dismissed: [], manual: true };
      const s = this.suggestions[id];
      s.dismissed = unique([...(s.dismissed || []), ...shown]);
    }
    if (ids.length) {
      this.saveSuggestions();
      this.emit('change', { keys: this.keysForIds(ids) });
    }
    return { changed: ids.length, undo };
  }

  async restore(undo) {
    const ids = [...new Set([...Object.keys(undo.edits || {}), ...Object.keys(undo.suggestions || {})])];
    await this.ensureEmbedded(ids);
    if (undo.edits) {
      this.reverse(undo.edits);
      this.photos.sort(byDateDesc);
      this.reindex();
    }
    if (undo.studio) {
      for (const [section, values] of Object.entries(undo.studio)) {
        if (section === 'presets') this.studio.presets = values;
        else for (const [k, v] of Object.entries(values)) (v == null ? delete this.studio[section][k] : (this.studio[section][k] = v));
      }
      this.saveStudio();
    }
    for (const [id, value] of Object.entries(undo.suggestions || {})) {
      if (value) this.suggestions[id] = value;
      else delete this.suggestions[id];
    }
    if (undo.taxonomy) {
      // Keep any tag that is still on a photo, even if it was added after the snapshot.
      const tags = new Set(undo.taxonomy.tags);
      for (const tag of this.tagCounts().keys()) if (![...tags].some((t) => t.toLowerCase() === tag.toLowerCase())) tags.add(tag);
      this.taxonomy = { ...undo.taxonomy, tags: [...tags].sort() };
      this.saveTaxonomy();
    } else if (undo.taxonomyAdded?.length) {
      const used = new Set([...this.tagCounts().keys()].map((t) => t.toLowerCase()));
      const drop = new Set(undo.taxonomyAdded.map((t) => t.toLowerCase()).filter((t) => !used.has(t)));
      if (drop.size) {
        this.taxonomy.tags = this.taxonomy.tags.filter((t) => !drop.has(t.toLowerCase()));
        this.saveTaxonomy();
      }
    }
    if (undo.faceLabels) {
      for (const [key, labels] of Object.entries(undo.faceLabels)) {
        if (labels) this.faceLabels[key] = labels;
        else delete this.faceLabels[key];
      }
      this.saveFaceLabels();
    }
    if (undo.faceProfiles) {
      const profiles = readJson(this.paths.faceProfiles, {});
      for (const [name, value] of Object.entries(undo.faceProfiles)) {
        if (value) profiles[name] = value;
        else delete profiles[name];
      }
      writeJsonAtomic(this.paths.faceProfiles, profiles);
      this.emit('faceProfiles');
    }
    if (undo.edits) this.saveOverrides();
    if (undo.suggestions) this.saveSuggestions();
    this.flushPhotos();
    const labelKeys = Object.keys(undo.faceLabels || {});
    const studioKeys = [...Object.keys(undo.studio?.flags || {}), ...Object.keys(undo.studio?.ratings || {})];
    this.emit('change', { keys: [...this.keysForIds(ids), ...labelKeys, ...studioKeys], taxonomy: true, faces: true });
  }

  // --- Tag management -------------------------------------------------------------

  idsWithTag(tag) {
    const lower = tag.toLowerCase();
    return [...this.byId.entries()]
      .filter(([, list]) => toKeywords(list[0].Keywords).some((t) => t.toLowerCase() === lower))
      .map(([id]) => id);
  }

  /** Renames a tag everywhere; renaming onto an existing tag merges them. */
  async renameTag(from, toRaw) {
    const to = this.canonicalTag(toRaw);
    if (!from || !to) throw new Error('Both tag names are required.');
    if (from === to) return { changed: 0, undo: {} };

    const ids = this.idsWithTag(from);
    await this.ensureEmbedded(ids);
    const undo = { edits: {}, suggestions: {}, taxonomy: structuredClone(this.taxonomy) };
    for (const [id, s] of Object.entries(this.suggestions)) {
      if ([...(s.face || []), ...(s.content || [])].some((item) => item.tag === from)) undo.suggestions[id] = structuredClone(s);
    }

    for (const id of ids) {
      const entry = this.byId.get(id)[0];
      const next = nextValues(pickEditable(entry), { type: 'replaceTag', from, to });
      if (next) this.change(id, next, undo.edits);
    }

    this.taxonomy.tags = this.taxonomy.tags.filter((t) => t !== from);
    this.addToTaxonomy([to]);
    this.taxonomy.tags.sort();
    if (this.people.includes(from)) {
      this.taxonomy.people = unique(this.people.map((p) => (p === from ? to : p))).sort();
    }

    for (const s of Object.values(this.suggestions)) {
      for (const list of [s.face, s.content]) {
        for (const item of list || []) if (item.tag === from) item.tag = to;
      }
    }

    const lowerFrom = from.toLowerCase();
    if (this.studio.people[lowerFrom]) {
      undo.studio = { people: { [lowerFrom]: structuredClone(this.studio.people[lowerFrom]), [to.toLowerCase()]: this.studio.people[to.toLowerCase()] ? structuredClone(this.studio.people[to.toLowerCase()]) : null } };
      this.studio.people[to.toLowerCase()] ??= this.studio.people[lowerFrom];
      delete this.studio.people[lowerFrom];
      this.saveStudio();
    }
    this.rewriteLabels((l) => ({
      ...l,
      ...(l.person && l.person.toLowerCase() === lowerFrom ? { person: to } : {}),
      ...(l.not ? { not: unique(l.not.map((p) => (p.toLowerCase() === lowerFrom ? to : p))) } : {}),
    }), undo);

    this.saveOverrides();
    this.saveTaxonomy();
    this.saveSuggestions();
    this.flushPhotos();
    this.emit('change', { keys: [...this.keysForIds(ids), ...Object.keys(undo.faceLabels)], taxonomy: true, faces: true });
    return { changed: ids.length, undo };
  }

  async deleteTag(tag) {
    const ids = this.idsWithTag(tag);
    await this.ensureEmbedded(ids);
    const undo = { edits: {}, taxonomy: structuredClone(this.taxonomy) };
    for (const id of ids) {
      const next = nextValues(pickEditable(this.byId.get(id)[0]), { type: 'removeTags', tags: [tag] });
      if (next) this.change(id, next, undo.edits);
    }
    this.taxonomy.tags = this.taxonomy.tags.filter((t) => t !== tag);
    if (this.people.includes(tag)) this.taxonomy.people = this.people.filter((p) => p !== tag);
    const lower = tag.toLowerCase();
    this.rewriteLabels((l) => {
      if (l.person && l.person.toLowerCase() === lower) return null;
      if (l.not) {
        const not = l.not.filter((p) => p.toLowerCase() !== lower);
        return not.length ? { ...l, not } : null;
      }
      return l;
    }, undo);
    this.saveOverrides();
    this.saveTaxonomy();
    this.flushPhotos();
    this.emit('change', { keys: [...this.keysForIds(ids), ...Object.keys(undo.faceLabels)], taxonomy: true, faces: true });
    return { changed: ids.length, undo };
  }

  // --- Studio data (album titles, picks/rejects, ratings, presets) ---------------------------

  setFlag(keys, flag) {
    if (flag && !['pick', 'reject'].includes(flag)) throw new Error('Unknown flag.');
    const undo = { studio: { flags: {} } };
    const changed = [];
    for (const key of keys) {
      if (!this.byKey.has(key) || (this.studio.flags[key] || null) === (flag || null)) continue;
      undo.studio.flags[key] = this.studio.flags[key] || null;
      if (flag) this.studio.flags[key] = flag;
      else delete this.studio.flags[key];
      changed.push(key);
    }
    if (changed.length) {
      this.saveStudio();
      this.emit('change', { keys: changed });
    }
    return { changed: changed.length, undo };
  }

  setRating(keys, rating) {
    const value = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    const undo = { studio: { ratings: {} } };
    const changed = [];
    for (const key of keys) {
      if (!this.byKey.has(key) || (this.studio.ratings[key] || 0) === value) continue;
      undo.studio.ratings[key] = this.studio.ratings[key] || null;
      if (value) this.studio.ratings[key] = value;
      else delete this.studio.ratings[key];
      changed.push(key);
    }
    if (changed.length) {
      this.saveStudio();
      this.emit('change', { keys: changed });
    }
    return { changed: changed.length, undo };
  }

  setAlbumInfo(id, { title, notes }) {
    const undo = { studio: { albums: { [id]: this.studio.albums[id] ? structuredClone(this.studio.albums[id]) : null } } };
    const next = { ...(this.studio.albums[id] || {}) };
    if (title !== undefined) next.title = String(title).trim().slice(0, 120);
    if (notes !== undefined) next.notes = String(notes).trim().slice(0, 2000);
    if (!next.title && !next.notes) delete this.studio.albums[id];
    else this.studio.albums[id] = next;
    this.saveStudio();
    this.emit('change', { taxonomy: true });
    return { changed: 1, undo };
  }

  /** The site theme (an id from config.site.themes), saved in studio.json for the site build. */
  setSiteTheme(theme) {
    const undo = { studio: { site: { theme: this.studio.site.theme ?? null } } };
    if (theme) this.studio.site.theme = theme;
    else delete this.studio.site.theme;
    this.saveStudio();
    this.emit('change', { taxonomy: true });
    return { changed: 1, undo };
  }

  setPresets(presets) {
    const undo = { studio: { presets: structuredClone(this.studio.presets) } };
    this.studio.presets = (presets || [])
      .map((p) => ({ name: String(p.name || '').trim().slice(0, 60), tags: unique((p.tags || []).map((t) => this.canonicalTag(t)).filter(Boolean)) }))
      .filter((p) => p.name && p.tags.length);
    this.saveStudio();
    this.emit('change', { taxonomy: true });
    return { changed: 1, undo };
  }

  /** The face shown for a person (must be one of their named faces). */
  setPersonCover(person, face) {
    const lower = String(person || '').toLowerCase();
    if (!lower) throw new Error('A person is required.');
    const undo = { studio: { people: { [lower]: this.studio.people[lower] ? structuredClone(this.studio.people[lower]) : null } } };
    this.studio.people[lower] = { ...(this.studio.people[lower] || {}), cover: face ? { key: face.key, box: face.box } : undefined };
    if (!this.studio.people[lower].cover) delete this.studio.people[lower];
    this.saveStudio();
    this.emit('change', { taxonomy: true });
    return { changed: 1, undo };
  }

  setPerson(tag, isPerson) {
    const undo = { taxonomy: structuredClone(this.taxonomy) };
    const people = new Set(this.people);
    if (isPerson) people.add(tag);
    else people.delete(tag);
    this.taxonomy.people = [...people].sort();
    this.saveTaxonomy();
    this.emit('change', { taxonomy: true });
    return { changed: 1, undo };
  }

  // --- Pipeline hooks ---------------------------------------------------------------

  /** Inserts or replaces the entry for one processed file. `raw` has no overrides applied. */
  upsert(raw) {
    this.embedded.set(raw.smallFile, pickEditable(raw));
    const entry = { ...raw, ...(this.overrides[raw.id] || {}) };
    const index = this.photos.findIndex((e) => e.smallFile === raw.smallFile);
    if (index >= 0) this.photos[index] = entry;
    else this.photos.push(entry);
    this.photos.sort(byDateDesc);
    this.reindex();
    if (this.addToTaxonomy(toKeywords(entry.Keywords))) this.saveTaxonomy();
    this.flushPhotos();
    this.emit('change', { keys: this.keysForIds([raw.id]), taxonomy: true });
    return entry;
  }

  remove(key) {
    const entry = this.byKey.get(key);
    if (!entry) return;
    this.photos = this.photos.filter((e) => e.smallFile !== key);
    this.embedded.delete(key);
    if (this.faceIndex.photos[key]) {
      delete this.faceIndex.photos[key];
      this.saveFaceIndex();
    }
    if (this.faceLabels[key]) {
      delete this.faceLabels[key];
      this.saveFaceLabels();
    }
    this.reindex();
    if (!this.byId.has(entry.id)) {
      delete this.overrides[entry.id];
      delete this.suggestions[entry.id];
      this.saveOverrides();
      this.saveSuggestions();
    }
    this.flushPhotos();
    this.emit('change', { removed: [key], keys: this.keysForIds([entry.id]), taxonomy: true });
  }

  setSuggestions(id, result) {
    const previous = this.suggestions[id];
    if (result.embedding) this.suggester.addEmbedding(id, result.embedding);
    this.suggestions[id] = {
      face: result.face,
      content: [],
      faces: result.faces,
      status: 'pending',
      dismissed: previous?.dismissed || [],
      at: new Date().toISOString(),
    };
    this.saveSuggestions();
    this.emit('change', { keys: this.keysForIds([id]) });
  }

  tagsById() {
    const out = {};
    for (const [id, list] of this.byId) out[id] = toKeywords(list[0].Keywords).map((t) => t.toLowerCase());
    return out;
  }

  fileTimes() {
    const time = (p) => (existsSync(p) ? statSync(p).mtime.toISOString() : null);
    return {
      faceIndex: time(this.paths.faceIndex),
      contentIndex: time(this.paths.contentIndex),
    };
  }

  faceStats() {
    const scanned = this.photos.filter((e) => this.faceIndex.photos[e.smallFile]).length;
    let faces = 0;
    let named = 0;
    for (const list of this.faceInfo.values()) {
      for (const f of list) {
        if (f.state === 'small') continue;
        faces += 1;
        if (f.state === 'named') named += 1;
      }
    }
    return { scanned, total: this.photos.length, faces, named, people: this.profileCount || 0 };
  }
}
