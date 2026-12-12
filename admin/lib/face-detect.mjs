import sharp from 'sharp';
import faceapi from '@vladmandic/face-api/dist/face-api.node-wasm.js';

/** Face detection + 128-d descriptors (face-api.js, WASM backend). Boxes are fractions of the EXIF-rotated image. */
export const MIN_FACE_CONFIDENCE = 0.5;

let modelsLoaded = false;
export async function loadFaceModels(dir) {
  if (modelsLoaded) return;
  await faceapi.tf.setBackend('wasm');
  await faceapi.tf.ready();
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(dir);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(dir);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(dir);
  modelsLoaded = true;
}

/** Faces in one image: boxes are fractions of the (EXIF-rotated) image. */
export async function detectFaces(imagePath) {
  const { data, info } = await sharp(imagePath).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const tensor = faceapi.tf.tensor3d(new Uint8Array(data), [info.height, info.width, info.channels], 'int32');
  try {
    const detections = await faceapi
      .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: MIN_FACE_CONFIDENCE }))
      .withFaceLandmarks()
      .withFaceDescriptors();
    return detections.map((d) => {
      const box = d.detection.box;
      return {
        box: {
          x: +(box.x / info.width).toFixed(4),
          y: +(box.y / info.height).toFixed(4),
          w: +(box.width / info.width).toFixed(4),
          h: +(box.height / info.height).toFixed(4),
        },
        score: +d.detection.score.toFixed(3),
        descriptor: Array.from(d.descriptor, (v) => +v.toFixed(5)),
      };
    });
  } finally {
    tensor.dispose();
  }
}
