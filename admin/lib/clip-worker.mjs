/**
 * CLIP worker (child process): image and text embeddings in one shared space,
 * via transformers.js (ONNX, runs locally). The model is downloaded once from
 * Hugging Face into the local cache, and only when the user asks for it.
 *
 * Messages in:  init { model, cacheDir, allowDownload } | image { reqId, path } | text { reqId, texts }
 * Messages out: status | progress | result | error
 */
import sharp from 'sharp';
import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
} from '@huggingface/transformers';

const send = (m) => process.send?.(m);
let processor;
let vision;
let tokenizer;
let textModel;

const normalise = (data) => {
  let n = 0;
  for (const v of data) n += v * v;
  n = Math.sqrt(n) || 1;
  return Array.from(data, (v) => +(v / n).toFixed(6));
};

async function init({ model, cacheDir, allowDownload }) {
  env.cacheDir = cacheDir;
  env.allowRemoteModels = Boolean(allowDownload);
  env.allowLocalModels = true;
  const progress_callback = (p) => {
    if (p.status === 'progress') send({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
  };
  send({ type: 'status', state: 'loading' });
  processor = await AutoProcessor.from_pretrained(model, { progress_callback });
  vision = await CLIPVisionModelWithProjection.from_pretrained(model, { progress_callback, dtype: 'q8' });
  tokenizer = await AutoTokenizer.from_pretrained(model, { progress_callback });
  textModel = await CLIPTextModelWithProjection.from_pretrained(model, { progress_callback, dtype: 'q8' });
  send({ type: 'status', state: 'ready' });
}

async function imageEmbedding(path) {
  const { data, info } = await sharp(path).rotate().resize(256, 256, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = new RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
  const inputs = await processor(image);
  const { image_embeds } = await vision(inputs);
  return normalise(image_embeds.data);
}

async function textEmbeddings(texts) {
  const inputs = tokenizer(texts, { padding: true, truncation: true });
  const { text_embeds } = await textModel(inputs);
  const dim = text_embeds.dims[1];
  return texts.map((_, i) => normalise(text_embeds.data.slice(i * dim, (i + 1) * dim)));
}

let chain = Promise.resolve();
process.on('message', (m) => {
  chain = chain.then(async () => {
    try {
      if (m.type === 'init') await init(m);
      else if (m.type === 'image') send({ type: 'result', reqId: m.reqId, vector: await imageEmbedding(m.path) });
      else if (m.type === 'text') send({ type: 'result', reqId: m.reqId, vectors: await textEmbeddings(m.texts) });
    } catch (error) {
      send({ type: 'error', reqId: m.reqId, message: error instanceof Error ? error.message : String(error) });
      if (m.type === 'init') send({ type: 'status', state: 'error', message: error.message });
    }
  });
});
process.on('disconnect', () => process.exit(0));
