import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { copyPhoto } from './build-public.mjs';
import { visiblePhotos, publicPhoto } from './publication.mjs';

const run = promisify(execFile);

// The caller commits the returned catalogue only after every upload succeeds.
// Never sync the entire public tree or delete existing objects.
export async function publishImages({ store, selected, site, upload = uploadFolder }) {
  const root = realpathSync(store.config.publicDir);
  const known = store.git.published ?? new Map();
  // A deployment clone has a catalogue but no local collection. Never replace
  // it with a partial catalogue when publishing from the wrong checkout.
  for (const [key, entry] of known) {
    if (store.byKey.has(key) || store.overrides[entry.id]?.hidden) continue;
    const discarded = join(store.config.originalsDir, '.discarded', store.adapter.rel(key));
    if (!existsSync(discarded)) throw new Error('Missing local photo ' + key + '. Publish from the editing checkout.');
  }
  const staging = mkdtempSync(join(tmpdir(), 'gallery-images-'));
  const catalog = [];
  let count = 0;
  try {
    for (const photo of visiblePhotos(store.photos, store.studio)) {
      const key = photo.smallFile;
      const previous = known.get(key);
      if (!previous && !selected.has(key)) continue;
      const entry = publicPhoto(photo, { ...site, imageBaseUrl: '' });
      catalog.push(entry);
      if (previous && JSON.stringify(entry) === JSON.stringify(previous)) continue;
      for (const field of ['file', 'smallFile', 'avif', 'smallAvif']) {
        const path = entry[field];
        if (!path) continue;
        if (!/^\/(small|photography)\//.test(path) || path.includes('\\') || path.split('/').includes('..')) {
          throw new Error('Invalid public image path: ' + path);
        }
        const file = realpathSync(join(root, path));
        if (!file.startsWith(join(root, path.split('/')[1]) + sep)) throw new Error('Image outside the published folder');
        copyPhoto(file, join(staging, path));
        count++;
      }
    }
    if (count) await upload(staging);
    return catalog;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function uploadFolder(folder) {
  const bucket = process.env.LUSIL_S3_URI;
  if (!bucket?.startsWith('s3://')) throw new Error('Set LUSIL_S3_URI to the bucket and prefix for imageBaseUrl.');
  const args = ['s3', 'cp', folder, bucket, '--recursive', '--only-show-errors'];
  if (process.env.LUSIL_S3_ENDPOINT) args.push('--endpoint-url', process.env.LUSIL_S3_ENDPOINT);
  await run('aws', args);
}
