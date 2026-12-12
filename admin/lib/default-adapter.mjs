import { createImagePipeline } from './images.mjs';

/**
 * The built-in pipeline (lib/images.mjs): a full-size and a grid-size JPEG per
 * original, an AVIF copy of each, and a photo entry with EXIF, colours,
 * histograms and a blurred placeholder. The site build runs the same code
 * (build.mjs), so a project only needs its own adapter if it has its own build.
 *
 * Adapter contract (all paths absolute unless noted):
 *   name                          string
 *   processOriginal(rel, {force}) create the derived files for originals/<rel>
 *   describe(rel, {overrides})    photo entry for originals/<rel>, or null
 *   key(rel)                      the entry's `smallFile` (public path, e.g. "/small/1/a.jpg")
 *   rel(key)                      inverse of key()
 *   previewPath(rel)              file used for previews, faces and similarity
 *   outputs(rel)                  every file processOriginal/describe create
 *   formatDate(date)              { date, time } display strings (optional)
 */
export function createDefaultAdapter(config) {
  const pipeline = createImagePipeline({
    root: config.root,
    publicDir: config.publicDir,
    originalsDir: config.originalsDir,
    display: config.defaultPipeline.display,
    thumb: config.defaultPipeline.thumb,
    locale: config.locale,
    showLocations: config.showLocations,
  });
  return {
    name: 'default',
    formatDate: pipeline.formatDate,
    key: pipeline.key,
    rel: pipeline.rel,
    previewPath: pipeline.previewPath,
    outputs: pipeline.outputs,
    processOriginal: pipeline.processOriginal,
    describe: pipeline.describe,
  };
}
