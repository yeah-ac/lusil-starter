import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import piexif from 'piexifjs';
import { visiblePhotos } from './publication.mjs';

const read = (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;

// Keep pixels, ICC profile and display orientation. Discard EXIF (including
// GPS and the embedded thumbnail) on the deployment copy only.
export function copyPhoto(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  if (/\.avif$/i.test(from)) return copyFileSync(from, to);
  const bytes = readFileSync(from);
  if (bytes[0] !== 255 || bytes[1] !== 216) return copyFileSync(from, to);
  const jpeg = bytes.toString('binary');
  if (!jpeg.includes('Exif\0\0')) return copyFileSync(from, to);
  const orientation = piexif.load(jpeg)['0th'][piexif.ImageIFD.Orientation];
  let clean = piexif.remove(jpeg);
  if (orientation > 1) {
    clean = piexif.insert(piexif.dump({ '0th': { [piexif.ImageIFD.Orientation]: orientation } }), clean);
  }
  writeFileSync(to, Buffer.from(clean, 'binary'));
}

export function buildPublic(root, output, site) {
  const dir = fileURLToPath(output);
  const source = join(root, 'public');
  const data = join(root, 'src/data');
  const entries = visiblePhotos(read(join(data, 'photos.json'), []), read(join(data, 'studio.json'), {}));
  const allowed = new Set(entries.flatMap(p => [p.file, p.smallFile, p.avif, p.smallAvif]));
  const media = new Set(['small', 'photography']);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === 'original' || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const from = join(source, entry.name);
    if (!media.has(entry.name)) {
      cpSync(from, join(dir, entry.name), { recursive: true });
      continue;
    }
    if (site.imageBaseUrl) continue;
    for (const name of readdirSync(from, { recursive: true })) {
      const file = join(from, name);
      const path = relative(source, file).split(sep).join('/');
      if (allowed.has('/' + path)) copyPhoto(file, join(dir, path));
    }
  }

  if (!site.url) return;
  const base = new URL(site.url).origin;
  const pages = readdirSync(dir, { recursive: true }).filter(p => /(^|[\\/])index\.html$/.test(p));
  const urls = pages.sort().map(p => {
    const path = p.split(sep).slice(0, -1).map(s => encodeURIComponent(s)).join('/');
    return '<url><loc>' + base + '/' + (path ? path + '/' : '') + '</loc></url>';
  });
  writeFileSync(join(dir, 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.join('\n') + '\n</urlset>\n');
  writeFileSync(join(dir, 'robots.txt'), 'User-agent: *\nAllow: /\nSitemap: ' + base + '/sitemap.xml\n');
}
