#!/usr/bin/env node
/**
 * Lusil Studio — a local app for adding photos and curating their metadata.
 *
 *   node admin/server.mjs                 → http://127.0.0.1:4322 for the project in the current folder
 *   node admin/server.mjs --root ../site  → another project
 *   node admin/server.mjs --port 5000 --no-ai
 *
 * Project specifics come from lusil.config.mjs (see admin/README.md).
 */
import { writeJsonAtomic } from './lib/files.mjs';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const argValue = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const root = resolve(argValue('--root', process.env.LUSIL_ROOT || process.cwd()));
process.env.LUSIL_ROOT = root; // host pipeline scripts may read this when the config imports them
const port = Number(argValue('--port', process.env.ADMIN_PORT || 4322));
const host = '127.0.0.1';

const { loadConfig, clientConfig } = await import('./lib/config.mjs');
const { Store } = await import('./lib/store.mjs');
const { Pipeline } = await import('./lib/pipeline.mjs');
const { Ai } = await import('./lib/ai.mjs');
const { commitPaths, syncAndPush, problemOf, fetchQuietly } = await import('./lib/git.mjs');
const { LocalSettings } = await import('./lib/settings.mjs');
const { Privacy } = await import('./lib/privacy.mjs');
const { Places } = await import('./lib/places.mjs');
const { Watcher } = await import('./lib/watch.mjs');
const { Backup } = await import('./lib/backup.mjs');
const { PhoneUpload } = await import('./lib/phone.mjs');
const { Clip } = await import('./lib/clip.mjs');
const { Assets } = await import('./lib/assets.mjs');
const { parseGpx, matchTrack, guessOffsets } = await import('./lib/gpx.mjs');
const { buildXmp, writeSidecar } = await import('./lib/xmp.mjs');
const { debounce } = await import('./lib/files.mjs');
const { storageReport } = await import('./lib/storage.mjs');

const config = await loadConfig(root);
mkdirSync(config.localDir, { recursive: true });
const settings = new LocalSettings(config.localDir);
const store = new Store(config);
const places = new Places(config);
store.places = places;
const ai = new Ai(store);
const privacy = new Privacy({ store, settings });
const pipeline = new Pipeline({ store, ai, privacy });
const watcher = new Watcher({ settings, pipeline, store });
const backup = new Backup({ config, settings });
const phone = new PhoneUpload({ pipeline, store, settings });
const clip = new Clip({ config, store });
store.clip = clip;
const assets = new Assets({ config, store, ai, clip, places });
store.refreshFaces();
store.refreshContext();
await store.refreshGit();

// Hidden photos are left out of photos.json by the site build; bring back any the admin doesn't know about.
for (const rel of store.problems().missingMetadata) {
  if (store.overrides[rel.replace(/\.[^.]+$/, '')]?.hidden) pipeline.enqueue(rel, { analyse: false });
}

// --- Live updates (Server-Sent Events) ------------------------------------------

const clients = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

let pendingKeys = new Set();
let pendingRemoved = new Set();
let pendingAll = false;
let pendingMeta = false;
let changeTimer = null;
store.on('change', ({ keys = [], removed = [], all = false, taxonomy = false }) => {
  keys.forEach((k) => pendingKeys.add(k));
  removed.forEach((k) => pendingRemoved.add(k));
  pendingAll ||= all;
  pendingMeta ||= taxonomy || all || removed.length > 0 || keys.length > 0;
  clearTimeout(changeTimer);
  changeTimer = setTimeout(flushChanges, 60);
  if (settings.get('xmp').auto) for (const key of keys) xmpQueue.add(key);
  if (settings.get('xmp').auto && keys.length) writeQueuedXmp();
});

function flushChanges() {
  // Tag changes ripple: photos from the same shoot / place get new suggestions.
  let facesChanged = false;
  if (pendingMeta) {
    const faceKeys = store.refreshFaces();
    facesChanged = faceKeys.length > 0;
    for (const key of faceKeys) pendingKeys.add(key);
    for (const key of store.keysForIds(store.refreshContext())) pendingKeys.add(key);
  }
  if (facesChanged || pendingAll) broadcast('ai', ai.snapshot());
  if (pendingAll) {
    broadcast('state', fullState());
  } else {
    const photos = [...pendingKeys].map((k) => store.byKey.get(k)).filter(Boolean).map((e) => store.summarize(e));
    broadcast('photos', { photos, removed: [...pendingRemoved] });
    if (pendingMeta) broadcast('meta', metaState());
  }
  pendingKeys = new Set();
  pendingRemoved = new Set();
  pendingAll = false;
  pendingMeta = false;
}

const servicesChanged = debounce(() => broadcast('services', servicesState()), 150);
pipeline.on('queue', (queue) => broadcast('queue', queue));
ai.on('status', (status) => broadcast('ai', status));
ai.on('log', (line) => broadcast('toast', { kind: 'error', message: line }));
for (const service of [watcher, backup, phone, clip, assets]) service.on('status', servicesChanged);
assets.on('log', (line) => broadcast('toast', { kind: 'error', message: line }));
// Image-only tag ideas: recompute when CLIP is ready, after indexing, and when the tag list changes.
const refreshIdeas = debounce(() => {
  store.refreshClip()
    .then((ids) => ids.length && store.emit('change', { keys: store.keysForIds(ids) }))
    .catch((error) => broadcast('toast', { kind: 'error', message: `Image ideas: ${error.message}` }));
}, 1500);
clip.on('indexed', refreshIdeas);
clip.on('status', (st) => { if (st.state === 'ready') refreshIdeas(); });
let lastTagCount = 0;
store.on('change', ({ taxonomy }) => {
  if (taxonomy && store.taxonomy.tags.length !== lastTagCount) {
    lastTagCount = store.taxonomy.tags.length;
    refreshIdeas();
  }
});
watcher.on('imported', ({ result }) => {
  if (result.status === 'imported') broadcast('toast', { kind: 'info', message: `Imported ${result.name} from a watch folder` });
});

function tagList() {
  const counts = store.tagCounts();
  const people = new Set(store.people);
  const names = new Set([...store.taxonomy.tags, ...counts.keys()]);
  return [...names].sort().map((name) => ({ name, count: counts.get(name) || 0, person: people.has(name) }));
}

function metaState() {
  return {
    tags: tagList(),
    albums: store.albums(),
    nextAlbum: store.nextAlbum(),
    problems: store.problems(),
    presets: store.studio.presets,
    siteTheme: store.studio.site?.theme || null,
    git: { available: store.git.available, branch: store.git.branch, upstream: store.git.upstream, host: store.git.host, ahead: store.git.ahead, behind: store.git.behind || 0 },
  };
}

function servicesState() {
  const s = settings.all();
  return {
    privacy: s.privacy,
    watch: watcher.status(),
    watchSettings: s.watch,
    backup: backup.status(),
    xmp: s.xmp,
    phone: phone.status(),
    places: places.status(),
    clip: clip.status(),
    assets: assets.status(),
  };
}

function fullState() {
  return {
    root,
    config: clientConfig(config),
    photos: store.photos.map((e) => store.summarize(e)),
    ...metaState(),
    queue: pipeline.snapshot(),
    ai: ai.snapshot(),
    services: servicesState(),
  };
}

// --- XMP sidecars -------------------------------------------------------------------

const xmpQueue = new Set();
function xmpFor(entry) {
  const summary = store.summarize(entry);
  const people = new Set(store.people.map((p) => p.toLowerCase()));
  const faces = (summary.faces || []).filter((f) => f.state === 'named').map((f) => ({ box: f.box, person: f.person }));
  return buildXmp(summary, { people, faces });
}
function writeXmp(keys) {
  let written = 0;
  for (const key of keys) {
    const entry = store.byKey.get(key);
    if (!entry) continue;
    if (writeSidecar(join(config.originalsDir, store.relFor(entry)), xmpFor(entry))) written += 1;
  }
  return written;
}
const writeQueuedXmp = debounce(() => {
  const keys = [...xmpQueue];
  xmpQueue.clear();
  writeXmp(keys);
}, 2000);

// --- Publishing ---------------------------------------------------------------------

function filesForEntry(entry) {
  return store.adapter
    .outputs(store.relFor(entry))
    .filter((p, i, list) => list.indexOf(p) === i && existsSync(p))
    .map((p) => store.gitPath(p));
}

// photos.json is included too: git only reports it when it isn't ignored (sites that build it, like this one, ignore it).
const committedData = () => [config.data.photos, config.data.overrides, config.data.taxonomy, config.data.studio, ...(config.publish?.extraFiles || []).map((p) => resolve(root, p))].map((p) => store.gitPath(p));

function publishPreview() {
  const fresh = [];
  const modified = [];
  for (const entry of store.photos) {
    const status = store.statusFor(entry);
    if (status === 'new') fresh.push(store.summarize(entry));
    if (status === 'modified') modified.push(store.summarize(entry));
  }
  const changed = store.git.changed;
  const dataFiles = committedData().filter((p) => changed.has(p));
  const publicPrefix = `${store.gitPath(config.publicDir)}/`;
  const deleted = config.objectStorage
    ? [...(store.git.published?.keys() ?? [])].filter(key => !store.byKey.has(key))
    : [...changed.entries()].filter(([p, code]) => code.includes('D') && p.startsWith(publicPrefix)).map(([p]) => p);
  return { fresh, modified, dataFiles, deleted, objectStorage: Boolean(config.objectStorage), git: metaState().git };
}

function defaultMessage(freshCount, albums, modifiedCount) {
  const parts = [];
  if (freshCount) parts.push(`add ${freshCount} photo${freshCount === 1 ? '' : 's'}${albums.length ? ` to album ${albums.join(', ')}` : ''}`);
  if (modifiedCount) parts.push(`update metadata for ${modifiedCount} photo${modifiedCount === 1 ? '' : 's'}`);
  return `photos: ${parts.join(' and ') || 'update gallery metadata'}`;
}

async function publish({ keys = [], message, push = false }) {
  if (!store.git.available) throw new Error('This folder is not a git repository.');
  await store.refreshGit();
  store.flushPhotos.flush();
  const include = new Set(keys);
  const paths = new Set();
  let freshCount = 0;
  const albums = new Set();
  let modifiedCount = 0;
  for (const entry of store.photos) {
    const status = store.statusFor(entry);
    if (status === 'new' && include.has(entry.smallFile)) {
      if (!config.objectStorage) filesForEntry(entry).forEach((p) => paths.add(p));
      freshCount += 1;
      albums.add(entry.id.split('/')[0]);
    } else if (status === 'modified') {
      if (!config.objectStorage) filesForEntry(entry).filter((p) => store.git.changed.has(p)).forEach((p) => paths.add(p));
      modifiedCount += 1;
    }
  }
  const preview = publishPreview();
  preview.dataFiles.forEach((p) => paths.add(p));
  if (config.objectStorage) {
    const catalog = await config.objectStorage.publish(store, include);
    const file = config.objectStorage.catalog;
    writeJsonAtomic(resolve(root, file), catalog);
    await store.refreshGit();
    if (store.git.changed.has(file) || !store.git.tracked.has(file)) paths.add(file);
  } else {
    preview.deleted.forEach((p) => paths.add(p));
  }
  if (paths.size === 0) throw new Error('Nothing to publish.');
  const text = (message || '').trim() || defaultMessage(freshCount, [...albums], modifiedCount);
  try {
    const result = await commitPaths(root, [...paths], text, { push });
    afterSync(result.sync);
    return { ...result, files: paths.size, message: text };
  } finally {
    await store.refreshGit();
  }
}

/** Pushes (bringing in newer remote commits first); used by "Push" when a commit is waiting. */
async function push() {
  store.flushPhotos.flush();
  try {
    const sync = await syncAndPush(root);
    afterSync(sync);
    return { sync };
  } catch (error) {
    return { problem: problemOf(error) };
  } finally {
    await store.refreshGit();
  }
}

/** If catching up changed the data files or photos on disk, reload them so no stale save overwrites them. */
function afterSync(sync) {
  if (sync?.local !== 'updated' || !sync.changedPaths.length) return;
  const watched = [store.gitPath(config.publicDir), ...Object.values(store.paths).map((p) => store.gitPath(p))];
  if (sync.changedPaths.some((p) => watched.some((w) => p === w || p.startsWith(`${w}/`)))) store.load();
}

// --- HTTP helpers ----------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const pkgDir = (name) => {
  let dir = dirname(require.resolve(name));
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir);
  return dir;
};
const VENDOR = {
  // Preact 11 publishes ES modules as .mjs (Preact 10's .module.js files are gone).
  'preact.mjs': () => join(pkgDir('preact'), 'dist/preact.mjs'),
  'preact-hooks.mjs': () => join(pkgDir('preact'), 'hooks/dist/hooks.mjs'),
  'htm.mjs': () => join(pkgDir('htm'), 'dist/htm.module.js'),
  'leaflet.mjs': () => join(pkgDir('leaflet'), 'dist/leaflet-src.esm.js'),
  'leaflet.css': () => join(pkgDir('leaflet'), 'dist/leaflet.css'),
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendFile(res, path, { cache = 'no-cache' } = {}) {
  if (!existsSync(path) || !statSync(path).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(path).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': cache,
    'Content-Length': statSync(path).size,
  });
  createReadStream(path).pipe(res);
}

function within(base, path) {
  const resolved = resolve(path);
  return resolved === base || resolved.startsWith(base + sep);
}

async function readBody(req, limit = 50 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf-8');
  return text ? JSON.parse(text) : {};
}

const publicDir = config.publicDir;
const cacheDir = join(config.localDir, 'cache');

async function cachedImage(res, source, target, make) {
  if (!within(publicDir, source) || !existsSync(source) || !statSync(source).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  if (!within(cacheDir, target)) {
    res.writeHead(400).end();
    return;
  }
  if (!existsSync(target) || statSync(target).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(dirname(target), { recursive: true });
    await make(sharp(source).rotate()).webp({ quality: 74 }).toFile(target);
  }
  sendFile(res, target, { cache: 'private, max-age=60' });
}

function sendThumb(res, publicPath) {
  const rel = publicPath.replace(/^\/+/, '');
  return cachedImage(res, resolve(publicDir, rel), resolve(cacheDir, 'thumbs', `${rel}.webp`), (img) => img.resize(480, 480, { fit: 'inside', withoutEnlargement: true }));
}

/** Square crop around a face box (fractions of the rotated image), for the People view. */
async function sendFace(res, url) {
  const key = url.searchParams.get('key') || '';
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => Number(url.searchParams.get(k)));
  if (![x, y, w, h].every(Number.isFinite)) {
    res.writeHead(400).end();
    return;
  }
  const source = resolve(publicDir, key.replace(/^\/+/, ''));
  const name = `${key.replace(/^\/+/, '')}-${[x, y, w, h].map((v) => v.toFixed(4)).join('_')}.webp`;
  return cachedImage(res, source, resolve(cacheDir, 'faces', name), (img) => ({
    webp: (opts) => ({
      toFile: async (target) => {
        const { data, info } = await img.toBuffer({ resolveWithObject: true });
        const side = Math.max(w * info.width, h * info.height) * 1.3;
        const left = Math.max(0, Math.round((x + w / 2) * info.width - side / 2));
        const top = Math.max(0, Math.round((y + h / 2) * info.height - side / 2));
        const size = Math.max(1, Math.round(Math.min(side, info.width - left, info.height - top)));
        await sharp(data).extract({ left, top, width: size, height: size }).resize(160, 160).webp(opts).toFile(target);
      },
    }),
  }));
}

/** Blocks cross-site requests and DNS rebinding: this server has no login. */
function trusted(req) {
  const hostHeader = req.headers.host || '';
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(hostHeader)) return false;
  if (req.headers.origin && req.headers.origin !== 'http://' + hostHeader) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  return req.headers['x-gallery-admin'] === '1';
}

function keysFromBody(body) {
  return Array.isArray(body.keys) ? body.keys.filter((k) => store.byKey.has(k)) : [];
}

// --- Routes ------------------------------------------------------------------------------

const RESERVED_PATHS = /^\/(api|app|vendor|media|thumb|face)(\/|$)|^\/(favicon\.ico|robots\.txt)$/;

async function handle(req, res) {
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url || '/', `http://${host}:${port}`);
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {} // a malformed %-escape in an app URL; the app shows all photos

  if (!trusted(req)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  if (req.method === 'GET') {
    if (path === '/' || path === '/index.html') return sendFile(res, join(here, 'public', 'index.html'));
    if (path.startsWith('/app/')) {
      const file = resolve(here, 'public', path.slice(5));
      if (within(resolve(here, 'public'), file)) return sendFile(res, file);
    }
    if (path.startsWith('/vendor/')) {
      const name = path.slice(8);
      if (VENDOR[name]) return sendFile(res, VENDOR[name](), { cache: 'max-age=3600' });
      if (name.startsWith('images/')) {
        const imagesDir = join(pkgDir('leaflet'), 'dist/images');
        const file = resolve(imagesDir, name.slice(7));
        if (within(imagesDir, file)) return sendFile(res, file, { cache: 'max-age=3600' });
      }
    }
    if (path.startsWith('/media/')) {
      const file = resolve(publicDir, path.slice(7));
      if (within(publicDir, file)) return sendFile(res, file);
    }
    if (path.startsWith('/thumb/')) return sendThumb(res, path.slice(6));
    if (path === '/face') return sendFace(res, url);
    if (path === '/api/state') return sendJson(res, 200, fullState());
    if (path === '/api/people') return sendJson(res, 200, store.peopleOverview());
    if (path === '/api/bursts') return sendJson(res, 200, { groups: store.bursts() });
    if (path === '/api/privacy/audit') return sendJson(res, 200, { issues: await privacy.audit() });
    if (path === '/api/storage') return sendJson(res, 200, await storageReport({ config, store, backupConfigured: backup.status().configured }));
    if (path === '/api/clip/search') {
      const results = await clip.search(url.searchParams.get('q') || '');
      return sendJson(res, 200, { results: results.flatMap((r) => store.keysForIds([r.id]).map((key) => ({ key, score: r.score }))) });
    }
    if (path === '/api/publish/preview') {
      // Look for newer commits on the remote first (quietly: offline just means "unknown").
      const checked = await fetchQuietly(root, 8000);
      await store.refreshGit();
      return sendJson(res, 200, { ...publishPreview(), remoteChecked: checked });
    }
    if (path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
      });
      return;
    }
  }

  if (req.method === 'POST' && path === '/api/import') {
    const result = await pipeline.importStream(req, {
      album: url.searchParams.get('album') || '',
      name: url.searchParams.get('name') || '',
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' || req.method === 'PATCH') {
    const body = await readBody(req);
    switch (path) {
      case '/api/photos/edit': {
        const keys = body.keys || [];
        const result = await store.edit(keys, body.op || {});
        if (body.op?.type === 'setLocation') for (const key of keys) await privacy.protectEntry(key);
        return sendJson(res, 200, result);
      }
      case '/api/photos/dismiss':
        return sendJson(res, 200, store.dismissSuggestions(body.keys || [], body.tags || null));
      case '/api/photos/flag':
        return sendJson(res, 200, store.setFlag(keysFromBody(body), body.flag || null));
      case '/api/photos/rating':
        return sendJson(res, 200, store.setRating(keysFromBody(body), body.rating));
      case '/api/photos/paste': {
        // Paste metadata copied from another photo: tags are added, the rest replaced.
        const keys = keysFromBody(body);
        const { tags, description, location } = body;
        const undos = [];
        if (tags?.length) undos.push((await store.edit(keys, { type: 'addTags', tags })).undo);
        if (description !== undefined) undos.push((await store.edit(keys, { type: 'setDescription', value: description })).undo);
        if (location) undos.push((await store.edit(keys, { type: 'setLocation', lat: location.lat, lng: location.lng })).undo);
        if (location) for (const key of keys) await privacy.protectEntry(key);
        return sendJson(res, 200, { changed: keys.length, undo: { batch: undos } });
      }
      case '/api/undo':
        if (body.undo?.batch) for (const u of [...body.undo.batch].reverse()) await store.restore(u);
        else await store.restore(body.undo || {});
        return sendJson(res, 200, { ok: true });
      case '/api/photos/discard': {
        const errors = [];
        for (const key of body.keys || []) {
          try {
            await pipeline.discard(key, { allowPublished: Boolean(body.allowPublished) });
          } catch (error) {
            errors.push(`${key}: ${error.message}`);
          }
        }
        await store.refreshGit();
        return sendJson(res, errors.length ? 400 : 200, { ok: errors.length === 0, error: errors.join('\n') });
      }
      case '/api/photos/process': {
        for (const rel of body.rels || []) pipeline.enqueue(rel, { force: Boolean(body.force) });
        for (const key of body.keys || []) pipeline.enqueue(store.adapter.rel(key), { force: Boolean(body.force) });
        return sendJson(res, 200, { ok: true });
      }
      case '/api/queue/dismiss':
        pipeline.dismissItem(body.rel);
        return sendJson(res, 200, { ok: true });
      case '/api/albums/info':
        return sendJson(res, 200, store.setAlbumInfo(String(body.id), body));
      case '/api/presets':
        return sendJson(res, 200, store.setPresets(body.presets));
      case '/api/site/theme': {
        const themes = config.site?.themes || [];
        if (body.theme && !themes.some((t) => t.id === body.theme)) return sendJson(res, 400, { error: 'That theme isn\'t one of this site\'s themes.' });
        return sendJson(res, 200, store.setSiteTheme(body.theme || null));
      }
      case '/api/tags/rename':
        return sendJson(res, 200, await store.renameTag(body.from, body.to));
      case '/api/tags/delete':
        return sendJson(res, 200, await store.deleteTag(body.tag));
      case '/api/tags/person':
        return sendJson(res, 200, store.setPerson(body.tag, Boolean(body.person)));
      case '/api/faces/label':
        return sendJson(res, 200, await store.labelFace(body.key, body.box, body.action, body.person));
      case '/api/people/cover':
        return sendJson(res, 200, store.setPersonCover(body.person, body.face));
      case '/api/faces/label-many': {
        // Name or reject many faces at once (People view groups).
        const undos = [];
        for (const face of body.faces || []) undos.push((await store.labelFace(face.key, face.box, body.action, body.person)).undo);
        return sendJson(res, 200, { changed: undos.length, undo: { batch: undos } });
      }
      case '/api/ai/suggest':
        return sendJson(res, 200, { queued: ai.enqueue(body.keys || []) });
      case '/api/ai/start':
        ai.start();
        return sendJson(res, 200, { ok: true });
      case '/api/ai/job':
        return sendJson(res, 200, ai.runJob(body.action));
      case '/api/assets/download':
        return sendJson(res, 200, { queued: assets.download(Array.isArray(body.ids) ? body.ids : []) });
      case '/api/ai/cancel':
        return sendJson(res, 200, { dropped: ai.cancel() });
      case '/api/clip/cancel':
        return sendJson(res, 200, { dropped: clip.cancel() });
      case '/api/gpx/match': {
        const points = parseGpx(String(body.gpx || ''));
        if (points.length === 0) throw new Error('No timed track points found in that file.');
        const candidates = (body.keys?.length ? body.keys : store.photos.map((e) => e.smallFile))
          .map((key) => store.byKey.get(key))
          .filter((e) => e && (body.overwrite || e.latitude === '' || e.latitude == null))
          .map((e) => ({ key: e.smallFile, createdAt: e.CreateDate }));
        const offsets = guessOffsets(candidates, points);
        const offsetMinutes = body.offsetMinutes ?? offsets[0]?.minutes ?? 0;
        const matches = matchTrack(candidates, points, { offsetMinutes, maxGapMinutes: Number(body.maxGapMinutes) || 10 });
        return sendJson(res, 200, {
          points: points.length,
          from: new Date(points[0].t).toISOString(),
          to: new Date(points[points.length - 1].t).toISOString(),
          candidates: candidates.length,
          offsets,
          offsetMinutes,
          matches,
        });
      }
      case '/api/gpx/apply': {
        const undos = [];
        for (const m of body.matches || []) {
          if (!store.byKey.has(m.key)) continue;
          undos.push((await store.edit([m.key], { type: 'setLocation', lat: m.lat, lng: m.lng })).undo);
          await privacy.protectEntry(m.key);
        }
        return sendJson(res, 200, { changed: undos.length, undo: { batch: undos } });
      }
      case '/api/settings': {
        const allowed = ['privacy', 'watch', 'backup', 'xmp', 'phone'];
        if (!allowed.includes(body.section)) throw new Error('Unknown settings section.');
        if (body.section === 'watch') {
          for (const f of body.value.folders || []) {
            const dir = resolve(String(f.path || '').replace(/^~(?=$|\/)/, process.env.HOME || ''));
            if (within(root, dir) || within(dir, root)) throw new Error('A watch folder can’t be inside this project (or contain it).');
          }
        }
        const previous = new Set((settings.get('watch').folders || []).map((f) => f.id));
        settings.replace(body.section, { ...settings.get(body.section), ...body.value });
        if (body.section === 'watch') {
          // New folders: skip what's already there unless asked to import it.
          for (const f of body.value.folders || []) if (!previous.has(f.id) && !f.importExisting) watcher.baseline(f);
          watcher.start();
        }
        servicesChanged();
        return sendJson(res, 200, { ok: true });
      }
      case '/api/privacy/apply':
        return sendJson(res, 200, { fixed: await privacy.apply(keysFromBody(body)) });
      case '/api/backup/run':
        backup.run();
        return sendJson(res, 200, { ok: true });
      case '/api/xmp/write':
        return sendJson(res, 200, { written: writeXmp(body.all ? store.photos.map((e) => e.smallFile) : keysFromBody(body)) });
      case '/api/phone/start':
        return sendJson(res, 200, await phone.start());
      case '/api/phone/stop':
        phone.stop();
        return sendJson(res, 200, { ok: true });
      case '/api/clip/start':
        if (!clip.installed) return sendJson(res, 200, { queued: assets.download(['clip']) });
        clip.start();
        return sendJson(res, 200, { ok: true });
      case '/api/clip/index':
        return sendJson(res, 200, { queued: clip.index({ all: Boolean(body.all) }) });
      case '/api/refresh':
        store.load();
        await store.refreshGit();
        return sendJson(res, 200, { ok: true });
      case '/api/publish':
        return sendJson(res, 200, await publish(body));
      case '/api/push':
        return sendJson(res, 200, await push());
    }
  }

  // Every app URL (/albums/3, /people/jon, /settings/privacy …) loads the app, which reads the route itself.
  // Assets and the API keep real 404s so a missing file never comes back as HTML.
  if ((req.method === 'GET' || req.method === 'HEAD') && !RESERVED_PATHS.test(path)) {
    return sendFile(res, join(here, 'public', 'index.html'));
  }
  res.writeHead(404).end('Not found');
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!res.headersSent) sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    else res.end();
  });
});

server.listen(port, host, () => {
  console.log(`\n  Lusil Studio → http://${host}:${port}`);
  console.log(`  Project: ${root}${config.file ? '' : ' (no lusil.config.mjs — using defaults)'}`);
  console.log(`  ${store.photos.length} photos · pipeline: ${config.adapter.name || 'custom'} · ${store.git.available ? `git branch ${store.git.branch}` : 'no git repo'}\n`);
  const models = ai.installed;
  if (!args.includes('--no-ai') && (models.faces || models.similarity)) setTimeout(() => ai.start(), 1500);
  if (clip.installed && !args.includes('--no-ai')) setTimeout(() => clip.start(), 4000);
  watcher.start();
});

function shutdown() {
  store.flushPhotos.flush();
  store.saveFaceIndex.flush();
  store.saveContentIndex.flush();
  ai.stop();
  clip.stop();
  phone.stop();
  watcher.stop();
  server.close();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
