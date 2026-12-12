// Exercise a real import and local Git commit in a throwaway repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../admin/lib/config.mjs';
import { Store } from '../admin/lib/store.mjs';
import { Pipeline } from '../admin/lib/pipeline.mjs';
import { commitPaths } from '../admin/lib/git.mjs';
import { readGps } from '../admin/lib/privacy.mjs';
import { publishImages } from '../src/utils/object-storage.mjs';
import { copyPhoto } from '../src/utils/build-public.mjs';

const root = mkdtempSync(join(tmpdir(), 'studio check '));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
try {
  git('init', '-q');
  git('config', 'user.name', 'Studio test');
  git('config', 'user.email', 'studio@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  const config = await loadConfig(root);
  const store = new Store(config);
  const pipeline = new Pipeline({ store, ai: { enqueue() {} } });
  const input = process.argv[2] || 'public/original/1/sample-01.jpg';
  const imported = await pipeline.importFile(input, { album: 'one' });
  assert.equal(imported.status, 'imported', imported.message);
  for (let i = 0; i < 600 && pipeline.active; i++) await new Promise(resolve => setTimeout(resolve, 100));
  const item = pipeline.items.get(imported.rel);
  assert.equal(item.state, 'done', item.message);
  store.flushPhotos.flush();
  assert.equal(store.photos.length, 1);
  assert.equal((await pipeline.importFile(input, { album: 'two' })).status, 'duplicate');
  const outputs = config.adapter.outputs(imported.rel);
  assert.ok(outputs.every(file => existsSync(file)));
  if (/\.hei[cf]$/i.test(input)) {
    const original = join(config.originalsDir, imported.rel.replace(/\.jpg$/, input.slice(-5).toLowerCase()));
    assert.deepEqual(readFileSync(original), readFileSync(input));
  }
  const clean = join(root, 'export.jpg');
  copyPhoto(outputs[0], clean);
  assert.equal(await readGps(clean), null);
  const selected = new Set([imported.key]);
  const site = { showLocations: false };
  let uploaded = false;
  const catalog = await publishImages({ store, selected, site, upload: async folder => {
    uploaded = true;
    for (const field of ['file', 'smallFile', 'avif', 'smallAvif']) {
      const file = join(folder, store.photos[0][field]);
      assert.ok(existsSync(file));
      assert.equal(await readGps(file), null);
    }
  } });
  assert.ok(uploaded);
  assert.equal(catalog[0].latitude, '');
  assert.deepEqual(await publishImages({ store, selected: new Set(), site }), []);
  await store.refreshGit();
  store.studio.flags[imported.key] = 'reject';
  assert.deepEqual(await publishImages({ store, selected, site }), []);
  assert.equal(store.statusFor(store.photos[0]), 'excluded');
  delete store.studio.flags[imported.key];
  assert.equal(store.statusFor({ ...store.photos[0], hidden: true }), 'excluded');
  await assert.rejects(publishImages({
    store, selected, site, upload: async () => { throw new Error('test transfer interrupted'); },
  }), /transfer interrupted/);
  const paths = outputs.map(path => store.gitPath(path));
  await commitPaths(root, paths, 'Test local publication');
  await store.refreshGit();
  assert.equal(store.statusFor(store.photos[0]), 'published');
  assert.equal(git('ls-files').trim().split('\n').length, 4);
  config.objectStorage = { catalog: 'src/data/published.json' };
  config.showLocations = false;
  await store.refreshGit();
  assert.equal(store.statusFor(store.photos[0]), 'new');
  mkdirSync(join(root, 'src/data'), { recursive: true });
  writeFileSync(join(root, config.objectStorage.catalog), JSON.stringify(catalog));
  await commitPaths(root, [config.objectStorage.catalog], 'Test catalogue publication');
  await store.refreshGit();
  assert.equal(store.statusFor(store.photos[0]), 'published');
  store.photos[0].hidden = true;
  assert.equal(store.statusFor(store.photos[0]), 'modified');
  assert.deepEqual(await publishImages({ store, selected, site }), []);
  console.log('Import, duplicate detection, GPS removal, object staging and local Git publication passed.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
