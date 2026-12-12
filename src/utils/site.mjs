/**
 * The site's identity from site.config.mjs, with defaults for anything left
 * out, and the helpers pages use to build titles and absolute URLs.
 */
import config from '../../site.config.mjs';

const fill = (template, values) =>
  template.replace(/\{(\w+)\}/g, (match, key) => (values[key] ?? match));

const defaults = {
  name: 'Photography',
  author: '',
  url: '',
  lang: 'en',
  locale: 'en-GB',
  description: '',
  showLocations: true,
  imageBaseUrl: '',
  about: '',
  links: [],
  nav: undefined,
  homeDescription: undefined,
  footer: 'Copyright {author}',
};

export const site = {
  ...defaults,
  ...config,
  titles: { home: '{name}', page: '{title} | {name}', tag: '{tag} | {name}', ...config.titles },
};

/** "<title> | <site name>", or whatever titles.page says. */
export const pageTitle = (title) => fill(site.titles.page, { ...site, title });

/** A tag page's title (titles.tag). */
export const tagTitle = (tag) => fill(site.titles.tag, { ...site, tag });

export const homeTitle = () => fill(site.titles.home, site);

export const footerText = () => (site.author || !site.footer.includes('{author}') ? fill(site.footer, site) : '');

/** An absolute URL on the published site, for share previews. Empty when site.url isn't set. */
export const absoluteUrl = (path) => (/^https:\/\//.test(path) ? path : site.url ? `${site.url.replace(/\/$/, '')}${path}` : '');
