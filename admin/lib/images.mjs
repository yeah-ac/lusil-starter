import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import sharp from 'sharp';
import { readGps, stripJpegGps } from './privacy.mjs';
import palette from 'get-rgba-palette';
import { randomUUID } from 'node:crypto';
import { readJson, writeJsonAtomic } from './files.mjs';

/**
 * The image pipeline: the resized copies of each original and its photos.json
 * entry (EXIF, colours, histograms, a blurred placeholder). Studio's default
 * adapter and the site build (admin/build.mjs) both run this code, so what
 * Studio shows is exactly what the build publishes.
 *
 * It needs only sharp, exifr, piexifjs and get-rgba-palette, so a site build
 * can run it without Studio's machine-learning packages.
 *
 * For each original <album>/<name>.jpg it writes
 *   <display.dir>/<album>/<name>.jpg   full size, display.width wide (the full-quality version)
 *   <thumb.dir>/<album>/<name>.jpg     grid size, thumb.width wide
 * and an AVIF copy of each next to it.
 */

export const IMAGE = /\.(jpg|jpeg|png)$/i;

export const PIPELINE_DEFAULTS = {
  display: { dir: 'public/photography', width: 3200, quality: 90, avif: 68 },
  thumb: { dir: 'public/small', width: 1200, quality: 60, avif: 55 },
};

/** A 0-byte output (an interrupted encode) counts as missing, so it gets rebuilt. */
const needsFile = (path) => !existsSync(path) || statSync(path).size === 0;

// Keep the previous copy usable until encoding and privacy checks succeed.
async function replaceImage(target, encode) {
  const temp = join(dirname(target), '.gallery-' + randomUUID() + '.tmp');
  try {
    await encode(temp);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function encodeAvif(source, target, quality) {
  await replaceImage(target, temp => sharp(source).autoOrient().avif({ quality, effort: 2 }).toFile(temp));
}

// One native decode supplies both the full histogram and a bounded colour sample.
async function analysePixels(buffer) {
  const rgba = await sharp(buffer).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const histograms = Array.from({ length: 3 }, () => Array(256).fill(0));
  const [red, green, blue] = histograms;
  for (let i = 0; i < rgba.length; i += 4) {
    red[rgba[i]]++;
    green[rgba[i + 1]]++;
    blue[rgba[i + 2]]++;
  }
  const stride = Math.max(10, Math.ceil(rgba.length / (4 * 100000)));
  const colors = palette(rgba, 5, stride).map(rgb => '#' + Buffer.from(rgb).toString('hex'));
  return { histograms, colors };
}

/** Width as displayed, from sharp metadata (EXIF orientations 5-8 swap the axes). */
const displayWidth = (meta) =>
  meta?.width ? ((meta.orientation || 1) >= 5 ? meta.height : meta.width) : undefined;

let exifrPromise;
const loadExifr = () => (exifrPromise ??= import('exifr/dist/full.esm.mjs').then((m) => m.default || m));

const toPosix = (path) => path.split('\\').join('/');

/** Display strings for a capture date. */
export function formatPhotoDate(d, locale = 'en-GB') {
  return {
    date: d
      ? d.toLocaleDateString(locale, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : '',
    time: d ? d.toLocaleTimeString(locale) : '',
  };
}

/**
 * @param {object} options
 * @param {string} options.root        project root
 * @param {string} options.publicDir   absolute; entry paths ("/small/1/a.jpg") are relative to it
 * @param {string} options.originalsDir absolute; one sub-folder per album
 * @param {object} [options.display]   { dir, width, quality, avif } (dir relative to root)
 * @param {object} [options.thumb]     { dir, width, quality, avif }
 * @param {string} [options.locale]    for the date and time strings
 */
export function createImagePipeline({ root, publicDir, originalsDir, display = {}, thumb = {}, locale = 'en-GB', showLocations = true }) {
  const sizes = {
    display: { ...PIPELINE_DEFAULTS.display, ...display },
    thumb: { ...PIPELINE_DEFAULTS.thumb, ...thumb },
  };
  const displayDir = resolve(root, sizes.display.dir);
  const thumbDir = resolve(root, sizes.thumb.dir);
  const publicPath = (abs) => `/${toPosix(relative(publicDir, abs))}`;
  const stem = (rel) => rel.replace(IMAGE, '');
  const formatDate = (d) => formatPhotoDate(d, locale);

  /** Creates the display and thumbnail JPEGs for originals/<rel>. Existing ones are kept unless `force`. */
  async function processOriginal(rel, { force = false } = {}) {
    const file = join(originalsDir, rel);
    let created = 0;
    let skipped = 0;
    for (const [dir, size] of [[displayDir, sizes.display], [thumbDir, sizes.thumb]]) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      if (force || needsFile(target)) {
        await replaceImage(target, async temp => {
          await sharp(file)
            .resize(size.width, null, { withoutEnlargement: true })
            .withMetadata()
            .jpeg({ quality: size.quality })
            .toFile(temp);
          if (!showLocations) {
            stripJpegGps(temp);
            if (await readGps(temp)) throw new Error('Could not remove GPS data from ' + rel);
          }
          // Replacing a JPEG must also refresh its matching browser source.
          const avif = join(dir, stem(rel) + '.avif');
          if (existsSync(avif)) await encodeAvif(temp, avif, size.avif);
        });
        created++;
      } else {
        skipped++;
      }
    }
    return { created, skipped, photoPath: join(displayDir, rel), smallPath: join(thumbDir, rel) };
  }

  /**
   * The photos.json entry for <thumb.dir>/<rel>, with `overrides[id]` spread on
   * top, or throws on failure. Also writes the AVIF copies if
   * they're missing. Pass `{ overrides: {} }` for the values in the file itself.
   */
  async function describe(rel, { overrides = {} } = {}) {
    rel = toPosix(rel);
    const filePath = join(thumbDir, rel);
    const id = stem(rel);
    const slug = id.replace(/\//g, '-');
    const photographyFile = publicPath(join(displayDir, rel));
    const smallFile = publicPath(filePath);

    // AVIF copies. Browsers without AVIF get the JPEGs, so no WebP copies are kept
    // (they were a third full-size copy of every photo in git).
    const photographyAvif = publicPath(join(displayDir, `${id}.avif`));
    const smallAvif = publicPath(join(thumbDir, `${id}.avif`));

    try {
      const exifr = await loadExifr();
      const fileBuffer = readFileSync(filePath);

      const parse = (await exifr.parse(fileBuffer, { iptc: true })) ?? {};

      const gps = await exifr.gps(fileBuffer).catch(() => null);

      // EXIF orientations 5-8 are displayed rotated a quarter turn, so the stored
      // width and height are the wrong way round for layout.
      const smallMeta = await sharp(fileBuffer).metadata();
      const rotated = (smallMeta.orientation || 1) >= 5;

      // A tiny blurred placeholder, shown while the photo loads.
      let lqip = '';
      try {
        const lqipBuffer = await sharp(fileBuffer)
          .autoOrient()
          .resize(20, null, { withoutEnlargement: true })
          .blur(2)
          .jpeg({ quality: 30 })
          .toBuffer();
        lqip = `data:image/jpeg;base64,${lqipBuffer.toString('base64')}`;
      } catch (e) {
        console.warn(`  LQIP warning for ${rel}: ${e.message}`);
      }

      // AVIF copy of the display image. The qualities are the lowest that matched
      // or beat the sharp 0.34 output on every sample tested (SSIM, and PSNR for
      // the full size), so new photos are never lower quality than older ones.
      const photoSrc = join(displayDir, rel);
      const fileWidth = displayWidth(await sharp(photoSrc).metadata());
      const photoAvifPath = join(displayDir, id + '.avif');
      if (needsFile(photoAvifPath)) await encodeAvif(photoSrc, photoAvifPath, sizes.display.avif);
      const smallAvifPath = join(thumbDir, id + '.avif');
      if (needsFile(smallAvifPath)) await encodeAvif(fileBuffer, smallAvifPath, sizes.thumb.avif);

      const { histograms, colors } = await analysePixels(fileBuffer);
      const captured = parse.CreateDate ?? parse.DateTimeOriginal;
      const d = captured && Number.isFinite(+new Date(captured)) ? new Date(captured) : null;
      const { date, time } = formatDate(d);

      const keywords = Array.isArray(parse.Keywords) ? parse.Keywords : parse.Keywords ? [parse.Keywords] : [];

      return {
        id,
        slug,
        file: photographyFile,
        smallFile,
        lqip,
        avif: photographyAvif,
        smallAvif,
        date,
        time,
        colors,
        histograms,
        latitude: gps?.latitude ?? '',
        longitude: gps?.longitude ?? '',
        // Pixel widths of the served files as displayed, for responsive srcsets.
        smallWidth: displayWidth(smallMeta),
        fileWidth,
        ExifImageWidth: (rotated ? parse.ExifImageHeight : parse.ExifImageWidth) || displayWidth(smallMeta),
        ExifImageHeight: (rotated ? parse.ExifImageWidth : parse.ExifImageHeight) || (rotated ? smallMeta.width : smallMeta.height),
        Make: parse.Make ?? '',
        Model: parse.Model ?? '',
        ISO: parse.ISO ?? '',
        ApertureValue: parse.ApertureValue ?? 0,
        ExposureTime: parse.ExposureTime ?? 0,
        FocalLength: parse.FocalLength ?? 0,
        FNumber: parse.FNumber ?? 0,
        ExposureProgram: parse.ExposureProgram ?? '',
        MeteringMode: parse.MeteringMode ?? '',
        WhiteBalance: parse.WhiteBalance ?? '',
        XResolution: parse.XResolution ?? 0,
        YResolution: parse.YResolution ?? 0,
        Keywords: keywords,
        ImageDescription: parse.ImageDescription ?? '',
        CreateDate: d?.toISOString() ?? '',
        ...(overrides[id] || {}),
      };
    } catch (error) {
      throw new Error(`Could not process ${rel}: ${error.message}`, { cause: error });
    }
  }

  return {
    sizes,
    displayDir,
    thumbDir,
    formatDate,
    processOriginal,
    describe,
    key: (rel) => publicPath(join(thumbDir, rel)),
    rel: (key) => toPosix(relative(thumbDir, join(publicDir, key))),
    previewPath: (rel) => join(thumbDir, rel),
    outputs: (rel) => [
      join(thumbDir, rel),
      join(displayDir, rel),
      join(thumbDir, `${stem(rel)}.avif`),
      join(displayDir, `${stem(rel)}.avif`),
    ],
  };
}

/** Image files under `dir`, relative to it, skipping dot-folders. Extensions match in any case. */
export function listImages(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map((rel) => toPosix(String(rel)))
    .filter((rel) => IMAGE.test(rel) && !rel.split('/').some((part) => part.startsWith('.')))
    .sort();
}

/** Newest first; photos taken in the same second keep a fixed order, so builds repeat exactly. */
export function byDateNewestFirst(a, b) {
  if (a.CreateDate !== b.CreateDate) {
    if (!a.CreateDate) return 1;
    if (!b.CreateDate) return -1;
    const diff = new Date(b.CreateDate).getTime() - new Date(a.CreateDate).getTime();
    if (diff) return diff;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Resizes every original that has no copies yet.
 * @returns {Promise<{ found: number, created: number, skipped: number }>}
 */
export async function processAllOriginals(pipeline, originalsDir, { log = console.log } = {}) {
  const originals = listImages(originalsDir);
  let created = 0;
  let skipped = 0;
  for (const [i, rel] of originals.entries()) {
    log(`Processing ${i + 1}/${originals.length}: ${rel}`);
    const result = await pipeline.processOriginal(rel);
    created += result.created;
    skipped += result.skipped;
  }
  return { found: originals.length, created, skipped };
}

/**
 * Describes every thumbnail and writes photos.json (newest first, without
 * photos marked `hidden` in the overrides), and adds any new tags to the
 * taxonomy. This is what the site build runs.
 */
export async function writePhotos(pipeline, { photosPath, overridesPath, taxonomyPath, concurrency = 8, log = console.log }) {
  const overrides = readJson(overridesPath, {});
  const files = listImages(pipeline.thumbDir);
  const results = [];
  const slugs = new Map();
  for (const rel of files) {
    const slug = rel.replace(IMAGE, '').replaceAll('/', '-');
    if (slugs.has(slug)) throw new Error(`Photo URL collision: ${slugs.get(slug)} and ${rel}. Rename one before building.`);
    slugs.set(slug, rel);
  }
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const rel = files[next++];
      log(`Processing ${next}/${files.length}: ${rel}`);
      const entry = await pipeline.describe(rel, { overrides });
      // `hidden: true` in the overrides keeps a photo off the site without deleting it.
      if (entry && !entry.hidden) results.push(entry);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  results.sort(byDateNewestFirst);

  const taxonomy = readJson(taxonomyPath, { tags: [] });
  taxonomy.tags = [...new Set([...(taxonomy.tags || []), ...results.flatMap((r) => r.Keywords)])].sort();

  writeJsonAtomic(taxonomyPath, taxonomy);
  writeJsonAtomic(photosPath, results);
  return { photos: results.length, tags: taxonomy.tags.length };
}
