// Build a disposable site. No Studio, personal configuration, photos or edits.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { build, preview } from 'astro';

const examples = [
  ['2HFe1VFPlyQ', '1632335479115-1e3db2cdd262', 'Philip Ho', 'Snow above the lake', ['mountains', 'water']],
  ['5EZC6WCaxnI', '1770380683226-1a72998f01f4', 'Sergei Gussev', 'Pines on rolling hills', ['forest', 'hills']],
  ['1RGXbyZJkqo', '1622298522852-1433fa950fe8', 'Neil Xia', 'Lakeside meadow', ['water', 'hills']],
  ['Mu3AITJoswM', '1652673014312-db623059baec', 'Geoffrey Meyer', 'Clouds over the lake', ['water', 'mountains']],
  ['A6zEkm3Xne0', '1641282359484-d95b6590a6a2', 'Benaja Germann', 'Wooded hillside', ['forest', 'hills']],
  ['qEDFQSOwo7o', '1689628918978-6fd2ea8d81c1', 'Adam Davis', 'Mountain reflections', ['mountains', 'water']],
];

const source = fileURLToPath(new URL('../', import.meta.url));
const cache = join(source, '.lusil');
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, 'demo-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
for (const path of ['src', 'public/fonts', 'public/favicon.svg', 'public/_headers', 'astro.config.mjs', 'package.json']) {
  cpSync(join(source, path), join(root, path), {
    recursive: true,
    filter: file => file !== join(source, 'src/data'),
  });
}
writeFileSync(join(root, 'site.config.mjs'), "export default { name: 'Field Notes', url: 'https://demo.lusil.yeah.ac', showLocations: false, about: 'Field Notes is a demonstration of Lusil, an open-source photography gallery. Each photograph links to its creator on Unsplash.', links: [{ label: 'Made with Lusil', href: 'https://lusil.yeah.ac/' }], footer: 'Photography via Unsplash' };\n");
const photos = examples.map(([id, image, author, caption, Keywords]) => {
  const url = w => `https://images.unsplash.com/photo-${image}?fit=crop&w=${w}&h=${w * 2 / 3}&q=85&fm=jpg`;
  return {
    id, slug: id, file: url(2400), smallFile: url(900), fileWidth: 2400, smallWidth: 900,
    ExifImageWidth: 2400, ExifImageHeight: 1600, colors: [], Keywords,
    ImageDescription: `${caption} — ${author} / Unsplash`,
    unsplashId: id,
  };
});
// Prefer local images. A proxy or an offline terminal may block the CDN
// even when the browser can access it.
if (!process.argv.includes('--check') && !process.argv.includes('--export')) {
  const { default: sharp } = await import('sharp');
  mkdirSync(join(root, 'public/demo'));
  await Promise.all(photos.map(async photo => {
    try {
      const response = await fetch(photo.file, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      for (const [field, width] of [['file', 2400], ['smallFile', 900]]) {
        const path = `/demo/${photo.id}-${width}.jpg`;
        await sharp(bytes).resize(width, width * 2 / 3).jpeg({ quality: 88 }).toFile(join(root, 'public', path));
        photo[field] = path;
      }
    } catch (error) {
      console.warn(`${photo.id}: ${error.message}. Loading from Unsplash in the browser.`);
    }
  }));
}
mkdirSync(join(root, 'src/data'));
writeFileSync(join(root, 'src/data/photos.json'), JSON.stringify(photos));
const options = { root, logLevel: 'warn' };
await build(options);
const index = JSON.parse(readFileSync(join(root, 'dist/search-index.json'), 'utf8'));
assert.deepEqual(index.map(entry => entry.slug), photos.map(photo => photo.slug));
for (const photo of photos) {
  const page = readFileSync(join(root, 'dist/photo', photo.slug, 'index.html'), 'utf8');
  assert.ok(page.includes(`https://unsplash.com/photos/${photo.id}`));
}
console.log(`Built ${photos.length} demo pages with Unsplash credits.`);
if (process.argv.includes('--export')) {
  const output = join(source, 'dist-demo');
  rmSync(output, { recursive: true, force: true });
  cpSync(join(root, 'dist'), output, { recursive: true });
} else if (!process.argv.includes('--check')) {
  const server = await preview(options);
  console.log(`Demo at http://localhost:${server.port}/ — press Ctrl+C to stop.`);
  process.once('SIGINT', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
}
