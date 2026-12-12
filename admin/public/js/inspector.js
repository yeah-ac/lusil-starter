import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, Icon, albumLabel, exposureLabel, plural, storageGet, storageSet } from './lib.js';
import { TagInput, SuggestionChip } from './tag-input.js';
import { LocationEditor } from './location.js';
import { NeedsDownload, needed } from './downloads.js';

const NEARBY_MINUTES = 180;

function nearbyLocations(allPhotos, selected) {
  const keys = new Set(selected.map((p) => p.key));
  const times = selected.map((p) => p.createdAt).filter(Boolean).map((t) => new Date(t).getTime());
  if (times.length === 0) return [];
  const from = Math.min(...times);
  const to = Math.max(...times);
  const seen = new Set();
  return allPhotos
    .filter((p) => p.lat != null && p.createdAt && !keys.has(p.key))
    .map((p) => {
      const t = new Date(p.createdAt).getTime();
      const gap = t < from ? from - t : t > to ? t - to : 0;
      return { p, minutes: Math.round(gap / 60000), after: t > to };
    })
    .filter((n) => n.minutes <= NEARBY_MINUTES)
    .sort((a, b) => a.minutes - b.minutes)
    .filter(({ p }) => {
      const cell = `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
      if (seen.has(cell)) return false;
      seen.add(cell);
      return true;
    })
    .slice(0, 4)
    .map(({ p, minutes, after }) => ({ key: p.key, name: p.name, thumb: p.thumb, lat: p.lat, lng: p.lng, minutes, after }));
}

function StatusBadge({ status }) {
  const labels = { new: 'New — not published', modified: 'Changed — not published', published: 'Published' };
  return html`<span class="badge badge-${status}">${labels[status] || status}</span>`;
}

function CaptionEditor({ photo, onSave, textareaRef, hint }) {
  const [value, setValue] = useState(photo.description);
  const [state, setState] = useState('');
  const focused = useRef(false);
  const timer = useRef(null);

  useEffect(() => {
    if (!focused.current) setValue(photo.description);
  }, [photo.key, photo.description]);

  useEffect(() => () => clearTimeout(timer.current), [photo.key]);

  const save = async (text) => {
    clearTimeout(timer.current);
    if (text.trim() === photo.description) return;
    setState('saving');
    try {
      await onSave(text);
      setState('saved');
    } catch {
      setState('error');
    }
  };

  return html`
    <div class="caption">
      <textarea
        ref=${textareaRef}
        rows="3"
        value=${value}
        placeholder="Caption"
        onFocus=${() => { focused.current = true; }}
        onBlur=${(e) => { focused.current = false; save(e.currentTarget.value); }}
        onInput=${(e) => {
          const text = e.currentTarget.value;
          setValue(text);
          setState('');
          clearTimeout(timer.current);
          timer.current = setTimeout(() => save(text), 900);
        }}
        onKeyDown=${(e) => {
          if (e.key === 'Escape') { e.currentTarget.blur(); e.stopPropagation(); }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.currentTarget.blur(); }
        }}
      />
      <p class="hint" role="status">
        ${state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'error' ? 'Couldn’t save' : hint || ''}
      </p>
    </div>
  `;
}

function Suggestions({ photos, actions, ai, onHover, single, assets }) {
  // Same-day and nearby suggestions need no download. Flag a missing one only where it would add something for these photos.
  const relevant = { faces: photos.some((p) => !p.faceScanned), similar: photos.some((p) => !p.indexed), places: photos.some((p) => p.lat != null) };
  const missing = Object.keys(relevant).filter((f) => relevant[f]).map((f) => needed(assets, f)).filter(Boolean);
  const gate = missing.length > 0 && html`<${NeedsDownload} assets=${missing} toast=${actions.toast} />`;
  const keysWithout = photos.filter((p) => !p.analysed).map((p) => p.key);

  // tag -> { item, keys }
  const grouped = useMemo(() => {
    const map = new Map();
    for (const p of photos) {
      for (const kind of ['face', 'content']) {
        for (const item of p.suggestions?.[kind] || []) {
          const id = `${kind}:${item.tag}`;
          if (!map.has(id)) map.set(id, { kind, item, keys: [] });
          const g = map.get(id);
          g.keys.push(p.key);
          if (kind === 'face' && item.distance < g.item.distance) g.item = item;
          if (kind === 'content' && item.score > g.item.score) g.item = item;
        }
      }
    }
    return [...map.values()].sort((a, b) => (a.kind === b.kind ? b.keys.length - a.keys.length : a.kind === 'face' ? -1 : 1));
  }, [photos]);

  const aiUsable = ai && (ai.faces || ai.content);

  if (grouped.length === 0) {
    return html`
      <div class="suggestions-empty">
        ${keysWithout.length > 0 && aiUsable
          ? html`<button type="button" class="button small" onClick=${() => actions.suggest(keysWithout)}>
              <${Icon} name="spark" size=${14} /> Analyse${photos.length > 1 ? ` ${plural(keysWithout.length, 'photo')}` : ''}
            </button>`
          : null}
        ${gate}
      </div>`;
  }

  const accept = (g) => actions.edit(g.keys, { type: 'addTags', tags: [g.item.tag] }, `Added “${g.item.tag}”${g.keys.length > 1 ? ` to ${g.keys.length} photos` : ''}`);
  const dismiss = (g) => actions.dismiss(g.keys, [g.item.tag], `Dismissed “${g.item.tag}”`);
  // "Confident" = strong face match, or a tag borrowed from same-day / nearby / similar photos.
  // Place-name and CLIP guesses are shown but never bulk-added.
  const evidence = (g) => (g.item.reasons || []).some((r) => r === 'time' || r === 'place' || r === 'similar');
  const strong = grouped.filter((g) => (g.kind === 'face' ? g.item.confidence === 'high' : g.item.score >= 0.7 && evidence(g)));

  return html`
    <div class="suggestions">
      <div class="suggestion-list">
        ${grouped.map((g, i) => html`
          <${SuggestionChip}
            key=${`${g.kind}:${g.item.tag}`}
            item=${g.item}
            kind=${g.kind}
            count=${photos.length > 1 ? g.keys.length : null}
            shortcut=${single && i < 9 ? String(i + 1) : null}
            onAccept=${() => accept(g)}
            onDismiss=${() => dismiss(g)}
            onHover=${g.kind === 'face' ? onHover : null}
          />`)}
      </div>
      <div class="suggestion-actions">
        ${strong.length > 0 && html`<button type="button" class="link" onClick=${() => {
          for (const g of strong) accept(g);
        }}>Add ${strong.length === grouped.length ? 'all' : `${strong.length} confident`}</button>`}
        <button type="button" class="link muted" onClick=${() => actions.dismiss(photos.map((p) => p.key), grouped.map((g) => g.item.tag), 'Dismissed suggestions')} >Dismiss</button>
      </div>
      ${gate}
    </div>
  `;
}

/** Tag ideas from the picture alone (CLIP), already mapped onto existing tags or written in the user's style. */
function ImageIdeas({ photos, actions, clip, assets }) {
  const grouped = useMemo(() => {
    const map = new Map();
    for (const p of photos) {
      for (const item of p.ideas || []) {
        const key = item.tag.toLowerCase();
        if (!map.has(key)) map.set(key, { item, keys: [] });
        const g = map.get(key);
        g.keys.push(p.key);
        if (item.score > g.item.score) g.item = item;
      }
    }
    return [...map.values()].sort((a, b) => b.keys.length - a.keys.length || b.item.score - a.item.score);
  }, [photos]);

  const lock = needed(assets, 'ideas');
  if (lock && grouped.length === 0) {
    return html`<div class="ideas"><span class="ideas-label">From the image</span><${NeedsDownload} assets=${[lock]} toast=${actions.toast} /></div>`;
  }
  if (clip && !lock && (clip.state === 'stopped' || clip.state === 'error') && grouped.length === 0) {
    return html`<div class="ideas"><span class="ideas-label">From the image</span><button type="button" class="link" onClick=${() => actions.openSettings('search')}>Turn on</button></div>`;
  }
  if (grouped.length === 0) return null;
  const n = photos.length;
  return html`
    <div class="ideas">
      <span class="ideas-label">From the image</span>
      <div class="suggestion-list">
        ${grouped.map((g) => html`
          <${SuggestionChip}
            key=${g.item.tag}
            item=${g.item}
            kind="idea"
            count=${n > 1 ? g.keys.length : null}
            onAccept=${() => actions.edit(g.keys, { type: 'addTags', tags: [g.item.tag] }, `Added “${g.item.tag}”${g.keys.length > 1 ? ` to ${g.keys.length} photos` : ''}`)}
            onDismiss=${() => actions.dismiss(g.keys, [g.item.tag], `Dismissed “${g.item.tag}”`)}
          />`)}
      </div>
    </div>
  `;
}

export function shortcutSuggestions(photo) {
  if (!photo?.suggestions) return [];
  const list = [...(photo.suggestions.face || []).map((item) => ({ kind: 'face', item })), ...(photo.suggestions.content || []).map((item) => ({ kind: 'content', item }))];
  return list.slice(0, 9).map((s) => s.item.tag);
}

/** Pick / reject, star rating and "hide from site" for one or many photos. */
function Curation({ photos, actions }) {
  const keys = photos.map((p) => p.key);
  const flags = new Set(photos.map((p) => p.flag || null));
  const flag = flags.size === 1 ? [...flags][0] : 'mixed';
  const ratings = new Set(photos.map((p) => p.rating || 0));
  const rating = ratings.size === 1 ? [...ratings][0] : null;
  const hidden = photos.every((p) => p.hidden);
  const someHidden = photos.some((p) => p.hidden);
  const n = photos.length > 1 ? ` (${photos.length})` : '';
  return html`
    <div class="curation">
      <div class="segmented" role="group" aria-label="Pick or reject">
        <button type="button" class=${flag === 'pick' ? 'on pick' : ''} title="Pick (P)" onClick=${() => actions.flag(keys, flag === 'pick' ? null : 'pick', flag === 'pick' ? 'Flag cleared' : `Picked${n}`)}><${Icon} name="flag" size=${14} /> Pick</button>
        <button type="button" class=${flag === 'reject' ? 'on reject' : ''} title="Reject (X)" onClick=${() => actions.flag(keys, flag === 'reject' ? null : 'reject', flag === 'reject' ? 'Flag cleared' : `Rejected${n}`)}><${Icon} name="x" size=${14} /> Reject</button>
      </div>
      <span class="stars" title=${rating == null ? 'Mixed ratings' : `${rating} stars`}>
        ${[1, 2, 3, 4, 5].map((v) => html`<button type="button" class=${rating != null && v <= rating ? 'on' : ''} onClick=${() => actions.rating(keys, v === rating ? 0 : v, `Rated ${v}${n}`)} aria-label=${`${v} stars`}><${Icon} name="star" size=${15} /></button>`)}
      </span>
      <span class="spacer" />
      <button type="button" class="button small ${hidden ? 'on-warn' : ''}" title="Hide from site" onClick=${() => actions.edit(keys, { type: 'setHidden', value: !hidden }, hidden ? `Back on the site${n}` : `Hidden from the site${n}`)}>
        <${Icon} name="eyeOff" size=${14} /> ${hidden ? 'Hidden' : someHidden ? 'Hide all' : 'Hide'}
      </button>
    </div>
  `;
}

function Presets({ presets, keys, actions }) {
  if (!presets?.length) return null;
  return html`
    <div class="presets">
      <span class="muted">Presets:</span>
      ${presets.map((p) => html`<button type="button" class="chip chip-preset" key=${p.name} title=${p.tags.join(', ')} onClick=${() => actions.edit(keys, { type: 'addTags', tags: p.tags }, `Applied “${p.name}”${keys.length > 1 ? ` to ${keys.length} photos` : ''}`)}><${Icon} name="layers" size=${12} /> ${p.name}</button>`)}
    </div>
  `;
}

const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

function DateEditor({ photos, actions }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [shift, setShift] = useState({ hours: 0, minutes: 0 });
  const keys = photos.map((p) => p.key);
  if (photos.length === 1 && !editing) {
    return html`<button type="button" class="link" onClick=${() => { setValue(toLocalInput(photos[0].createdAt)); setEditing(true); }}>${photos[0].createdAt ? 'Change date' : 'Set date'}</button>`;
  }
  if (photos.length === 1) {
    return html`<div class="date-edit">
      <input type="datetime-local" step="1" value=${value} onInput=${(e) => setValue(e.currentTarget.value)} />
      <button type="button" class="button small primary" disabled=${!value} onClick=${() => { actions.edit(keys, { type: 'setDate', iso: new Date(value).toISOString() }, 'Date changed'); setEditing(false); }}>Save</button>
      <button type="button" class="link muted" onClick=${() => setEditing(false)}>Cancel</button>
    </div>`;
  }
  const minutes = Number(shift.hours) * 60 + Number(shift.minutes);
  return html`<div class="date-edit">
    <span class="muted">Shift times by</span>
    <input type="number" value=${shift.hours} onInput=${(e) => setShift({ ...shift, hours: e.currentTarget.value })} aria-label="Hours" /> h
    <input type="number" value=${shift.minutes} onInput=${(e) => setShift({ ...shift, minutes: e.currentTarget.value })} aria-label="Minutes" /> min
    <button type="button" class="button small" disabled=${!minutes} onClick=${() => actions.edit(keys, { type: 'shiftTime', minutes }, `Shifted ${plural(keys.length, 'photo')} by ${minutes} min`)}>Apply</button>
  </div>`;
}

function Details({ photo }) {
  const rows = [
    ['Taken', [photo.date, photo.time].filter(Boolean).join(' · ') || '—'],
    ['Camera', photo.camera || '—'],
    ['Exposure', [photo.fNumber && `ƒ/${photo.fNumber}`, exposureLabel(photo.exposure), photo.iso && `ISO ${photo.iso}`, photo.focal && `${photo.focal}mm`].filter(Boolean).join('  ') || '—'],
    ['File', `${albumLabel(photo.album)} / ${photo.name}`],
  ];
  return html`
    <dl class="details">
      ${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}
    </dl>
    ${!photo.createdAt && html`<p class="hint"><${Icon} name="warn" size=${13} /> No capture date</p>`}
    ${photo.colors.length > 0 && html`<div class="swatches">${photo.colors.map((c) => html`<span style=${{ background: c }} title=${c} />`)}</div>`}
  `;
}

const faceStyle = (box) => ({ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
const sameBox = (a, b) => a && b && Math.abs(a.x - b.x) < 0.002 && Math.abs(a.y - b.y) < 0.002;

/** A square crop around a face, cut from the small image in the browser (keeps the aspect ratio). */
function FaceCrop({ photo, box, size = 56 }) {
  const [ratio, setRatio] = useState(photo.width && photo.height ? photo.height / photo.width : 2 / 3);
  // Work in units of the image width so the crop stays square in pixels.
  const bw = box.w;
  const bh = box.h * ratio;
  const side = Math.max(bw, bh) * 1.25;
  const cx = box.x + box.w / 2;
  const cy = (box.y + box.h / 2) * ratio;
  const width = size / side;
  return html`<span class="face-crop" style=${{ width: `${size}px`, height: `${size}px` }}>
    <img
      src=${photo.small}
      alt=""
      style=${{ width: `${width}px`, left: `${-(cx - side / 2) * width}px`, top: `${-(cy - side / 2) * width}px` }}
      onLoad=${(e) => setRatio(e.currentTarget.naturalHeight / e.currentTarget.naturalWidth)}
    />
  </span>`;
}

function FacePanel({ photo, face, index, total, tags, actions, onClose, onStep }) {
  const peopleFirst = useMemo(() => [...tags].sort((a, b) => Number(b.person) - Number(a.person)), [tags]);
  const label = (action, person, text) => actions.labelFace(photo.key, face.box, action, person, text);
  return html`
    <div class="face-panel" onKeyDown=${(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div class="face-panel-head">
        <${FaceCrop} photo=${photo} box=${face.box} />
        <div>
          <strong>${face.state === 'named' ? face.person : face.state === 'suggested' ? `${face.person}?` : face.state === 'ignored' ? 'Ignored' : 'Who is this?'}</strong>
          <span class="muted">Face ${index + 1} of ${total}${face.state === 'suggested' ? ` · ${face.confidence === 'high' ? 'likely' : 'possible'} match` : ''}</span>
        </div>
        <span class="spacer" />
        ${total > 1 && html`<button type="button" class="icon-button" title="Next face" onClick=${onStep}><${Icon} name="chevronR" /></button>`}
        <button type="button" class="icon-button" title="Close (Esc)" onClick=${onClose}><${Icon} name="x" /></button>
      </div>
      ${face.state === 'suggested' && html`
        <div class="row-actions">
          <button type="button" class="button small primary" onClick=${() => label('name', face.person, `Named ${face.person}`)}><${Icon} name="check" size=${14} /> Yes, ${face.person}</button>
          <button type="button" class="button small" onClick=${() => label('reject', face.person, `Not ${face.person}`)}>No</button>
        </div>`}
      <${TagInput}
        tags=${[]}
        chips=${false}
        allTags=${peopleFirst}
        placeholder="Name"
        onAdd=${(name) => label('name', name, `Named ${name}`)}
      />
      <div class="row-actions">
        ${face.state !== 'ignored' && html`<button type="button" class="link muted" onClick=${() => label('ignore', null, 'Face ignored')} >Not a person</button>`}
        ${(face.state === 'named' || face.state === 'ignored') && html`<button type="button" class="link muted" onClick=${() => label('clear', null, 'Face label cleared')}>Clear</button>`}
      </div>
    </div>
  `;
}

export function SingleEditor({ photo, allPhotos, tags, actions, ai, refs, config, presets, clip, assets }) {
  const [hoverFace, setHoverFace] = useState(null);
  const [activeFace, setActiveFace] = useState(null);
  const [showFaces, setShowFaces] = useState(() => storageGet('showFaces', true));
  const faces = photo.faces || [];
  const active = activeFace != null ? faces[activeFace] : null;
  useEffect(() => setActiveFace(null), [photo.key]);
  const nearby = useMemo(() => (photo.lat == null ? nearbyLocations(allPhotos, [photo]) : []), [photo.key, photo.lat, allPhotos.length]);
  const keys = [photo.key];

  return html`
    <div class="inspector-body">
      <figure class="preview" onDblClick=${() => actions.openLightbox(photo.key)}>
        <span class="preview-frame">
          <img src=${photo.small} alt=${photo.description || photo.name} key=${photo.key} />
          ${showFaces && faces.map((f, i) => html`
            <button
              type="button"
              key=${`${f.box.x},${f.box.y}`}
              class="face face-${f.state} ${sameBox(hoverFace?.box, f.box) || activeFace === i ? 'face-hot' : ''}"
              style=${faceStyle(f.box)}
              title=${f.state === 'named' ? f.person : f.state === 'suggested' ? `${f.person}? Click to confirm` : 'Click to name'}
              onClick=${(e) => { e.stopPropagation(); setActiveFace(activeFace === i ? null : i); }}
              onDblClick=${(e) => e.stopPropagation()}
            >
              <span class="face-label">${f.state === 'named' ? f.person : f.state === 'suggested' ? `${f.person}?` : f.state === 'ignored' ? '' : '?'}</span>
            </button>`)}
        </span>
      </figure>
      <${Curation} photos=${[photo]} actions=${actions} />
      ${active && html`<${FacePanel}
        photo=${photo}
        face=${active}
        index=${activeFace}
        total=${faces.length}
        tags=${tags}
        actions=${actions}
        onClose=${() => setActiveFace(null)}
        onStep=${() => setActiveFace((activeFace + 1) % faces.length)}
      />`}
      <div class="preview-bar">
        <${StatusBadge} status=${photo.status} />
        ${photo.conflict && html`<span class="badge badge-warn" >Same name</span>`}
        <span class="spacer" />
        <button type="button" class="icon-button" title="Previous (←)" onClick=${() => actions.step(-1)}><${Icon} name="chevronL" /></button>
        <button type="button" class="icon-button" title="Next (→)" onClick=${() => actions.step(1)}><${Icon} name="chevronR" /></button>
        ${faces.length > 0 && html`<button type="button" class="icon-button ${showFaces ? 'on' : ''}" title=${showFaces ? 'Hide faces' : `Show ${plural(faces.length, 'face')}`} onClick=${() => { setShowFaces(!showFaces); storageSet('showFaces', !showFaces); }}><${Icon} name="person" /></button>`}
        <button type="button" class="icon-button" title="View large (Space)" onClick=${() => actions.openLightbox(photo.key)}><${Icon} name="external" /></button>
      </div>

      <section class="field-group">
        <h3><${Icon} name="tag" size=${14} /> Tags</h3>
        <${TagInput}
          tags=${photo.keywords}
          allTags=${tags}
          inputRef=${refs.tags}
          onAdd=${(tag) => actions.edit(keys, { type: 'addTags', tags: [tag] }, `Added “${tag}”`)}
          onRemove=${(tag) => actions.edit(keys, { type: 'removeTags', tags: [tag] }, `Removed “${tag}”`)}
        />
        <${Suggestions} photos=${[photo]} actions=${actions} ai=${ai} onHover=${setHoverFace} single assets=${assets} />
        <${ImageIdeas} photos=${[photo]} actions=${actions} clip=${clip} assets=${assets} />
        <${Presets} presets=${presets} keys=${keys} actions=${actions} />
      </section>

      <section class="field-group">
        <h3><${Icon} name="quote" size=${14} /> Caption</h3>
        <${CaptionEditor}
          photo=${photo}
          textareaRef=${refs.caption}
          hint=${config?.ui?.captionHint}
          onSave=${(value) => actions.edit(keys, { type: 'setDescription', value }, value ? 'Caption saved' : 'Caption cleared', { quiet: true })}
        />
      </section>

      <section class="field-group">
        <h3><${Icon} name="pin" size=${14} /> Location</h3>
        <${LocationEditor}
          points=${[{ lat: photo.lat, lng: photo.lng }]}
          nearby=${nearby}
          focusRef=${refs.location}
          onSet=${(lat, lng) => actions.edit(keys, { type: 'setLocation', lat, lng }, 'Location set')}
          onClear=${() => actions.edit(keys, { type: 'clearLocation' }, 'Location cleared')}
        />
      </section>

      <section class="field-group">
        <h3>Details</h3>
        <${Details} photo=${photo} />
        <div class="row-actions">
          <a class="link" href=${photo.full} target="_blank" rel="noreferrer">Open full size</a>
          ${config?.site?.url && html`<a class="link" href=${config.site.url.replace(/\/$/, '') + config.site.photoUrl.replace('{slug}', photo.slug).replace('{id}', photo.id)} target="_blank" rel="noreferrer" title=${`Opens ${config.site.url}`}>View on site</a>`}
          <${DateEditor} photos=${[photo]} actions=${actions} />
          ${photo.overridden.length > 0 && html`<span class="muted">Edited: ${photo.overridden.join(', ')}</span>`}
        </div>
        ${photo.status === 'new' && html`
          <div class="row-actions">
            <button type="button" class="link danger" onClick=${() => actions.discard([photo.key])}><${Icon} name="trash" size=${14} /> Discard this photo</button>
          </div>`}
      </section>
    </div>
  `;
}

export function BatchEditor({ photos, allPhotos, tags, actions, ai, refs, presets, clip, assets }) {
  const keys = photos.map((p) => p.key);
  const n = photos.length;
  const [caption, setCaption] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [showAllSome, setShowAllSome] = useState(false);

  const tagUse = useMemo(() => {
    const counts = new Map();
    for (const p of photos) for (const t of p.keywords) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [photos]);
  const onAll = tagUse.filter(([, c]) => c === n).map(([t]) => t);
  const onSome = tagUse.filter(([, c]) => c < n);

  const captions = new Set(photos.map((p) => p.description));
  const located = photos.filter((p) => p.lat != null);
  const distinctPlaces = new Set(located.map((p) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`));
  const nearby = useMemo(() => nearbyLocations(allPhotos, photos), [keys.join('|'), allPhotos.length]);
  const fresh = photos.filter((p) => p.status === 'new');

  const setLocation = (lat, lng) => {
    const target = onlyMissing && located.length > 0 ? photos.filter((p) => p.lat == null).map((p) => p.key) : keys;
    if (target.length === 0) return;
    actions.edit(target, { type: 'setLocation', lat, lng }, `Location set for ${plural(target.length, 'photo')}`);
  };

  return html`
    <div class="inspector-body">
      <${Curation} photos=${photos} actions=${actions} />
      <div class="batch-strip">
        ${photos.slice(0, 18).map((p) => html`<img key=${p.key} src=${p.thumb} alt="" onClick=${() => actions.select(p.key)} title=${p.name} />`)}
        ${n > 18 && html`<span class="more">+${n - 18}</span>`}
      </div>

      <section class="field-group">
        <h3><${Icon} name="tag" size=${14} /> Tags</h3>
        <${TagInput}
          tags=${onAll}
          allTags=${tags}
          inputRef=${refs.tags}
          placeholder="Add tag"
          onAdd=${(tag) => actions.edit(keys, { type: 'addTags', tags: [tag] }, `Added “${tag}” to ${n} photos`)}
          onRemove=${(tag) => actions.edit(keys, { type: 'removeTags', tags: [tag] }, `Removed “${tag}” from ${n} photos`)}
        />
        ${onSome.length > 0 && html`
          <div class="some-tags">
            <span class="muted">On some:</span>
            ${(showAllSome ? onSome : onSome.slice(0, 24)).map(([tag, count]) => html`
              <span class="chip chip-partial" key=${tag}>
                <button type="button" class="chip-main" title="Add “${tag}” to all ${n}" onClick=${() => actions.edit(keys, { type: 'addTags', tags: [tag] }, `Added “${tag}” to ${n} photos`)}>
                  ${tag} <span class="muted">${count}/${n}</span>
                </button>
                <button type="button" class="chip-x" title="Remove from ${count}" onClick=${() => actions.edit(keys, { type: 'removeTags', tags: [tag] }, `Removed “${tag}” from ${plural(count, 'photo')}`)}><${Icon} name="x" size=${12} /></button>
              </span>`)}
            ${onSome.length > 24 && html`<button type="button" class="link" onClick=${() => setShowAllSome(!showAllSome)}>${showAllSome ? 'Show fewer' : `+${onSome.length - 24} more`}</button>`}
          </div>`}
        <${Suggestions} photos=${photos} actions=${actions} ai=${ai} assets=${assets} />
        <${ImageIdeas} photos=${photos} actions=${actions} clip=${clip} assets=${assets} />
        <${Presets} presets=${presets} keys=${keys} actions=${actions} />
      </section>

      <section class="field-group">
        <h3><${Icon} name="quote" size=${14} /> Caption</h3>
        <textarea
          ref=${refs.caption}
          rows="2"
          value=${caption}
          placeholder=${captions.size === 1 ? [...captions][0] || 'Caption' : `${captions.size} different captions`}
          onInput=${(e) => setCaption(e.currentTarget.value)}
          onKeyDown=${(e) => { if (e.key === 'Escape') { e.currentTarget.blur(); e.stopPropagation(); } }}
        />
        <div class="row-actions">
          <button type="button" class="button small" disabled=${!caption.trim()} onClick=${() => {
            actions.edit(keys, { type: 'setDescription', value: caption }, `Caption set for ${n} photos`);
            setCaption('');
          }}>Apply to ${n} photos</button>
          ${[...captions].some(Boolean) && html`<button type="button" class="link danger" onClick=${() => actions.edit(keys, { type: 'setDescription', value: '' }, `Captions cleared`)}>Clear captions</button>`}
        </div>
      </section>

      <section class="field-group">
        <h3><${Icon} name="pin" size=${14} /> Location</h3>
        ${located.length > 0 && located.length < n && html`
          <label class="check">
            <input type="checkbox" checked=${onlyMissing} onChange=${(e) => setOnlyMissing(e.currentTarget.checked)} />
            Only set it on the ${plural(n - located.length, 'photo')} without a location
          </label>`}
        <${LocationEditor}
          points=${photos.map((p) => ({ lat: p.lat, lng: p.lng }))}
          mixed=${distinctPlaces.size > 1}
          nearby=${nearby}
          focusRef=${refs.location}
          onSet=${setLocation}
          onClear=${() => actions.edit(keys, { type: 'clearLocation' }, `Location cleared for ${n} photos`)}
        />
        <div class="row-actions"><button type="button" class="link" onClick=${() => actions.openGpx(keys)}><${Icon} name="route" size=${14} /> GPX…</button></div>
      </section>

      <section class="field-group">
        <h3>Dates</h3>
        <${DateEditor} photos=${photos} actions=${actions} />
      </section>

      ${fresh.length > 0 && html`
        <section class="field-group">
          <div class="row-actions">
            <button type="button" class="link danger" onClick=${() => actions.discard(fresh.map((p) => p.key))}>
              <${Icon} name="trash" size=${14} /> Discard ${plural(fresh.length, 'unpublished photo')}
            </button>
          </div>
        </section>`}
    </div>
  `;
}
