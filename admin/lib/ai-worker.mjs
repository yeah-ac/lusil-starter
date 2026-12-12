/**
 * Analysis worker (one of a small pool). Stateless: each task asks for faces,
 * an embedding, or both, and models are loaded only when first needed.
 * Models are read from disk only (the server downloads them).
 *
 * In:  init | analyse { reqId, key, id, imagePath, faces, embed }
 * Out: status | result { reqId, key, id, result } | error
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import sharp from 'sharp';
import * as tf from '@tensorflow/tfjs';
import * as mobilenet from '@tensorflow-models/mobilenet';
import { detectFaces, loadFaceModels } from './face-detect.mjs';

const modelsDir = process.env.LUSIL_STUDIO_MODELS;
const cacheDir = process.env.LUSIL_STUDIO_MOBILENET;
const IMAGE_SIZE = 224;
const send = (m) => process.send?.(m);

let faceReady = null;
let model = null;
let modelError = null;

const faceModelsInstalled = () => existsSync(join(modelsDir, 'ssd_mobilenetv1_model-weights_manifest.json'));

function ensureFaces() {
  if (!faceModelsInstalled()) return Promise.resolve(false);
  faceReady ??= loadFaceModels(modelsDir).then(() => true);
  return faceReady;
}

async function ensureModel() {
  if (model) return model;
  if (modelError) throw new Error(modelError);
  const local = cacheDir && join(cacheDir, 'model.json');
  // Downloaded by the server's downloads manager (assets.mjs → models.mjs); never fetched from here.
  if (!local || !existsSync(local)) throw new Error('Photo similarity isn’t downloaded.');
  try {
    await tf.setBackend('wasm');
    await tf.ready();
    const { weightsManifest, ...graph } = JSON.parse(readFileSync(local, 'utf8'));
    const bytes = Buffer.concat(weightsManifest.flatMap(group => group.paths.map(name => {
      if (basename(name) !== name) throw new Error('Invalid model shard name');
      return readFileSync(join(cacheDir, name));
    })));
    const modelUrl = tf.io.fromMemory({
      ...graph,
      weightSpecs: weightsManifest.flatMap(group => group.weights),
      weightData: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    });
    model = await mobilenet.load({ version: 2, alpha: 1.0, modelUrl, inputRange: [0, 1] });
  } catch (error) {
    modelError = `Couldn’t load the similarity model: ${error.message}`;
    throw new Error(modelError);
  }
  return model;
}

async function embed(imagePath) {
  const net = await ensureModel();
  const buffer = await sharp(imagePath).rotate().resize(IMAGE_SIZE, IMAGE_SIZE, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  // MobileNet takes 0–255 pixel values and normalises them itself.
  const input = tf.tensor4d(Float32Array.from(buffer), [1, IMAGE_SIZE, IMAGE_SIZE, 3]);
  let output;
  try {
    output = net.infer(input, true);
    return Array.from(await output.data(), v => +v.toFixed(5));
  } finally {
    input.dispose();
    output?.dispose();
  }
}

async function analyse({ reqId, key, id, imagePath, faces, embed: wantEmbed }) {
  const result = {};
  if (faces && (await ensureFaces())) result.faces = await detectFaces(imagePath);
  if (wantEmbed) result.embedding = await embed(imagePath);
  send({ type: 'result', reqId, key, id, result });
}

let chain = Promise.resolve();
process.on('message', (m) => {
  chain = chain.then(async () => {
    try {
      if (m.type === 'init') send({ type: 'status', state: 'ready', faceModels: faceModelsInstalled() });
      else if (m.type === 'analyse') await analyse(m);
    } catch (error) {
      send({ type: 'error', reqId: m.reqId, key: m.key, message: error instanceof Error ? error.message : String(error) });
    }
  });
});
process.on('disconnect', () => process.exit(0));
