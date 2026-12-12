import { render, Component } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, Icon, FILTERS, matchesSearch, sortPhotos, albumLabel, monthLabel, dateRange, plural, storageGet, storageSet } from './lib.js';
import { api, connectEvents } from './api.js';
import { SingleEditor, BatchEditor, shortcutSuggestions } from './inspector.js';
import { ImportDialog, PublishDialog, Lightbox, ShortcutsHelp, Confirm } from './dialogs.js';
import { TagsView, ProblemsView } from './views.js';
import { MapView, PeopleView, BurstsView, SettingsView, SETTINGS_SECTIONS } from './views-more.js';
import { GpxDialog, CullMode } from './dialogs-more.js';
import { setMapConfig } from './location.js';
import { SetupDialog, shouldOfferSetup, missingRecommended, busy as assetsBusy, needed } from './downloads.js';
import { parseRoute, formatRoute, samePlace, overlayOpen } from './router.js';

const ROUTE_IDS = { filters: FILTERS.map((f) => f.id), sections: SETTINGS_SECTIONS.map(([id]) => id) };
const readRoute = () => parseRoute(window.location, ROUTE_IDS);
/** /settings on its own opens the last section used (and the URL then names it). */
const settingsSection = (r) => (r.view === 'settings' ? r.section || storageGet('settingsSection', 'importing') : null);
const VIEW_TITLES = { people: 'People', map: 'Map', bursts: 'Similar shots', tags: 'Tags', problems: 'Needs attention', settings: 'Settings' };

/** history.replaceState is rate-limited by browsers (Safari throws past ~100 calls in 30 s). */
function safeHistory(method, state, url) {
  try {
    window.history[method](state, '', url);
  } catch {}
}
/** A plain left click (not ⌘/ctrl/shift/middle, which open a new tab or window). */
const plainClick = (e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button ?? 0) !== 0);

const IGNORED_FILES = /^(\.|Thumbs\.db$|desktop\.ini$)/i;

function normalise(state) {
  setMapConfig(state.config);
  return { ...state, photos: new Map(state.photos.map((p) => [p.key, p])) };
}

function isTyping(target) {
  return target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

async function filesFromDrop(dataTransfer) {
  const entries = [...(dataTransfer.items || [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length === 0) return [...(dataTransfer.files || [])];
  const files = [];
  const walk = async (entry) => {
    if (entry.isFile) {
      files.push(await new Promise((resolve, reject) => entry.file(resolve, reject)));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        for (const child of batch) await walk(child);
      } while (batch.length > 0);
    }
  };
  for (const entry of entries) await walk(entry);
  return files;
}

class Tile extends Component {
  shouldComponentUpdate(next) {
    return next.photo !== this.props.photo || next.selected !== this.props.selected || next.focused !== this.props.focused;
  }

  render({ photo, selected, focused, onClick, onOpen }) {
    const suggestionCount = (photo.suggestions?.face?.length || 0) + (photo.suggestions?.content?.length || 0);
    const title = [photo.name, photo.keywords.join(', '), photo.description].filter(Boolean).join('\n');
    return html`
      <button
        type="button"
        class="tile ${selected ? 'selected' : ''} ${focused ? 'focused' : ''} ${photo.flag === 'reject' ? 'is-reject' : ''} ${photo.hidden ? 'is-hidden' : ''}"
        data-key=${photo.key}
        style=${{ '--tile-color': photo.colors[0] || '#888' }}
        onClick=${(e) => onClick(photo.key, e)}
        onDblClick=${() => onOpen(photo.key)}
        title=${title}
        aria-pressed=${selected}
      >
        <img src=${photo.thumb} alt="" loading="lazy" decoding="async" />
        ${photo.status !== 'published' && html`<span class="tile-status status-${photo.status}" title=${photo.status === 'new' ? 'Not published' : 'Changed since publishing'} />`}
        ${suggestionCount > 0 && html`<span class="tile-suggest" title=${`${suggestionCount} suggestions`}><${Icon} name="spark" size=${11} />${suggestionCount}</span>`}
        ${photo.conflict && html`<span class="tile-warn" title="Name clash"><${Icon} name="warn" size=${12} /></span>`}
        ${photo.flag && html`<span class="tile-flag ${photo.flag}" title=${photo.flag === 'pick' ? 'Pick' : 'Reject'}><${Icon} name=${photo.flag === 'pick' ? 'flag' : 'x'} size=${11} /></span>`}
        <span class="tile-meta">
          ${photo.keywords.length > 0 ? html`<span title=${photo.keywords.join(', ')}><${Icon} name="tag" size=${11} />${photo.keywords.length}</span>` : null}
          ${photo.lat != null ? html`<span title="Has location"><${Icon} name="pin" size=${11} /></span>` : null}
          ${photo.description ? html`<span title=${photo.description}><${Icon} name="quote" size=${11} /></span>` : null}
          ${photo.rating ? html`<span title=${`${photo.rating} stars`}>★${photo.rating}</span>` : null}
          ${photo.hidden ? html`<span title="Hidden from the site"><${Icon} name="eyeOff" size=${11} /></span>` : null}
        </span>
        ${selected && html`<span class="tile-check"><${Icon} name="check" size=${12} /></span>`}
      </button>
    `;
  }
}

function Toasts({ toasts, onUndo, onClose }) {
  return html`
    <div class="toasts" role="status" aria-live="polite">
      ${toasts.map((t) => html`
        <div class="toast toast-${t.kind}" key=${t.id}>
          <span>${t.message}</span>
          ${t.undo && html`<button type="button" class="link" onClick=${() => onUndo(t)}><${Icon} name="undo" size=${13} /> Undo</button>`}
          <button type="button" class="icon-button" onClick=${() => onClose(t.id)} aria-label="Dismiss"><${Icon} name="x" size=${13} /></button>
        </div>`)}
    </div>
  `;
}

function LibrarySummary({ counts, go }) {
  const rows = [
    ['unpublished', 'Not published'],
    ['untagged', 'No tags'],
    ['nolocation', 'No location'],
    ['suggestions', 'Suggestions'],
    ['unreviewed', 'Not reviewed'],
  ];
  return html`
    <div class="inspector-body">
      <h2 class="inspector-title">Library</h2>
      <ul class="summary-list">
        ${rows.map(([id, label]) => html`<li key=${id}><button type="button" class="summary-row" disabled=${!counts[id]} onClick=${() => go({ filter: id })}><span>${label}</span><span class="count">${counts[id]}</span></button></li>`)}
      </ul>
    </div>
  `;
}

function App() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [connected, setConnected] = useState(true);
  // The URL is the source of truth for where you are; it seeds the state once and history pops re-apply it.
  const [initial] = useState(readRoute);
  const [view, setView] = useState(initial.view);
  const [filter, setFilter] = useState(initial.filter);
  const [album, setAlbum] = useState(initial.album);
  const [tag, setTag] = useState(initial.tag);
  const [person, setPerson] = useState(initial.person);
  const [section, setSection] = useState(() => settingsSection(initial));
  const [search, setSearch] = useState(initial.q);
  const [sort, setSort] = useState(storageGet('sort', 'newest'));
  const [group, setGroup] = useState(storageGet('group', 'album'));
  const [size, setSize] = useState(storageGet('size', 150));
  const [selection, setSelection] = useState(() => new Set(initial.photo ? [initial.photo] : []));
  const [anchor, setAnchor] = useState(initial.photo);
  const [focusKey, setFocusKey] = useState(initial.photo);
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null);
  const [lightbox, setLightbox] = useState(initial.large ? initial.photo : null);
  const [uploads, setUploads] = useState([]);
  const [importHidden, setImportHidden] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [smart, setSmart] = useState(initial.describe);
  const [smartResults, setSmartResults] = useState(null);
  const [cull, setCull] = useState(initial.review ? initial.photo || true : null);
  const [editingAlbum, setEditingAlbum] = useState(false);
  const clipboard = useRef(null);
  const undoStack = useRef([]);
  const refs = { tags: useRef(null), caption: useRef(null), location: useRef(null), search: useRef(null) };
  const fileInput = useRef(null);
  const folderInput = useRef(null);

  const clearSelection = () => {
    setSelection(new Set());
    setAnchor(null);
    setFocusKey(null);
  };
  /** Every change of place or filter starts with nothing selected (and is a history entry). */
  const go = (changes = {}) => {
    const { view: nextView = 'library', filter: nextFilter, album: nextAlbum, tag: nextTag, person: nextPerson = null, section: nextSection = null } = changes;
    setView(nextView);
    if (nextFilter !== undefined) setFilter(nextFilter);
    if (nextAlbum !== undefined) setAlbum(nextAlbum);
    if (nextTag !== undefined) setTag(nextTag);
    setPerson(nextView === 'people' ? nextPerson : null);
    setSection(settingsSection({ view: nextView, section: nextSection }));
    setEditingAlbum(false);
    clearSelection();
  };
  /** Where go(changes) would land, as a URL, for real links (⌘-click opens a new tab). */
  const hrefFor = (changes = {}) => formatRoute({
    view: changes.view || 'library',
    filter: changes.filter !== undefined ? changes.filter : filter,
    album: changes.album !== undefined ? changes.album : album,
    tag: changes.tag !== undefined ? changes.tag : tag,
    q: search,
    describe: smart,
    person: changes.person || null,
    section: settingsSection({ view: changes.view, section: changes.section }),
  });
  const link = (changes) => ({
    href: hrefFor(changes),
    onClick: (e) => {
      if (!plainClick(e)) return;
      e.preventDefault();
      go(changes);
    },
  });

  // --- Routing: state ↔ URL ------------------------------------------------------------------------
  // New places are pushed; search, selection and stepping photos replace the current entry
  // (coalesced, since browsers rate-limit replaceState). The large view and review mode are
  // pushed too, so Back closes them, and closing them goes back rather than adding an entry.

  // Opening the app counts like a pop: anything it corrects in the URL replaces, never pushes.
  const routing = useRef({ fromPop: true, backPending: false, replaceNext: false, timer: null, pending: null, latest: '/' });
  const [popTick, setPopTick] = useState(0);
  const single = selection.size === 1 ? [...selection][0] : null;
  const route = {
    view, album, tag, filter, q: search, describe: smart, person, section,
    photo: lightbox || single,
    large: Boolean(lightbox),
    review: Boolean(cull),
  };
  const url = formatRoute(route);
  routing.current.latest = url;

  /** Fixes the URL after an edit (renamed tag, removed person) without adding a history entry. */
  const correct = (changes) => {
    if (formatRoute({ ...route, ...changes }) !== url) routing.current.replaceNext = true;
    if ('tag' in changes) setTag(changes.tag);
    if ('person' in changes) setPerson(changes.person);
  };

  const flushReplace = () => {
    const n = routing.current;
    clearTimeout(n.timer);
    if (n.pending) safeHistory('replaceState', window.history.state, n.pending);
    n.pending = null;
  };

  useEffect(() => {
    const n = routing.current;
    const here = readRoute();
    const hereUrl = formatRoute(here);
    const raw = window.location.pathname + window.location.search;
    if (url === hereUrl) {
      clearTimeout(n.timer);
      n.pending = null;
      if (raw !== url) safeHistory('replaceState', window.history.state, url); // canonical spelling
      n.fromPop = false;
      n.replaceNext = false;
      return;
    }
    if (n.backPending) return;
    if (n.fromPop || n.replaceNext) {
      // After a pop (e.g. a photo that no longer exists) or a correction: fix the entry, never push.
      n.fromPop = false;
      n.replaceNext = false;
      clearTimeout(n.timer);
      n.pending = null;
      safeHistory('replaceState', window.history.state, url);
      return;
    }
    const wasOverlay = overlayOpen(here);
    const isOverlay = overlayOpen(route);
    if (wasOverlay && !isOverlay && window.history.state?.overlay && samePlace(here, route)) {
      clearTimeout(n.timer);
      n.pending = null;
      n.backPending = true;
      window.history.back();
      return;
    }
    if (!samePlace(here, route) || (isOverlay && !wasOverlay)) {
      flushReplace();
      safeHistory('pushState', { overlay: isOverlay }, url);
      return;
    }
    n.pending = url;
    clearTimeout(n.timer);
    n.timer = setTimeout(flushReplace, 300);
  }, [url, popTick]);

  useEffect(() => {
    const onPop = () => {
      const n = routing.current;
      clearTimeout(n.timer);
      n.pending = null;
      if (n.backPending) {
        // Closing the large view / review mode: keep where you are now, on the entry before it.
        n.backPending = false;
        safeHistory('replaceState', window.history.state, n.latest);
        return;
      }
      const r = readRoute();
      n.fromPop = true;
      setView(r.view);
      setAlbum(r.album);
      setTag(r.tag);
      setFilter(r.filter);
      setSearch(r.q);
      setSmart(r.describe);
      setPerson(r.person);
      setSection(settingsSection(r));
      setSelection(new Set(r.photo ? [r.photo] : []));
      setAnchor(r.photo);
      setFocusKey(r.photo);
      setLightbox(r.large ? r.photo : null);
      setCull(r.review ? r.photo || true : null);
      setEditingAlbum(false);
      setPopTick((t) => t + 1);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // --- Data loading & live updates -------------------------------------------------

  const load = useCallback(() => api.state().then((s) => {
    setData(normalise(s));
    setLoadError('');
  }).catch((e) => setLoadError(e.message)), []);

  useEffect(() => {
    load();
    let wasDisconnected = false;
    const source = connectEvents({
      state: (s) => setData(normalise(s)),
      photos: ({ photos, removed }) => setData((prev) => {
        if (!prev) return prev;
        const next = new Map(prev.photos);
        for (const p of photos) next.set(p.key, p);
        for (const key of removed || []) next.delete(key);
        return { ...prev, photos: next };
      }),
      meta: (meta) => setData((prev) => (prev ? { ...prev, ...meta } : prev)),
      queue: (queue) => setData((prev) => (prev ? { ...prev, queue } : prev)),
      ai: (ai) => setData((prev) => (prev ? { ...prev, ai } : prev)),
      services: (services) => setData((prev) => (prev ? { ...prev, services } : prev)),
      toast: ({ message, kind }) => toast(message, kind),
      connected: () => {
        setConnected(true);
        if (wasDisconnected) load();
        wasDisconnected = false;
      },
      disconnected: () => {
        setConnected(false);
        wasDisconnected = true;
      },
    });
    return () => source.close();
  }, []);

  // First open: offer the downloads once, while something recommended is missing.
  const offeredSetup = useRef(false);
  useEffect(() => {
    if (!data || offeredSetup.current) return;
    offeredSetup.current = true;
    if (shouldOfferSetup(data.services?.assets, data.root)) setModal((m) => m || { type: 'setup' });
  }, [data]);

  // Page title per place, so history and tabs read well.
  useEffect(() => {
    if (!data) return;
    const albumInfo = album ? data.albums.find((a) => a.id === album) : null;
    const place = view === 'library'
      ? (albumInfo ? albumInfo.title || albumLabel(album) : tag || 'Photos')
      : view === 'people' && person ? person
      : view === 'settings' ? `${SETTINGS_SECTIONS.find(([id]) => id === (section || storageGet('settingsSection', 'importing')))?.[1] || 'Settings'} · Settings`
      : VIEW_TITLES[view];
    document.title = `${place} · Lusil Studio`;
  }, [data?.albums, view, album, tag, person, section]);

  // --- Toasts & undo ------------------------------------------------------------------------

  const toast = useCallback((message, kind = 'info', extra = {}) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((prev) => [...prev.slice(-3), { id, message, kind, ...extra }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 9000 : 5000);
  }, []);

  const runUndo = async (entry) => {
    undoStack.current = undoStack.current.filter((e) => e !== entry);
    try {
      await api.undo(entry.undo);
      toast(`Undone: ${entry.label}`);
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const undoLast = () => {
    const entry = undoStack.current[undoStack.current.length - 1];
    if (!entry) {
      toast('Nothing to undo');
      return;
    }
    runUndo(entry);
  };

  const remember = (label, undo, quiet) => {
    const entry = { label, undo };
    undoStack.current.push(entry);
    if (undoStack.current.length > 100) undoStack.current.shift();
    if (!quiet) toast(label, 'info', { undo: entry });
  };

  // --- Derived lists ------------------------------------------------------------------------

  const allPhotos = useMemo(() => (data ? [...data.photos.values()] : []), [data?.photos]);
  const filterDef = FILTERS.find((f) => f.id === filter) || FILTERS[0];

  const smartOn = smart && data?.services?.clip?.state === 'ready' && search.trim().length > 1;
  useEffect(() => {
    if (!smartOn) {
      setSmartResults(null);
      return;
    }
    const t = setTimeout(() => api.clipSearch(search.trim()).then((r) => setSmartResults(r.results)).catch((e) => toast(e.message, 'error')), 350);
    return () => clearTimeout(t);
  }, [smartOn, search]);

  const visible = useMemo(() => {
    const rank = smartOn && smartResults ? new Map(smartResults.map((r, i) => [r.key, i])) : null;
    const list = allPhotos.filter((p) => selection.has(p.key) || (
      filterDef.test(p)
      && (!album || p.album === album)
      && (!tag || p.keywords.includes(tag))
      && (rank ? rank.has(p.key) : matchesSearch(p, search))
    ));
    if (rank) return list.sort((a, b) => (rank.get(a.key) ?? 1e9) - (rank.get(b.key) ?? 1e9));
    return sortPhotos(list, sort);
  }, [allPhotos, filterDef, album, tag, search, sort, selection, smartOn, smartResults]);

  const sections = useMemo(() => {
    if (group === 'none' || smartOn) return [{ id: 'all', title: smartOn ? 'Best matches first' : '', items: visible }];
    const map = new Map();
    for (const p of visible) {
      const id = group === 'album' ? p.album : (p.createdAt || '').slice(0, 7) || 'none';
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(p);
    }
    const albumsById = new Map((data?.albums || []).map((a) => [a.id, a]));
    const out = [...map.entries()].map(([id, items]) => ({
      id,
      title: group === 'album' ? albumLabel(id) : monthLabel(items[0].createdAt),
      subtitle: group === 'album' ? dateRange(albumsById.get(id)?.from, albumsById.get(id)?.to) : '',
      items,
    }));
    if (group === 'album') {
      out.sort((a, b) => {
        const na = Number(a.id);
        const nb = Number(b.id);
        return Number.isFinite(na) && Number.isFinite(nb) ? (sort === 'oldest' ? na - nb : nb - na) : a.id.localeCompare(b.id);
      });
    }
    return out;
  }, [visible, group, sort, data?.albums]);

  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const selected = useMemo(() => [...selection].map((k) => data?.photos.get(k)).filter(Boolean), [selection, data?.photos]);

  // Drop selection entries for photos that no longer exist.
  useEffect(() => {
    if (!data) return;
    const missing = [...selection].filter((k) => !data.photos.has(k));
    if (missing.length) setSelection((prev) => new Set([...prev].filter((k) => data.photos.has(k))));
  }, [data?.photos]);

  // --- Selection ------------------------------------------------------------------------------

  const selectOnly = (key) => {
    setSelection(new Set(key ? [key] : []));
    setAnchor(key);
    setFocusKey(key);
  };

  const rangeKeys = (from, to) => {
    const a = flat.findIndex((p) => p.key === from);
    const b = flat.findIndex((p) => p.key === to);
    if (a < 0 || b < 0) return [to];
    const [start, end] = a < b ? [a, b] : [b, a];
    return flat.slice(start, end + 1).map((p) => p.key);
  };

  const handlers = useRef({});
  handlers.current.click = (key, event) => {
    if (event.shiftKey && anchor) {
      const keys = rangeKeys(anchor, key);
      setSelection(new Set(event.metaKey || event.ctrlKey ? [...selection, ...keys] : keys));
      setFocusKey(key);
    } else if (event.metaKey || event.ctrlKey) {
      const next = new Set(selection);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSelection(next);
      setAnchor(key);
      setFocusKey(key);
    } else if (selection.size === 1 && selection.has(key)) {
      clearSelection();
    } else {
      selectOnly(key);
    }
  };
  handlers.current.open = (key) => setLightbox(key);
  const onTileClick = useCallback((key, e) => handlers.current.click(key, e), []);
  const onTileOpen = useCallback((key) => handlers.current.open(key), []);

  const columns = () => {
    const grid = document.querySelector('.grid');
    if (!grid) return 1;
    return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  };

  const move = (delta, extend) => {
    if (flat.length === 0) return;
    const current = flat.findIndex((p) => p.key === focusKey);
    const index = current < 0 ? 0 : Math.min(flat.length - 1, Math.max(0, current + delta));
    const key = flat[index].key;
    if (extend && anchor) {
      setSelection(new Set(rangeKeys(anchor, key)));
      setFocusKey(key);
    } else {
      selectOnly(key);
    }
  };

  useEffect(() => {
    if (!focusKey) return;
    document.querySelector(`.tile[data-key="${CSS.escape(focusKey)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focusKey, Boolean(data)]);

  // --- Actions passed to the editors -------------------------------------------------------------

  const actions = {
    toast,
    remember: (label, undo) => remember(label, undo),
    async edit(keys, op, label, { quiet = false } = {}) {
      try {
        const result = await api.edit(keys, op);
        if (result.changed) remember(label, result.undo, quiet);
        if (op.type === 'setLocation') refs.location.current?.blur();
        return result;
      } catch (e) {
        toast(e.message, 'error');
        throw e;
      }
    },
    async dismiss(keys, tags, label) {
      try {
        const result = await api.dismiss(keys, tags);
        if (result.changed) remember(label, result.undo);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async suggest(keys) {
      try {
        const { queued } = await api.suggest(keys);
        toast(queued ? `Analysing ${plural(queued, 'photo')}` : 'Already queued');
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    discard(keys, { confirm = true, allowPublished = false } = {}) {
      const run = async () => {
        try {
          await api.discard(keys, allowPublished);
          toast(`Discarded ${plural(keys.length, 'photo')}`);
        } catch (e) {
          toast(e.message, 'error');
        }
      };
      if (!confirm) return run();
      setModal({
        type: 'confirm',
        title: `Discard ${plural(keys.length, 'photo')}?`,
        body: allowPublished ? 'Removed from the site when you publish. Originals move to the .discarded folder.' : 'Originals move to the .discarded folder.',
        confirmLabel: 'Discard',
        danger: true,
        onConfirm: run,
      });
    },
    async renameTag(from, to) {
      try {
        const result = await api.renameTag(from, to);
        remember(`Renamed “${from}” to “${to}”`, result.undo);
        if (tag === from) correct({ tag: to });
        if (person === from) correct({ person: to });
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async deleteTag(name) {
      try {
        const result = await api.deleteTag(name);
        remember(`Deleted “${name}”`, result.undo);
        if (tag === name) correct({ tag: null });
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async setPerson(name, isPerson) {
      try {
        const result = await api.setPerson(name, isPerson);
        remember(isPerson ? `Marked “${name}” as a person` : `“${name}” is no longer a person`, result.undo);
        if (!isPerson && person === name) correct({ person: null });
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async labelFace(key, box, action, person, label) {
      try {
        const result = await api.labelFace(key, box, action, person);
        remember(label, result.undo);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async flag(keys, flag, label, { quiet = false } = {}) {
      try {
        const result = await api.flag(keys, flag);
        if (result.changed) remember(label, result.undo, quiet);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async rating(keys, rating, label, { quiet = false } = {}) {
      try {
        const result = await api.rating(keys, rating);
        if (result.changed) remember(label, result.undo, quiet);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async labelFaces(faces, action, person, label) {
      try {
        const result = await api.labelFaces(faces, action, person);
        remember(label, result.undo);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    async keepBest(key, groupKeys) {
      const others = groupKeys.filter((k) => k !== key);
      const a = await api.flag([key], 'pick');
      const b = await api.flag(others, 'reject');
      remember(`Kept 1, rejected ${others.length}`, { batch: [a.undo, b.undo] });
    },
    async gpxApply(matches) {
      try {
        const result = await api.gpxApply(matches);
        remember(`Set ${plural(result.changed, 'location')} from the GPS track`, result.undo);
        return true;
      } catch (e) {
        toast(e.message, 'error');
        return false;
      }
    },
    openGpx: (keys) => setModal({ type: 'gpx', keys }),
    openSetup: (focus) => setModal({ type: 'setup', focus }),
    openSettings: (id) => go({ view: 'settings', section: id }),
    openPerson: (name) => go({ view: 'people', person: name }),
    clearMissingPerson: () => correct({ person: null }),
    personLink: (name) => link({ view: 'people', person: name }),
    settingsLink: (id) => link({ view: 'settings', section: id }),
    openPhoto: (key) => {
      go({ filter: 'all', album: null, tag: null });
      selectOnly(key);
    },
    confirm: (opts) => setModal({ type: 'confirm', ...opts }),
    openLightbox: (key) => setLightbox(key),
    select: (key) => selectOnly(key),
    step: (delta) => move(delta, false),
  };

  // --- Keyboard -------------------------------------------------------------------------------------

  const keyHandler = useRef();
  keyHandler.current = (event) => {
    if ((modal && !(modal.type === 'import' && importHidden)) || lightbox || cull) return;
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      if (isTyping(event.target)) return;
      event.preventDefault();
      undoLast();
      return;
    }
    if (isTyping(event.target)) return;
    if (meta && event.shiftKey && event.key.toLowerCase() === 'c' && selected.length === 1) {
      event.preventDefault();
      const p = selected[0];
      clipboard.current = { tags: p.keywords, description: p.description, location: p.lat != null ? { lat: p.lat, lng: p.lng } : null, from: p.name };
      toast(`Copied from ${p.name}`);
      return;
    }
    if (meta && event.shiftKey && event.key.toLowerCase() === 'v' && selected.length && clipboard.current) {
      event.preventDefault();
      const c = clipboard.current;
      api.paste(selected.map((p) => p.key), { tags: c.tags, description: c.description || undefined, location: c.location })
        .then((r) => remember(`Pasted from ${c.from} onto ${plural(selected.length, 'photo')}`, r.undo))
        .catch((e) => toast(e.message, 'error'));
      return;
    }
    if (view !== 'library') {
      if (event.key === '?') setModal({ type: 'help' });
      return;
    }
    const cols = columns();
    switch (event.key) {
      case 'ArrowRight': event.preventDefault(); move(1, event.shiftKey); break;
      case 'ArrowLeft': event.preventDefault(); move(-1, event.shiftKey); break;
      case 'ArrowDown': event.preventDefault(); move(cols, event.shiftKey); break;
      case 'ArrowUp': event.preventDefault(); move(-cols, event.shiftKey); break;
      case 'Escape': clearSelection(); break;
      case ' ':
        if (focusKey) {
          event.preventDefault();
          setLightbox(focusKey);
        }
        break;
      case '/': event.preventDefault(); refs.search.current?.focus(); break;
      case '?': setModal({ type: 'help' }); break;
      case 'p': case 'P': if (selected.length) actions.flag(selected.map((p) => p.key), 'pick', `Picked ${plural(selected.length, 'photo')}`); break;
      case 'x': case 'X': if (selected.length) actions.flag(selected.map((p) => p.key), 'reject', `Rejected ${plural(selected.length, 'photo')}`); break;
      case 'u': case 'U': if (selected.length) actions.flag(selected.map((p) => p.key), null, 'Flags cleared'); break;
      case 'r': case 'R': if (flat.length) setCull(focusKey || flat[0].key); break;
      case 't': case 'T': if (selected.length) { event.preventDefault(); refs.tags.current?.focus(); } break;
      case 'c': case 'C': if (selected.length) { event.preventDefault(); refs.caption.current?.focus(); } break;
      case 'l': case 'L': if (selected.length) { event.preventDefault(); refs.location.current?.focus(); } break;
      case 'a':
        if (meta) {
          event.preventDefault();
          setSelection(new Set(flat.map((p) => p.key)));
        }
        break;
      default:
        if (/^[1-9]$/.test(event.key) && selected.length === 1 && !meta) {
          const tags = shortcutSuggestions(selected[0]);
          const chosen = tags[Number(event.key) - 1];
          if (chosen) actions.edit([selected[0].key], { type: 'addTags', tags: [chosen] }, `Added “${chosen}”`);
        }
    }
  };

  useEffect(() => {
    const onKey = (e) => keyHandler.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- Drag & drop ----------------------------------------------------------------------------------

  const openImport = (files) => {
    const list = files.filter((f) => !IGNORED_FILES.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (list.length === 0) return;
    if (uploads.some((u) => u.state === 'waiting' || u.state === 'uploading')) {
      toast('An upload is still running', 'error');
      return;
    }
    setUploads([]);
    setImportHidden(false);
    setModal({ type: 'import', files: list });
  };

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const enter = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const over = (e) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      openImportRef.current(await filesFromDrop(e.dataTransfer));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  const openImportRef = useRef(openImport);
  openImportRef.current = openImport;

  // --- Render ---------------------------------------------------------------------------------------

  if (loadError && !data) {
    return html`<div class="boot"><h1>Lusil Studio</h1><p class="error-text">${loadError}</p><button class="button" onClick=${load}>Retry</button></div>`;
  }
  if (!data) return html`<div class="boot"><span class="spinner" /> Loading library…</div>`;

  const counts = Object.fromEntries(FILTERS.map((f) => [f.id, allPhotos.filter(f.test).length]));
  const unpublished = counts.unpublished;
  const problemsCount = data.problems.conflicts.length + data.problems.unprocessed.length + data.problems.missingMetadata.length + (data.queue.errors?.length || 0);
  const processing = (data.queue.items || []).filter((i) => i.state === 'queued' || i.state === 'processing');
  const uploading = uploads.filter((u) => u.state === 'waiting' || u.state === 'uploading').length;
  const lightboxPhoto = lightbox ? data.photos.get(lightbox) : null;
  const assets = data.services?.assets || [];
  const downloading = assetsBusy(assets).sort((a, b) => Number(b.state === 'downloading') - Number(a.state === 'downloading'));
  const setupMissing = missingRecommended(assets);
  const lightboxStep = (delta) => {
    const index = flat.findIndex((p) => p.key === lightbox);
    const next = flat[index + delta];
    if (next) {
      setLightbox(next.key);
      selectOnly(next.key);
    }
  };

  const currentAlbum = album ? data.albums.find((a) => a.id === album) : null;
  const heading = currentAlbum ? currentAlbum.title || albumLabel(album) : tag ? tag : 'All photos';
  const primaryFilters = ['all', 'unpublished', 'untagged', 'nolocation', 'suggestions', 'unreviewed'];
  const moreFilters = FILTERS.filter((f) => !primaryFilters.includes(f.id));
  const nav = (id, label, count, icon, lock) => html`
    <li><a class="nav ${view === id ? 'active' : ''}" aria-current=${view === id ? 'page' : undefined} title=${lock ? `Needs ${lock.label.toLowerCase()}` : undefined} ...${link(id === 'library' ? { filter: 'all', album: null, tag: null } : { view: id })}>
      <span class="nav-label">${icon && html`<${Icon} name=${icon} size=${15} />`}${label}</span>${lock ? html`<span class="count nav-lock"><${Icon} name="download" size=${13} /></span>` : count != null && html`<span class="count">${count}</span>`}
    </a></li>`;

  return html`
    <div class="app ${dragging ? 'is-dragging' : ''} ${['library', 'map', 'bursts'].includes(view) ? '' : 'no-inspector'}" style=${{ '--tile': `${size}px` }}>
      <header class="topbar">
        <div class="brand">Lusil Studio</div>
        <div class="search">
          <${Icon} name="search" />
          <input ref=${refs.search} value=${search} placeholder=${smart ? 'Describe a photo' : 'Search'} onInput=${(e) => { setSearch(e.currentTarget.value); if (view !== 'library') setView('library'); clearSelection(); }} onKeyDown=${(e) => { if (e.key === 'Escape') { setSearch(''); e.currentTarget.blur(); } }} />
          ${data.services?.clip?.state === 'ready'
            ? html`<button type="button" class="smart-toggle ${smart ? 'on' : ''}" onClick=${() => setSmart(!smart)} title="Describe"><${Icon} name="spark" size=${13} /> Describe</button>`
            : needed(assets, 'describe')
              ? html`<button type="button" class="smart-toggle locked" onClick=${() => setModal({ type: 'setup', focus: 'clip' })} title="Needs image understanding"><${Icon} name="download" size=${13} /> Describe</button>`
              : data.services?.clip?.state === 'loading' && html`<span class="smart-toggle" title="Loading"><span class="spinner" /> Describe</span>`}
        </div>
        <div class="topbar-actions">
          ${(processing.length > 0 || uploading > 0) && html`
            <button type="button" class="activity" onClick=${() => { if (uploads.length) { setImportHidden(false); setModal({ type: 'import', files: [] }); } else go({ filter: 'unpublished' }); }}>
              <span class="spinner" />
              ${uploading > 0 && html`<span>Uploading ${uploading}</span>`}
              ${processing.length > 0 && html`<span>Processing ${processing.length}</span>`}
            </button>`}
          ${data.ai.queue > 0 && html`
            <span class="activity">
              <span class="spinner" />
              <button type="button" class="activity-link" onClick=${() => go({ view: 'settings' })}>${data.ai.job ? data.ai.job.label : 'Analysing'} ${data.ai.progress.total ? `${data.ai.progress.done}/${data.ai.progress.total}` : data.ai.queue}</button>
              <button type="button" class="activity-x" title="Cancel" onClick=${() => api.cancelAi()}><${Icon} name="x" size=${12} /></button>
            </span>`}
          ${downloading.length > 0 && html`
            <button type="button" class="activity" title=${downloading.map((a) => a.label).join(', ')} onClick=${() => setModal({ type: 'setup' })}>
              <span class="spinner" />
              <span>Downloading${downloading[0].state === 'downloading' ? ` ${Math.round(downloading[0].progress * 100)}%` : ''}${downloading.length > 1 ? ` · ${downloading.length - 1} more` : ''}</span>
            </button>`}
          ${data.services?.phone?.running && html`<button type="button" class="activity" onClick=${() => go({ view: 'settings' })}><${Icon} name="phone" size=${14} /> Phone upload</button>`}
          <div class="split-button">
            <button type="button" class="button" onClick=${() => fileInput.current.click()}><${Icon} name="upload" size=${15} /> Add photos</button>
            <button type="button" class="button" onClick=${() => folderInput.current.click()} title="Add folder"><${Icon} name="folder" size=${15} /></button>
          </div>
          <button type="button" class="button primary" onClick=${() => setModal({ type: 'publish' })} disabled=${!data.git.available}>
            Publish${unpublished ? html` <span class="count">${unpublished}</span>` : ''}
          </button>
          <button type="button" class="icon-button" title="Keyboard shortcuts" onClick=${() => setModal({ type: 'help' })}><${Icon} name="keyboard" /></button>
        </div>
        <input ref=${fileInput} type="file" multiple accept=".jpg,.jpeg,.png,.heic,.heif,image/jpeg,image/png,image/heic,image/heif" hidden onChange=${(e) => { openImport([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
        <input ref=${folderInput} type="file" webkitdirectory multiple hidden onChange=${(e) => { openImport([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
      </header>

      ${!connected && html`<div class="banner">Reconnecting to the admin server…</div>`}

      <nav class="sidebar">
        <ul>
          ${nav('library', 'Photos', allPhotos.length, 'grid')}
          ${nav('people', 'People', data.ai.faceStats?.people || null, 'person', !(data.ai.faceStats?.scanned > 0) && needed(assets, 'people'))}
          ${nav('map', 'Map', null, 'map')}
          ${nav('bursts', 'Similar shots', null, 'layers', !(data.ai.indexSize > 0) && needed(assets, 'similar'))}
          ${nav('tags', 'Tags', data.tags.length, 'tag')}
        </ul>
        <h4>Albums</h4>
        <ul class="albums">
          ${data.albums.map((a) => html`
            <li key=${a.id} class="album-item ${view === 'library' && album === a.id ? 'active' : ''}">
              <a class="nav ${view === 'library' && album === a.id ? 'active' : ''}" aria-current=${view === 'library' && album === a.id ? 'page' : undefined} ...${link({ album: view === 'library' && album === a.id ? null : a.id, tag: null })} title=${[a.title && albumLabel(a.id), dateRange(a.from, a.to)].filter(Boolean).join(' · ')}>
                <span class="album-name">${a.title || albumLabel(a.id)}</span>
                <span class="count">${a.unpublished ? html`<span class="pill-new">${a.unpublished}</span>` : ''}${a.count}</span>
              </a>
              ${view === 'library' && album === a.id && html`<button type="button" class="album-clear" title="Show all albums" aria-label="Show all albums" onClick=${() => go({ album: null })}><${Icon} name="x" size=${13} /></button>`}
            </li>`)}
        </ul>
        <ul class="sidebar-foot">
          ${setupMissing.length > 0 && html`<li><button type="button" class="nav" onClick=${() => setModal({ type: 'setup' })}><span class="nav-label"><${Icon} name="download" size=${15} />Set up</span><span class="count">${setupMissing.length}</span></button></li>`}
          ${problemsCount > 0 && html`<li><a class="nav ${view === 'problems' ? 'active' : ''}" aria-current=${view === 'problems' ? 'page' : undefined} ...${link({ view: 'problems' })}><span class="nav-label"><${Icon} name="warn" size=${15} />Needs attention</span><span class="count warn">${problemsCount}</span></a></li>`}
          ${nav('settings', 'Settings', null, 'settings')}
        </ul>
      </nav>

      <main class="content">
        ${view === 'library' && html`
          <div class="content-head">
            <div class="content-title">
              ${album && editingAlbum
                ? html`<input class="inline-input album-title-input" value=${currentAlbum?.title || ''} placeholder=${albumLabel(album)}
                    ref=${(el) => el && el !== document.activeElement && el.focus()}
                    onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setEditingAlbum(false); e.stopPropagation(); } }}
                    onBlur=${(e) => { const title = e.currentTarget.value; setEditingAlbum(false); if (title !== (currentAlbum?.title || '')) api.albumInfo(album, { title }).then((r) => remember('Album renamed', r.undo)).catch((err) => toast(err.message, 'error')); }} />`
                : html`<h1>${heading}</h1>`}
              ${album && !editingAlbum && html`<button type="button" class="icon-button" title="Rename album" onClick=${() => setEditingAlbum(true)}><${Icon} name="pencil" size=${14} /></button>`}
              ${tag && html`<button type="button" class="chip chip-scope" onClick=${() => go({ tag: null })}><${Icon} name="tag" size=${12} /> ${tag} <${Icon} name="x" size=${12} /></button>`}
              <span class="muted">${plural(visible.length, 'photo')}${selection.size ? ` · ${selection.size} selected` : ''}</span>
            </div>
            <div class="content-tools">
              ${flat.length > 0 && html`<button type="button" class="button small" onClick=${() => setCull(focusKey || flat[0].key)} title="Review (R)"><${Icon} name="flag" size=${14} /> Review</button>`}
              ${selection.size > 0
                ? html`<button type="button" class="button small" onClick=${clearSelection}><${Icon} name="x" size=${14} /> Clear selection</button>`
                : visible.length > 0 && html`<button type="button" class="button small" onClick=${() => setSelection(new Set(flat.map((p) => p.key)))}><${Icon} name="check" size=${14} /> Select all</button>`}
              <select class="control" value=${group} onChange=${(e) => { setGroup(e.currentTarget.value); storageSet('group', e.currentTarget.value); }} aria-label="Group by">
                <option value="album">By album</option>
                <option value="month">By month</option>
                <option value="none">No grouping</option>
              </select>
              <select class="control" value=${sort} onChange=${(e) => { setSort(e.currentTarget.value); storageSet('sort', e.currentTarget.value); }} aria-label="Sort">
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="name">File name</option>
                <option value="rating">Rating</option>
              </select>
              <input type="range" min="90" max="320" step="10" value=${size} onInput=${(e) => { const v = Number(e.currentTarget.value); setSize(v); storageSet('size', v); }} aria-label="Thumbnail size" />
            </div>
          </div>
          <div class="filter-bar">
            ${primaryFilters.map((id) => {
              const f = FILTERS.find((x) => x.id === id);
              return html`<button type="button" key=${id} class="filter-chip ${filter === id ? 'on' : ''}" onClick=${() => go({ filter: id })}>${id === 'all' ? 'All' : f.label}${id !== 'all' ? html` <span class="count">${counts[id]}</span>` : ''}</button>`;
            })}
            <select class="filter-chip filter-more ${moreFilters.some((f) => f.id === filter) ? 'on' : ''}" value=${moreFilters.some((f) => f.id === filter) ? filter : ''} onChange=${(e) => go({ filter: e.currentTarget.value || 'all' })} aria-label="More filters">
              <option value="">More…</option>
              ${moreFilters.map((f) => html`<option value=${f.id}>${f.label} (${counts[f.id]})</option>`)}
            </select>
          </div>
          <div class="grid-scroll">
            ${processing.length > 0 && html`
              <section class="grid-section">
                <h2 class="section-title">Processing <span class="muted">${processing.length}</span></h2>
                <div class="grid">
                  ${processing.slice(0, 40).map((item) => html`<div class="tile tile-pending" key=${item.rel} title=${item.rel}><span class="spinner" /><span class="pending-name">${item.rel.split('/').pop()}</span></div>`)}
                </div>
              </section>`}
            ${visible.length === 0 && processing.length === 0 && html`
              <div class="empty">
                ${allPhotos.length === 0
                  ? html`<h2>No photos yet</h2><button type="button" class="button primary" onClick=${() => fileInput.current.click()}><${Icon} name="upload" size=${15} /> Add photos</button>`
                  : html`<h2>No photos</h2>${(filter !== 'all' || album || tag || search) && html`<button type="button" class="button small" onClick=${() => { setSearch(''); go({ filter: 'all', album: null, tag: null }); }}>Show all photos</button>`}`}
              </div>`}
            ${sections.map((section) => html`
              <section class="grid-section" key=${section.id}>
                ${section.title && html`
                  <h2 class="section-title">
                    ${section.title} <span class="muted">${section.items.length}${section.subtitle ? ` · ${section.subtitle}` : ''}</span>
                    <button type="button" class="button small section-select" onClick=${(e) => {
                      const keys = section.items.map((p) => p.key);
                      setSelection(new Set(e.metaKey || e.ctrlKey || e.shiftKey ? [...selection, ...keys] : keys));
                    }}>Select</button>
                  </h2>`}
                <div class="grid">
                  ${section.items.map((p) => html`<${Tile} key=${p.key} photo=${p} selected=${selection.has(p.key)} focused=${focusKey === p.key} onClick=${onTileClick} onOpen=${onTileOpen} />`)}
                </div>
              </section>`)}
          </div>`}
        ${view === 'tags' && html`<${TagsView} tags=${data.tags} presets=${data.presets} actions=${actions} onShowTag=${(name) => go({ tag: name, filter: 'all', album: null })} />`}
        ${view === 'map' && html`<${MapView} photos=${visible} selection=${selection} config=${data.config} actions=${actions} onSelect=${(key, e) => handlers.current.click(key, e || {})} />`}
        ${view === 'people' && html`<${PeopleView} version=${data.photos} tags=${data.tags} actions=${actions} ai=${data.ai} assets=${assets} person=${person} onShowTag=${(name) => go({ tag: name, filter: 'all', album: null })} />`}
        ${view === 'bursts' && html`<${BurstsView} photosByKey=${data.photos} actions=${actions} ai=${data.ai} assets=${assets} onSelect=${(keys) => { go({}); setSelection(new Set(keys)); }} />`}
        ${view === 'settings' && html`<${SettingsView} section=${section} services=${{ ...data.services, albums: data.albums }} ai=${data.ai} photos=${allPhotos} config=${data.config} actions=${actions} photosByKey=${data.photos} siteTheme=${data.siteTheme} />`}
        ${view === 'problems' && html`<${ProblemsView} problems=${data.problems} photosByKey=${data.photos} queue=${data.queue} actions=${actions} />`}
      </main>

      ${['library', 'map', 'bursts'].includes(view) && html`<aside class="inspector">
        ${selected.length === 0 && html`<${LibrarySummary} counts=${counts} go=${go} />`}
        ${selected.length > 0 && html`
          <div class="inspector-head">
            <strong>${selected.length === 1 ? selected[0].name : plural(selected.length, 'photo')}</strong>
            <button type="button" class="icon-button" title="Deselect (Esc)" aria-label="Deselect" onClick=${clearSelection}><${Icon} name="x" /></button>
          </div>`}
        ${selected.length === 1 && html`<${SingleEditor} key=${selected[0].key} photo=${selected[0]} allPhotos=${allPhotos} tags=${data.tags} actions=${actions} ai=${data.ai} refs=${refs} config=${data.config} presets=${data.presets} clip=${data.services?.clip} assets=${assets} />`}
        ${selected.length > 1 && html`<${BatchEditor} photos=${selected} allPhotos=${allPhotos} tags=${data.tags} actions=${actions} ai=${data.ai} refs=${refs} presets=${data.presets} clip=${data.services?.clip} assets=${assets} />`}
      </aside>`}

      ${dragging && html`<div class="drop-overlay"><div><${Icon} name="upload" size=${40} /><p>Drop to add photos</p></div></div>`}

      ${modal?.type === 'import' && html`
        <${ImportDialog}
          files=${modal.files}
          albums=${data.albums}
          nextAlbum=${data.nextAlbum}
          currentAlbum=${album}
          uploads=${uploads}
          setUploads=${setUploads}
          hidden=${importHidden}
          onHide=${() => setImportHidden(true)}
          onClose=${() => { setModal(null); setImportHidden(false); if (!uploads.some((u) => u.state === 'waiting' || u.state === 'uploading')) setUploads([]); }}
          onDone=${(albumId, results) => {
            const added = results.filter((r) => r.status === 'imported').length;
            setSearch('');
            go({ album: albumId, filter: 'unpublished', tag: null });
            if (importHidden) toast(`Added ${plural(added, 'photo')} to ${albumLabel(albumId)}`);
          }}
        />`}
      ${modal?.type === 'publish' && html`<${PublishDialog} onClose=${() => setModal(null)} toast=${toast} />`}
      ${modal?.type === 'help' && html`<${ShortcutsHelp} onClose=${() => setModal(null)} />`}
      ${modal?.type === 'setup' && html`<${SetupDialog} assets=${assets} focus=${modal.focus} project=${data.root} toast=${toast} onClose=${() => setModal(null)} />`}
      ${modal?.type === 'gpx' && html`<${GpxDialog} keys=${modal.keys} onClose=${() => setModal(null)} actions=${actions} photosByKey=${data.photos} />`}
      ${cull && html`<${CullMode} photos=${flat} startKey=${cull} actions=${actions} onClose=${() => setCull(null)} />`}
      ${modal?.type === 'confirm' && html`<${Confirm} ...${modal} onClose=${() => setModal(null)} />`}
      ${lightboxPhoto && html`<${Lightbox} photo=${lightboxPhoto} onClose=${() => setLightbox(null)} onStep=${lightboxStep} />`}

      <${Toasts} toasts=${toasts} onUndo=${(t) => { setToasts((prev) => prev.filter((x) => x.id !== t.id)); runUndo(t.undo); }} onClose=${(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
