#!/usr/bin/env node
/**
 * The site build's image step, with the same pipeline Studio uses (lib/images.mjs):
 *
 *   node admin/build.mjs metadata   describe every photo → photos.json (what `npm run build` runs)
 *   node admin/build.mjs images     resize originals that have no copies yet
 *   node admin/build.mjs            both, images first
 *
 * Options: --root <dir> (default: LUSIL_ROOT, else the current folder).
 * Settings come from lusil.config.mjs (defaultPipeline, locale, data paths).
 *
 * It imports only the image packages (sharp, exifr, piexifjs, get-rgba-palette),
 * so it runs where Studio's own packages aren't installed, such as Cloudflare Pages.
 */
import { relative, resolve } from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { createImagePipeline, processAllOriginals, writePhotos } from './lib/images.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args.splice(i, 2)[1];
};
const root = resolve(flag('--root') || process.env.LUSIL_ROOT || process.cwd());
const step = args[0] || 'all';
if (!['all', 'images', 'metadata'].includes(step)) {
  console.error(`Unknown step "${step}". Use images, metadata, or nothing for both.`);
  process.exit(2);
}

const config = await loadConfig(root, { adapter: false });
const pipeline = createImagePipeline({
  root,
  publicDir: config.publicDir,
  originalsDir: config.originalsDir,
  display: config.defaultPipeline.display,
  thumb: config.defaultPipeline.thumb,
  locale: config.locale,
  showLocations: config.showLocations,
});
const short = (path) => relative(root, path) || '.';
const progress = process.stdout.isTTY
  ? (line) => process.stdout.write(`\r  ${line}`.padEnd(80))
  : () => {};

if (step !== 'metadata') {
  const { found, created, skipped } = await processAllOriginals(pipeline, config.originalsDir, { log: progress });
  if (process.stdout.isTTY && found) process.stdout.write('\n');
  console.log(found
    ? `Originals: created ${created} images, ${skipped} already there (${short(config.originalsDir)}).`
    : `No originals in ${short(config.originalsDir)}.`);
}

if (step !== 'images') {
  const { photos, tags } = await writePhotos(pipeline, {
    photosPath: config.data.photos,
    overridesPath: config.data.overrides,
    taxonomyPath: config.data.taxonomy,
    log: progress,
  });
  if (process.stdout.isTTY && photos) process.stdout.write('\n');
  console.log(`Wrote ${photos} photos to ${short(config.data.photos)} (${tags} tags in ${short(config.data.taxonomy)}).`);
}
