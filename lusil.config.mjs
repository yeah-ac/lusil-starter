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
