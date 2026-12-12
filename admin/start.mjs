#!/usr/bin/env node
/**
 * Starts Studio from a site checkout (`npm run admin`, and `astro dev` through
 * astro.mjs). Studio's packages (face detection, similarity, image
 * understanding) live in admin/node_modules, apart from the site's own install,
 * so the site build on Cloudflare never downloads them. This installs them on
 * the first run, and again whenever admin/package-lock.json changes (a
 * Dependabot update, say), then starts server.mjs with the same arguments.
 *
 * Copies installed from npm have their packages already and start from
 * server.mjs (the `bin`) directly.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const lockfile = join(dir, 'package-lock.json');
const modules = join(dir, 'node_modules');
const stamp = join(modules, '.lusil-lock');

if (existsSync(lockfile)) {
  // A copied install or Node ABI change can leave native packages unusable.
  const hash = createHash('sha256')
    .update(readFileSync(lockfile))
    .update(readFileSync(join(dir, 'package.json')))
    .update([process.platform, process.arch, process.versions.modules].join('/'))
    .digest('hex');
  const installed = existsSync(stamp) ? readFileSync(stamp, 'utf-8').trim() : null;
  if (installed !== hash) {
    console.log(existsSync(modules)
      ? 'Updating Lusil Studio\'s packages…'
      : 'Installing Lusil Studio\'s packages into admin/node_modules (first run only, may take a few minutes)…');
    const result = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], {
      cwd: dir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) {
      console.error('Installing Studio\'s packages failed. Run "npm ci" in the admin folder to see why.');
      process.exit(result.status || 1);
    }
    writeFileSync(stamp, `${hash}\n`);
  }
}

await import('./server.mjs');
