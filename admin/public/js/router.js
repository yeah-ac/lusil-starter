/**
 * URL ↔ app state. Pure (no DOM), so it can be tested in Node.
 *
 *   /                        all photos          ?filter= &q= &describe &photo= &large &review
 *   /albums/:album           one album           (+ ?tag=)
 *   /tags/:tag               photos with a tag
 *   /map                     map                 ?album= &tag= &filter= &q= &photo=
 *   /similar                 similar shots       ?photo=
 *   /people   /people/:name
 *   /tags                    tag list
 *   /needs-attention
 *   /settings   /settings/:section
 *
 * Places are paths (each one a history entry); filters, search and the
 * selected photo are query parameters.
 */

const SEGMENT = { map: 'map', bursts: 'similar', people: 'people', tags: 'tags', problems: 'needs-attention', settings: 'settings' };
const VIEW_OF = Object.fromEntries(Object.entries(SEGMENT).map(([view, seg]) => [seg, view]));

export const EMPTY_ROUTE = Object.freeze({
  view: 'library', album: null, tag: null, filter: 'all', q: '', describe: false,
  photo: null, large: false, review: false, person: null, section: null,
});

/** Views whose URL keeps the photo scope (album, tag, filter, search). */
const SCOPED = new Set(['library', 'map']);
/** Views with an inspector, where a selected photo is part of the URL. */
const WITH_PHOTO = new Set(['library', 'map', 'bursts']);

/** Path segment: everything encoded, so "/" in a tag survives as %2F. */
const seg = (s) => encodeURIComponent(s);
/** Query value: encoded, but "/" left readable (photo keys are paths). */
const val = (s) => encodeURIComponent(s).replace(/%2F/g, '/');

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * @param location  { pathname, search }
 * @param valid     { filters: string[], sections: string[] } — unknown ids fall back to defaults
 */
export function parseRoute({ pathname = '/', search = '' } = {}, valid = {}) {
  const parts = pathname.split('/').filter(Boolean).map(decode);
  const query = new URLSearchParams(search);
  const r = { ...EMPTY_ROUTE };
  const [head, ...rest] = parts;
  const arg = rest.length ? rest.join('/') : null;

  if (head === 'albums' && arg) r.album = arg;
  else if (head === 'tags' && arg) r.tag = arg;
  else if (VIEW_OF[head]) r.view = VIEW_OF[head];
  // '/', '/photos' and anything unknown → all photos

  if (r.view === 'people') r.person = arg;
  if (r.view === 'settings') r.section = arg && (!valid.sections || valid.sections.includes(arg)) ? arg : null;

  if (SCOPED.has(r.view)) {
    if (r.view === 'map') r.album = query.get('album') || null;
    if (!r.tag) r.tag = query.get('tag') || null;
    const filter = query.get('filter');
    r.filter = filter && (!valid.filters || valid.filters.includes(filter)) ? filter : 'all';
    r.q = query.get('q') || '';
    r.describe = query.has('describe');
  }
  if (WITH_PHOTO.has(r.view)) {
    const photo = query.get('photo');
    r.photo = photo ? (photo.startsWith('/') ? photo : `/${photo}`) : null;
    r.large = Boolean(r.photo) && query.has('large');
    r.review = r.view !== 'bursts' && query.has('review');
  }
  return r;
}

export function formatRoute(route) {
  const r = { ...EMPTY_ROUTE, ...route };
  let path = '/';
  const params = [];
  const add = (key, value) => {
    if (value === true) params.push(key);
    else if (value) params.push(`${key}=${val(value)}`);
  };

  if (r.view === 'library') {
    path = r.album ? `/albums/${seg(r.album)}` : r.tag ? `/tags/${seg(r.tag)}` : '/';
    if (r.album) add('tag', r.tag);
  } else {
    path = `/${SEGMENT[r.view] || ''}`;
    if (r.view === 'map') {
      add('album', r.album);
      add('tag', r.tag);
    }
    if (r.view === 'people' && r.person) path += `/${seg(r.person)}`;
    if (r.view === 'settings' && r.section) path += `/${seg(r.section)}`;
  }
  if (SCOPED.has(r.view)) {
    if (r.filter !== 'all') add('filter', r.filter);
    add('q', r.q);
    if (r.q) add('describe', r.describe);
  }
  if (WITH_PHOTO.has(r.view) && r.photo) {
    add('photo', r.photo.replace(/^\//, ''));
    add('large', r.large);
  }
  if (SCOPED.has(r.view)) add('review', r.review);
  return params.length ? `${path}?${params.join('&')}` : path;
}

/** Fields that make a new place (a history entry) rather than a refinement of the current one. */
const PLACE = ['view', 'album', 'tag', 'filter', 'person', 'section'];
export const samePlace = (a, b) => PLACE.every((k) => (a[k] ?? null) === (b[k] ?? null));
/** The large view or review mode opened / closed. */
export const overlayOpen = (r) => Boolean(r.large || r.review);
