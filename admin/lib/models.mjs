import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** face-api.js weights (~22 MB) from the face-api repository. */
export const FACE_MODEL_BASE = 'https://raw.githubusercontent.com/vladmandic/face-api/master/model';
export const FACE_MODEL_FILES = [
  'ssd_mobilenetv1_model-weights_manifest.json',
  'ssd_mobilenetv1_model.bin',
  'face_landmark_68_model-weights_manifest.json',
  'face_landmark_68_model.bin',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model.bin',
];

export const faceModelsInstalled = (dir) => FACE_MODEL_FILES.every((f) => existsSync(join(dir, f)));

/** Downloads one URL to a file (atomic), reporting progress as (loaded, total). */
export async function download(url, target, onProgress = () => {}) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  let loaded = 0;
  const tmp = `${target}.part`;
  const body = Readable.fromWeb(response.body);
  body.on('data', (chunk) => {
    loaded += chunk.length;
    onProgress(loaded, total);
  });
  try {
    await pipeline(body, createWriteStream(tmp));
  } catch (error) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw error;
  }
  renameSync(tmp, target);
  return statSync(target).size;
}

/** @param onProgress (fraction 0–1) */
export async function downloadFaceModels(dir, onProgress = () => {}) {
  mkdirSync(dir, { recursive: true });
  for (const [i, file] of FACE_MODEL_FILES.entries()) {
    const target = join(dir, file);
    if (!existsSync(target)) {
      await download(`${FACE_MODEL_BASE}/${file}`, target, (loaded, total) => onProgress((i + (total ? loaded / total : 0)) / FACE_MODEL_FILES.length));
    }
    onProgress((i + 1) / FACE_MODEL_FILES.length);
  }
}

/** MobileNet v2 (1.0, 224) graph model from TF Hub, cached as the original files. */
export const MOBILENET_URL = 'https://tfhub.dev/google/imagenet/mobilenet_v2_100_224/classification/2';
export const mobileNetCached = (dir) => existsSync(join(dir, 'model.json'));

export async function downloadMobileNet(dir, onProgress = () => {}) {
  if (mobileNetCached(dir)) return;
  mkdirSync(dir, { recursive: true });
  const url = (path) => `${MOBILENET_URL}/${path}?tfjs-format=file`;
  const response = await fetch(url('model.json'), { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for model.json`);
  const manifest = await response.json();
  const paths = (manifest.weightsManifest || []).flatMap((g) => g.paths);
  for (const [i, path] of paths.entries()) {
    await download(url(path), join(dir, path), (loaded, total) => onProgress((i + (total ? loaded / total : 0)) / paths.length));
  }
  // model.json last, so a half-finished download never looks complete.
  writeFileSync(join(dir, 'model.json'), JSON.stringify(manifest));
}
