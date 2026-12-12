/**
 * The site's themes. Lusil Studio lists these (lusil.config.mjs
 * passes them as `site.themes`) and writes the chosen id to studio.json as
 * `site.theme`; Layout.astro builds every page in it. The styles are in
 * src/styles/themes.css; "original" is the default token set in global.css.
 *
 * `preview` is what Studio uses to draw a small sample of each theme.
 * `chrome` is the browser toolbar colour for light themes (dark themes use the
 * page's own colour, which on photo pages follows the photo).
 */
// Self-hosted faces (public/fonts, SIL OFL; @font-face rules in src/styles/fonts.css).
// `fonts` lists each theme's files: the site preloads them and Studio's samples
// load them, so the owner sees the real type before choosing.
const FRANKLIN = { family: 'Libre Franklin', style: 'normal', weight: '300 700', file: '/fonts/libre-franklin/libre-franklin-normal-300-700.woff2' };
const GARAMOND_ITALIC = { family: 'EB Garamond', style: 'italic', weight: '400 600', file: '/fonts/eb-garamond/eb-garamond-italic-400-600.woff2' };
const JOST = { family: 'Jost', style: 'normal', weight: '300 600', file: '/fonts/jost/jost-normal-300-600.woff2' };
const CASLON = { family: 'Libre Caslon Text', style: 'normal', weight: '400', file: '/fonts/libre-caslon-text/libre-caslon-text-normal-400.woff2' };
const CASLON_ITALIC = { family: 'Libre Caslon Text', style: 'italic', weight: '400', file: '/fonts/libre-caslon-text/libre-caslon-text-italic-400.woff2' };
const COURIER_PRIME = { family: 'Courier Prime', style: 'normal', weight: '400', file: '/fonts/courier-prime/courier-prime-normal-400.woff2' };

export const THEMES = [
  {
    id: 'original',
    name: 'Original',
    description: 'Violet night and typewriter type; each photo page is tinted by its own photo.',
    preview: { paper: '#1a1628', ink: '#bbb0e3', accent: '#61a4f9', font: 'Courier, monospace', frame: 'plain' },
  },
  {
    id: 'gallery',
    name: 'Gallery wall',
    description: 'Warm white walls and prints in white mats with a soft shadow. Each photo gets a wall label: its title in Garamond italic, as museum labels set titles, and the details in Libre Franklin, a revival of the Franklin Gothic behind MoMA\'s house type.',
    chrome: '#f2efe9',
    fonts: [FRANKLIN, GARAMOND_ITALIC],
    preview: { paper: '#f2efe9', ink: '#24211d', accent: '#7a5233', font: "'Libre Franklin', sans-serif", titleFont: "'EB Garamond', serif", titleStyle: 'italic', frame: 'mat' },
  },
  {
    id: 'ambient',
    name: 'Ambient',
    description: 'Near-black and edge to edge. As you scroll, the page slowly takes on the colour of the photo in front of you. Set in Jost, a revival of Futura, the face sold in 1929 as the type for photomontage.',
    fonts: [JOST],
    preview: { paper: '#0c0c0d', ink: '#ececea', accent: '#ececea', font: "'Jost', sans-serif", frame: 'bleed', ambient: true },
  },
  {
    id: 'logbook',
    name: 'Logbook',
    description: 'Cream paper and fountain-pen blue; days read like journal entries. Set in Caslon, the face of the 1844 journal that revived it, with place names in italic as on maps and times and coordinates typed in Courier.',
    chrome: '#ece5d6',
    fonts: [CASLON, CASLON_ITALIC, COURIER_PRIME],
    preview: { paper: '#efe8da', ink: '#27303f', accent: '#2f4f8f', font: "'Libre Caslon Text', serif", frame: 'print' },
  },
];

export const DEFAULT_THEME = 'original';

/** The theme chosen in studio.json, or the default when none (or an unknown one) is set. */
export function siteTheme(studio) {
  const id = studio?.site?.theme;
  return THEMES.find((t) => t.id === id) || THEMES.find((t) => t.id === DEFAULT_THEME) || THEMES[0];
}
