import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createImagePipeline, writePhotos } from '../admin/lib/images.mjs';
import { readGps } from '../admin/lib/privacy.mjs';
import { publicPhoto, visiblePhotos } from '../src/utils/publication.mjs';

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'gallery test '));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

async function fixture(t) {
  const root = temporary(t);
  const publicDir = join(root, 'public');
  const originalsDir = join(publicDir, 'original');
  const pipeline = createImagePipeline({ root, publicDir, originalsDir, showLocations: false });
  const rel = 'one/frame.JPG';
  const original = join(originalsDir, rel);
  const photosPath = join(root, 'photos.json');
  const build = () => writePhotos(pipeline, {
    photosPath, taxonomyPath: join(root, 'tags.json'), overridesPath: join(root, 'edits.json'), log() {},
  });
  mkdirSync(join(originalsDir, 'one'), { recursive: true });
  await sharp({ create: { width: 96, height: 64, channels: 3, background: '#347ab1' } })
    .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '1/1 0/1 0/1' } })
    .jpeg().toFile(original);
  await pipeline.processOriginal(rel);
  await build();
  return { root, pipeline, original, rel, photosPath, build, outputs: pipeline.outputs(rel) };
}

test('private originals retain GPS while derivatives and metadata omit it', async t => {
  const { original, outputs, photosPath } = await fixture(t);
  assert.ok(await readGps(original));
  for (const file of outputs) assert.equal(await readGps(file), null);
  const [photo] = JSON.parse(readFileSync(photosPath));
  assert.equal(photo.latitude, '');
  assert.equal(photo.longitude, '');
  assert.ok(photo.colors.length > 0 && photo.colors.every(c => /^#[0-9a-f]{6}$/.test(c)));
  assert.equal(photo.histograms.length, 3);
  for (const channel of photo.histograms) {
    assert.equal(channel.length, 256);
    assert.equal(channel.reduce((a, b) => a + b), 96 * 64);
  }
});

test('failed regeneration keeps working copies and cleans temporary files', async t => {
  const { root, original, pipeline, rel, outputs } = await fixture(t);
  const previous = outputs.map(path => readFileSync(path));
  writeFileSync(original, 'unreadable');
  await assert.rejects(pipeline.processOriginal(rel, { force: true }));
  assert.deepEqual(outputs.map(path => readFileSync(path)), previous);
  assert.ok(!readdirSync(root, { recursive: true }).some(name => name.endsWith('.tmp')));
});

test('reprocessing updates JPEG and AVIF and repairs interrupted outputs', async t => {
  const { original, pipeline, rel, outputs, build } = await fixture(t);
  await sharp({ create: { width: 70, height: 40, channels: 3, background: 'red' } }).jpeg().toFile(original);
  await pipeline.processOriginal(rel, { force: true });
  for (const path of outputs) assert.equal((await sharp(path).metadata()).width, 70);
  writeFileSync(outputs[0], '');
  writeFileSync(outputs[3], '');
  await pipeline.processOriginal(rel);
  await build();
  for (const path of outputs) assert.equal((await sharp(path).metadata()).width, 70);
});

test('a broken display photo or conflicting route cannot truncate the last good index', async t => {
  const { photosPath, outputs, build } = await fixture(t);
  const index = readFileSync(photosPath);
  rmSync(outputs[1]);
  await assert.rejects(build(), /one\/frame.JPG/);
  assert.deepEqual(readFileSync(photosPath), index);
  writeFileSync(outputs[0].replace('.JPG', '.jpeg'), readFileSync(outputs[0]));
  await assert.rejects(build(), /collision/);
  assert.deepEqual(readFileSync(photosPath), index);
});

test('publication filters private photos before applying the CDN address', () => {
  const photo = { smallFile: '/small/one/photo.jpg', latitude: 51, longitude: 1 };
  const photos = [photo, { hidden: true }, { smallFile: '/small/reject.jpg' }];
  const studio = { flags: { '/small/reject.jpg': 'reject' } };
  assert.deepEqual(visiblePhotos(photos, studio), [photo]);
  const published = publicPhoto(photo, { imageBaseUrl: 'https://cdn.example.com/images/', showLocations: false });
  assert.equal(published.smallFile, 'https://cdn.example.com/images/small/one/photo.jpg');
  assert.equal(published.localKey, photo.smallFile);
  assert.equal(published.latitude, '');
  assert.equal(photo.latitude, 51);
});

const exporter = 'tools/export-starter.mjs';
if (existsSync(exporter)) test('starter refresh preserves unrelated files and refuses local changes', t => {
  const target = temporary(t);
  const run = (...args) => execFileSync(process.execPath, [exporter, target, ...args], { stdio: 'pipe' });
  run();
  assert.ok(!existsSync(join(target, 'src/data')));
  assert.ok(!existsSync(join(target, 'public/original')));
  const extra = join(target, 'notes.txt');
  writeFileSync(extra, 'private');
  run('--force');
  assert.equal(readFileSync(extra, 'utf8'), 'private');
  const config = join(target, 'site.config.mjs');
  writeFileSync(config, 'customised');
  assert.throws(() => run('--force'), /Local changes/);
  assert.equal(readFileSync(config, 'utf8'), 'customised');
});
