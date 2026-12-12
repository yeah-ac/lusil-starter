import { useEffect, useMemo, useState } from 'preact/hooks';
import { html, Icon, plural } from './lib.js';
import { api } from './api.js';
import { Modal } from './dialogs.js';

const offsetLabel = (m) => (m === 0 ? 'no offset' : `camera ${m > 0 ? 'ahead' : 'behind'} by ${Math.floor(Math.abs(m) / 60) ? `${Math.floor(Math.abs(m) / 60)} h ` : ''}${Math.abs(m) % 60 ? `${Math.abs(m) % 60} min` : ''}`.trim());

/** Geotag from a GPX track (phone app, watch, GPS logger), with camera-clock offset detection. */
export function GpxDialog({ keys, onClose, actions, photosByKey }) {
  const [gpx, setGpx] = useState(null);
  const [name, setName] = useState('');
  const [result, setResult] = useState(null);
  const [offset, setOffset] = useState(null);
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (offsetMinutes = offset) => {
    if (!gpx) return;
    setBusy(true);
    setError('');
    try {
      const r = await api.gpxMatch({ gpx, keys, overwrite, offsetMinutes: offsetMinutes ?? undefined });
      setResult(r);
      setOffset(r.offsetMinutes);
    } catch (e) {
      setError(e.message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { run(null); }, [gpx, overwrite]);

  const apply = async () => {
    const r = await actions.gpxApply(result.matches);
    if (r) onClose();
  };

  return html`
    <${Modal}
      title="Locations from GPX"
      onClose=${onClose}
      wide
      footer=${html`
        <span class="muted">${result ? `${plural(result.matches.length, 'photo')} matched` : ''}</span>
        <span class="spacer" />
        <button type="button" class="button" onClick=${onClose}>Cancel</button>
        <button type="button" class="button primary" disabled=${!result?.matches.length} onClick=${apply}>Set ${result ? plural(result.matches.length, 'location') : 'locations'}</button>`}
    >
      <label class="radio-card selected">
        <span>
          <strong>${name || 'GPX file'}</strong>
          <input type="file" accept=".gpx,application/gpx+xml" onChange=${async (e) => { const f = e.currentTarget.files[0]; if (!f) return; setName(f.name); setGpx(await f.text()); }} />
        </span>
      </label>
      <label class="check"><input type="checkbox" checked=${overwrite} onChange=${(e) => setOverwrite(e.currentTarget.checked)} /> Replace existing locations</label>
      <p class="muted">${keys.length ? plural(keys.length, 'selected photo') : 'All photos without a location'}</p>
      ${busy && html`<p class="muted"><span class="spinner" /> Matching…</p>`}
      ${error && html`<p class="error-text">${error}</p>`}
      ${result && html`
        <p class="muted">${plural(result.points, 'track point')} · ${new Date(result.from).toLocaleString()} – ${new Date(result.to).toLocaleString()}</p>
        ${result.offsets.length > 0 && html`
          <div class="row-actions">
            <span class="muted">Clock offset:</span>
            ${result.offsets.map((o) => html`<button type="button" class="button small ${o.minutes === offset ? 'primary' : ''}" onClick=${() => run(o.minutes)}>${offsetLabel(o.minutes)} · ${o.hits}</button>`)}
            <label class="check">custom <input type="number" step="15" value=${offset ?? 0} onChange=${(e) => run(Number(e.currentTarget.value))} style=${{ width: '80px' }} /> min</label>
          </div>`}
        <div class="publish-thumbs">
          ${result.matches.slice(0, 80).map((m) => photosByKey.get(m.key) && html`<img key=${m.key} src=${photosByKey.get(m.key).thumb} alt="" title=${`${photosByKey.get(m.key).name}: ${m.lat.toFixed(4)}, ${m.lng.toFixed(4)} (${m.gapSeconds}s from a track point)`} />`)}
        </div>`}
    <//>
  `;
}

/** Full-screen review: pick, reject and rate photos with the keyboard. */
export function CullMode({ photos, startKey, onClose, actions }) {
  const [index, setIndex] = useState(Math.max(0, photos.findIndex((p) => p.key === startKey)));
  const [advance, setAdvance] = useState(true);
  const photo = photos[index];

  const step = (d) => setIndex((i) => Math.min(photos.length - 1, Math.max(0, i + d)));
  const flag = (f) => {
    actions.flag([photo.key], f, f ? (f === 'pick' ? 'Picked' : 'Rejected') : 'Flag cleared', { quiet: true });
    if (advance) step(1);
  };
  const rate = (n) => {
    actions.rating([photo.key], n, `Rated ${n}`, { quiet: true });
    if (advance) step(1);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      const handled = { arrowright: () => step(1), arrowleft: () => step(-1), p: () => flag('pick'), x: () => flag('reject'), u: () => flag(null), escape: onClose, ' ': onClose };
      if (handled[k]) {
        e.preventDefault();
        e.stopPropagation();
        handled[k]();
      } else if (/^[0-5]$/.test(k)) {
        e.preventDefault();
        e.stopPropagation();
        rate(Number(k));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const counts = useMemo(() => ({
    pick: photos.filter((p) => p.flag === 'pick').length,
    reject: photos.filter((p) => p.flag === 'reject').length,
  }), [photos]);

  if (!photo) return null;
  return html`
    <div class="cull">
      <header class="cull-bar">
        <strong>${index + 1} / ${photos.length}</strong>
        <span class="muted">${photo.name}</span>
        <span class="spacer" />
        <div class="segmented dark">
          <button type="button" class=${photo.flag === 'pick' ? 'on pick' : ''} title="P" onClick=${() => flag(photo.flag === 'pick' ? null : 'pick')}><${Icon} name="flag" size=${14} /> Pick</button>
          <button type="button" class=${photo.flag === 'reject' ? 'on reject' : ''} title="X" onClick=${() => flag(photo.flag === 'reject' ? null : 'reject')}><${Icon} name="x" size=${14} /> Reject</button>
        </div>
        <span class="stars">${[1, 2, 3, 4, 5].map((n) => html`<button type="button" class=${n <= photo.rating ? 'on' : ''} onClick=${() => rate(n === photo.rating ? 0 : n)} aria-label=${`${n} stars`}><${Icon} name="star" size=${16} /></button>`)}</span>
        <label class="check"><input type="checkbox" checked=${advance} onChange=${(e) => setAdvance(e.currentTarget.checked)} /> Auto-advance</label>
        <span class="muted">${counts.pick} picks · ${counts.reject} rejects</span>
        <button type="button" class="icon-button" onClick=${onClose} title="Close (Esc)"><${Icon} name="x" /></button>
      </header>
      <div class="cull-stage flag-${photo.flag || 'none'}" onClick=${(e) => step(e.clientX > window.innerWidth / 2 ? 1 : -1)}>
        <img src=${photo.full} alt=${photo.name} key=${photo.key} />
        ${photos[index + 1] && html`<link rel="prefetch" href=${photos[index + 1].full} />`}
      </div>
    </div>
  `;
}
