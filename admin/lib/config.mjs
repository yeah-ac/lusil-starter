import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDefaultAdapter } from './default-adapter.mjs';
import { PIPELINE_DEFAULTS } from './images.mjs';

/**
 * Lusil Studio configuration.
 *
 * Everything project-specific lives in `lusil.config.mjs` (or .js /
 * .json) at the project root. All keys are optional; paths are relative to the
 * project root. See admin/README.md for the full reference.
 */
export const DEFAULTS = {
  /** Folder that photo entry paths (e.g. "/small/1/a.jpg") are relative to. */
  publicDir: 'public',
  /** Where uploaded originals are kept, one sub-folder per album. */
  originalsDir: 'public/original',
  /** Data files. Everything except faceIndex and contentIndex is meant to be committed. */
  data: {
    photos: 'src/data/photos.json',
    overrides: 'src/data/photo-overrides.json',
    taxonomy: 'src/data/tag-taxonomy.json',
    suggestions: 'src/data/tag-suggestions.json',
    studio: 'src/data/studio.json',
    faceLabels: 'src/data/face-labels.json',
    faceIndex: 'src/data/face-index.json',
    contentIndex: 'src/data/content-index.json',
  },
  /** Machine-local settings and caches (add to .gitignore). */
  localDir: '.lusil',
  /** Face model weights (downloaded from the Suggestions screen). */
  modelsDir: 'models/face-api',
  /** People to treat as person tags until the taxonomy has its own "people" list. */
  people: [],
  /** Your site, for "View on site" links. photoUrl may use {slug} and {id}. */
  /**
   * themes: the site's themes, for Settings → Site theme. Each is
   * { id, name, description, preview: { paper, ink, accent, font, frame } };
   * the chosen id is saved to studio.json as site.theme for the build to read.
   */
  site: { name: null, url: null, photoUrl: '/photo/{slug}', themes: [] },
  map: {
    tiles: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  },
  /** Place search in the location editor. Set to null to disable network lookups. */
  geocoder: { search: 'https://nominatim.openstreetmap.org/search' },
  /** "number": albums are 1, 2, 3… ; "month": new albums are named YYYY-MM. */
  albums: { naming: 'number' },
  /** Date formatting used by the default pipeline. */
  locale: 'en-GB',
  /**
   * Sizes for the built-in pipeline (ignored when `pipeline` is set): JPEG width
   * and quality, and the AVIF copy's quality. `display` is the full-size version.
   */
  defaultPipeline: PIPELINE_DEFAULTS,
  /**
   * Image pipeline adapter, or a function ({ root, config }) => adapter.
   * null uses the built-in one. See admin/README.md "Pipeline adapters".
   */
  pipeline: null,
  /** Text shown under the caption field, e.g. what captions mean on your site. */
  ui: { captionHint: '' },
  /** Extra files Publish should commit when they change (paths relative to the root). */
  publish: { extraFiles: [] },
  /** Optional downloads. */
  places: { source: 'https://download.geonames.org/export/dump/cities15000.zip' },
  clip: { model: 'Xenova/clip-vit-base-patch32' },
};

const CONFIG_FILES = ['lusil.config.mjs', 'lusil.config.js', 'lusil.config.json'];

function merge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra === undefined ? base : extra;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = base && typeof base[key] === 'object' && !Array.isArray(base[key]) && value && typeof value === 'object' && !Array.isArray(value)
      ? merge(base[key], value)
      : value;
  }
  return out;
}

/** `adapter: false` skips building the pipeline adapter (for the site build, which runs the built-in pipeline itself). */
export async function loadConfig(root, { adapter = true } = {}) {
  let user = {};
  let file = null;
  for (const name of CONFIG_FILES) {
    const path = join(root, name);
    if (!existsSync(path)) continue;
    file = path;
    user = name.endsWith('.json')
      ? JSON.parse(readFileSync(path, 'utf-8'))
      : (await import(pathToFileURL(path).href)).default || {};
    break;
  }
  const config = merge(DEFAULTS, user);
  const abs = (p) => (isAbsolute(p) ? p : resolve(root, p));
  const resolved = {
    ...config,
    root,
    file,
    publicDir: abs(config.publicDir),
    originalsDir: abs(config.originalsDir),
    localDir: abs(config.localDir),
    modelsDir: abs(config.modelsDir),
    data: Object.fromEntries(Object.entries(config.data).map(([k, v]) => [k, abs(v)])),
  };
  if (!adapter) return resolved;
  const pipeline = typeof config.pipeline === 'function' ? await config.pipeline({ root, config: resolved }) : config.pipeline;
  resolved.adapter = pipeline || createDefaultAdapter(resolved);
  return resolved;
}

/** The parts of the config the browser needs. */
export function clientConfig(config) {
  return {
    site: config.site,
    map: config.map,
    geocoder: config.geocoder,
    albums: config.albums,
    ui: config.ui,
    pipeline: config.adapter.name || 'custom',
    originalsDir: config.originalsDir.slice(config.root.length + 1),
  };
}
