import { execFile } from 'node:child_process';
import { open, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);

// Never hand arbitrary uploads to an external decoder based only on the name.
export async function convertHeif(source, destination) {
  const file = await open(source, 'r');
  const header = Buffer.alloc(32);
  try { await file.read(header); } finally { await file.close(); }
  if (header.toString('ascii', 4, 8) !== 'ftyp' || !/^(heic|heix|hevc|hevx|mif1|msf1)$/.test(header.toString('ascii', 8, 12))) {
    throw new Error('This is not a recognised HEIC or HEIF file.');
  }
  const decoders = [
    () => sharp(source).withMetadata().jpeg({ quality: 98 }).toFile(destination),
    ...(process.platform === 'darwin' ? [
      () => run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', 'best', source, '--out', destination], { timeout: 60000 }),
    ] : []),
    () => run('magick', ['heic:' + source + '[0]', '-quality', '98', 'jpeg:' + destination], { timeout: 60000 }),
  ];
  for (const decode of decoders) {
    try {
      await decode();
      if ((await sharp(destination).metadata()).format === 'jpeg') return;
    } catch { /* Try the next installed codec. */ }
    await rm(destination, { force: true });
  }
  throw new Error('Could not decode HEIC. Install ImageMagick with HEIC support or export a JPEG.');
}
