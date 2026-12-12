/**
 * Who the site belongs to and how it introduces itself. Every page reads this
 * (through src/utils/site.mjs), and so does Lusil Studio
 * (lusil.config.mjs). Keep it to plain data: no imports.
 *
 * Every key is optional. Titles are templates: {title}, {tag}, {name} and
 * {author} are filled in. The defaults are:
 *   titles: { home: '{name}', page: '{title} | {name}', tag: '{tag} | {name}' }
 *   footer: 'Copyright {author}'
 */
export default {
  /** The site's name: the header link and the end of most page titles. */
  name: 'My Photography',
  /** Whose photographs these are, for the footer and titles. */
  author: '',
  /** The published address, for share previews (og:url, og:image), e.g. 'https://photos.example.com'. No trailing slash. */
  url: '',
  /** The pages' language (<html lang>). */
  lang: 'en',
  /** How dates are written, as a BCP 47 locale ("en-GB": 7 Dec 2026, "en-US": Dec 7, 2026). */
  locale: 'en-GB',
  /** The search-result description of pages that don't set their own. */
  description: '',
  showLocations: false,
  about: '',
  links: [],
};
