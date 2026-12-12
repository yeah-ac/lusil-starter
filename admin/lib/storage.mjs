import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Limits the Storage panel measures against. Override any of them with
 * `limits` in lusil.config.mjs.
 *   deployFiles   files one deploy may hold (Cloudflare Pages free plan: 20,000)
 *   repoBytes     size the git host asks repositories to stay under (GitHub: 5 GB)
 *   pagesPerPhoto pages the site builds for each photo
 *   otherFiles    other files in a deploy (tag pages, CSS, icons); null = tags + 50
 */
export const STORAGE_LIMITS = {
  deployFiles: 20000,
  repoBytes: 5 * 1024 ** 3,
  pagesPerPhoto: 1,
  otherFiles: null,
};

async function gitBytes(root) {
  try {
    const { stdout } = await run('git', ['count-objects', '-v'], { cwd: root });
    const kv = Object.fromEntries(stdout.trim().split('\n').map((line) => line.split(': ')));
    return (Number(kv['size-pack'] || 0) + Number(kv.size || 0)) * 1024;
  } catch {
    return null;
  }
}

function folderSize(dir) {
  const total = { files: 0, bytes: 0 };
  if (!existsSync(dir)) return total;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue; // .discarded, .DS_Store
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) {
        total.files += 1;
        total.bytes += statSync(path).size;
      }
    }
  }
  return total;
}

/**
 * What the site costs in storage today and how much room is left: the git
 * repository against the host's recommended size, the published image files and
 * the deploy's file limit (with the number of photos that still fit), and the
 * originals, which only live on this computer unless a backup is set up.
 */
export async function storageReport({ config, store, backupConfigured }) {
  const limits = { ...STORAGE_LIMITS, ...(config.limits || {}) };
  const adapter = config.adapter;
  const photos = store.photos.filter((entry) => !entry.hidden && store.studio.flags[entry.smallFile] !== 'reject');

  const published = { files: 0, bytes: 0, byType: {} };
  let outputsPerPhoto = 0;
  for (const entry of photos) {
    const outputs = [...new Set(adapter.outputs(adapter.rel(entry.smallFile)))];
    outputsPerPhoto = Math.max(outputsPerPhoto, outputs.length);
    for (const path of outputs) {
      if (!existsSync(path)) continue;
      const bytes = statSync(path).size;
      const ext = extname(path).slice(1).toLowerCase();
      const type = ext === 'jpg' ? 'jpeg' : ext || 'other';
      published.files += 1;
      published.bytes += bytes;
      published.byType[type] ??= { files: 0, bytes: 0 };
      published.byType[type].files += 1;
      published.byType[type].bytes += bytes;
    }
  }

  const otherFiles = limits.otherFiles ?? (store.taxonomy?.tags?.length || 0) + 50;
  const used = (config.objectStorage ? 0 : published.files) + photos.length * limits.pagesPerPhoto + otherFiles;
  const filesPerPhoto = (config.objectStorage ? 0 : outputsPerPhoto || 1) + limits.pagesPerPhoto;

  return {
    photos: photos.length,
    repo: { bytes: await gitBytes(config.root), limit: limits.repoBytes },
    published,
    deploy: {
      used,
      limit: limits.deployFiles,
      filesPerPhoto,
      otherFiles,
      photosLeft: Math.max(0, Math.floor((limits.deployFiles - used) / filesPerPhoto)),
    },
    originals: { ...folderSize(config.originalsDir), backedUp: Boolean(backupConfigured) },
    at: new Date().toISOString(),
  };
}
