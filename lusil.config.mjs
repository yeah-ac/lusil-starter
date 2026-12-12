/**
 * Lusil Studio settings for this site (see admin/README.md).
 *
 * The site's name, address and language are in site.config.mjs. Images go
 * through Studio's built-in pipeline (admin/lib/images.mjs), which is also what
 * `npm run build` runs on Cloudflare, so what Studio shows is what the build
 * publishes. Its default sizes (3200px at quality 90 for the full-size
 * version, 1200px at 60 for the grid, plus AVIF copies) are this site's.
 */
import { THEMES } from './src/utils/site-themes.mjs';
import site from './site.config.mjs';

export default {
  // url is where "View on site" opens: the dev server, so unpublished edits show.
  site: { name: site.name, url: 'http://localhost:4321', photoUrl: '/photo/{slug}/', themes: THEMES },
  locale: site.locale,
  showLocations: site.showLocations !== false,
  objectStorage: site.imageBaseUrl ? {
    catalog: 'src/data/published.json',
    async publish(store, selected) {
      const { publishImages } = await import('./src/utils/object-storage.mjs');
      return publishImages({ store, selected, site });
    },
  } : null,
};
