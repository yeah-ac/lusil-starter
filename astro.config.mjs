import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPublic } from './src/utils/build-public.mjs';
import { defineConfig } from 'astro/config';
import site from './site.config.mjs';

// Lusil Studio (admin/) joins `astro dev`: it starts next to the site and adds
// a "Lusil Studio" app to the dev toolbar. It does nothing in `astro build`.
// The guard keeps a site working if admin/ is removed (Studio installed from npm).
const studio = existsSync(new URL('./admin/astro.mjs', import.meta.url))
  ? (await import('./admin/astro.mjs')).default()
  : null;

export default defineConfig({
  // The published address (site.config.mjs), for absolute URLs.
  site: site.url || undefined,
  output: 'static',
  // Astro 7 defaults to 'jsx', which drops the spaces between inline elements on
  // separate lines (e.g. "2026 86 photos" -> "202686 photos"); keep the old rules.
  compressHTML: true,
  integrations: [studio, {
    name: 'gallery-public-files',
    hooks: {
      'astro:build:done': ({ dir }) => buildPublic(fileURLToPath(new URL('.', import.meta.url)), dir, site),
    },
  }].filter(Boolean),
  build: {
    assets: '_assets',
  },
  vite: {
    plugins: [{
      name: 'gallery-private-originals',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          try {
            const path = new URL(decodeURIComponent(request.url), 'http://localhost').pathname;
            if (!/^\/+original(?:\/|$)/i.test(path)) return next();
          } catch { /* Invalid URL */ }
          response.writeHead(404).end();
        });
      },
      configEnvironment(name) {
        if (name === 'client') return { build: { copyPublicDir: false } };
      },
    }],
    build: {
      // Astro inlines page stylesheets up to this size (inlineStylesheets: 'auto').
      // The photo page's own CSS (~11 KB) then arrives with its prefetched HTML
      // instead of as a render-blocking request, so the page transition can start
      // as soon as the HTML is in; the shared Layout CSS (~25 KB) stays a cached
      // file. Nothing else goes through Vite's asset pipeline (fonts and images
      // are in public/).
      assetsInlineLimit: 12 * 1024,
    },
  },
});
