import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, Icon, albumLabel, dateRange, formatBytes, plural, storageGet, storageSet } from './lib.js';
import { api, uploadFile } from './api.js';

const SUPPORTED = /\.(jpe?g|png|heic|heif)$/i;
const HINTS = [
  [/\.(dng|raf|cr2|cr3|nef|arw|orf)$/i, 'RAW — export a JPEG first'],
  [/\.(mov|mp4|m4v)$/i, 'Video isn’t supported'],
];

function fileNote(file) {
  if (SUPPORTED.test(file.name)) return null;
  for (const [pattern, note] of HINTS) if (pattern.test(file.name)) return note;
  return 'Not a JPEG, PNG or HEIC';
}

export function Modal({ title, onClose, children, wide, footer }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return html`
    <div class="modal-backdrop" onMouseDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label=${title}>
        <header class="modal-head">
          <h2>${title}</h2>
          <button type="button" class="icon-button" onClick=${onClose} title="Close (Esc)"><${Icon} name="x" /></button>
        </header>
        <div class="modal-body">${children}</div>
        ${footer && html`<footer class="modal-foot">${footer}</footer>`}
      </div>
    </div>
  `;
}

/** Files dropped or picked → choose an album → upload with per-file progress. */
export function ImportDialog({ files, albums, nextAlbum, currentAlbum, onClose, onDone, onHide, hidden, uploads, setUploads }) {
  // Default to the album being viewed, then the last one used.
  const remembered = currentAlbum || storageGet('importAlbum', null);
  const [mode, setMode] = useState(remembered && remembered !== nextAlbum && albums.some((a) => a.id === remembered) ? 'existing' : 'new');
  const [existing, setExisting] = useState(remembered && albums.some((a) => a.id === remembered) ? remembered : albums[0]?.id || '');
  const [custom, setCustom] = useState(nextAlbum);
  const started = uploads.length > 0;
  const album = mode === 'new' ? custom.trim() : existing;
  const valid = /^[a-zA-Z0-9_-]+$/.test(album);

  const items = useMemo(() => files.map((file) => ({ file, note: fileNote(file) })), [files]);
  const ok = items.filter((i) => !i.note);
  const skipped = items.filter((i) => i.note);
  const totalSize = ok.reduce((sum, i) => sum + i.file.size, 0);

  const previews = useMemo(() => ok.slice(0, 60).map((i) => ({ name: i.file.name, url: URL.createObjectURL(i.file) })), [files]);
  useEffect(() => () => previews.forEach((p) => URL.revokeObjectURL(p.url)), [previews]);

  const start = async () => {
    storageSet('importAlbum', album);
    const list = ok.map((i) => ({ name: i.file.name, size: i.file.size, progress: 0, state: 'waiting', message: '' }));
    setUploads(list);
    const update = (index, patch) => setUploads((prev) => prev.map((u, i) => (i === index ? { ...u, ...patch } : u)));
    let next = 0;
    const results = [];
    const worker = async () => {
      while (next < ok.length) {
        const index = next++;
        update(index, { state: 'uploading' });
        try {
          const result = await uploadFile(ok[index].file, album, (progress) => update(index, { progress }));
          results.push(result);
          update(index, { state: result.status, progress: 1, message: result.message || '', key: result.key });
        } catch (error) {
          update(index, { state: 'error', message: error.message });
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    onDone(album, results);
  };

  if (hidden) return null;

  const counts = uploads.reduce((acc, u) => ({ ...acc, [u.state]: (acc[u.state] || 0) + 1 }), {});
  const finished = started && uploads.every((u) => !['waiting', 'uploading'].includes(u.state));

  return html`
    <${Modal}
      title=${started ? (finished ? 'Photos added' : 'Adding photos…') : `Add ${plural(ok.length, 'photo')}`}
      onClose=${started && !finished ? onHide : onClose}
      wide
      footer=${started
        ? html`
          <span class="muted">${counts.imported || 0} added${counts.duplicate ? ` · ${counts.duplicate} already in the library` : ''}${counts.rejected || counts.error ? ` · ${(counts.rejected || 0) + (counts.error || 0)} failed` : ''}</span>
          <span class="spacer" />
          ${finished ? html`<button type="button" class="button primary" onClick=${onClose}>Done</button>` : html`<button type="button" class="button" onClick=${onHide}>Keep going in background</button>`}`
        : html`
          <span class="muted">${formatBytes(totalSize)}${skipped.length ? ` · ${skipped.length} skipped` : ''}</span>
          <span class="spacer" />
          <button type="button" class="button" onClick=${onClose}>Cancel</button>
          <button type="button" class="button primary" disabled=${!valid || ok.length === 0} onClick=${start}>
            <${Icon} name="upload" size=${14} /> Add to ${albumLabel(album || '…')}
          </button>`}
    >
      ${!started && html`
        <div class="album-choice">
          <label class="radio-card ${mode === 'new' ? 'selected' : ''}">
            <input type="radio" name="album" checked=${mode === 'new'} onChange=${() => setMode('new')} />
            <span>
              <strong>New album</strong>
              <input class="inline-input" value=${custom} onInput=${(e) => { setCustom(e.currentTarget.value); setMode('new'); }} aria-label="New album name" />
            </span>
          </label>
          <label class="radio-card ${mode === 'existing' ? 'selected' : ''}">
            <input type="radio" name="album" checked=${mode === 'existing'} onChange=${() => setMode('existing')} />
            <span>
              <strong>Existing album</strong>
              <select value=${existing} onChange=${(e) => { setExisting(e.currentTarget.value); setMode('existing'); }}>
                ${albums.map((a) => html`<option value=${a.id}>${albumLabel(a.id)} · ${a.count} photos${a.from ? ` · ${dateRange(a.from, a.to)}` : ''}</option>`)}
              </select>
            </span>
          </label>
        </div>
        ${!valid && html`<p class="error-text">Album names can only use letters, numbers, dashes and underscores.</p>`}
        <div class="import-previews">
          ${previews.map((p) => html`<img src=${p.url} alt=${p.name} title=${p.name} loading="lazy" />`)}
          ${ok.length > previews.length && html`<span class="more">+${ok.length - previews.length}</span>`}
        </div>
        ${skipped.length > 0 && html`
          <details class="skipped">
            <summary>${plural(skipped.length, 'file')} can’t be added</summary>
            <ul>${skipped.map((s) => html`<li><span>${s.file.name}</span><span class="muted">${s.note}</span></li>`)}</ul>
          </details>`}
      `}
      ${started && html`
        <ul class="upload-list">
          ${uploads.map((u) => html`
            <li class="upload-${u.state}">
              <span class="upload-name">${u.name}</span>
              <span class="upload-state">
                ${u.state === 'uploading' || u.state === 'waiting'
                  ? html`<progress max="1" value=${u.progress} />`
                  : u.state === 'imported' ? html`<${Icon} name="check" size=${14} /> ${u.message || 'Added'}`
                  : u.state === 'duplicate' ? html`<span class="muted">${u.message}</span>`
                  : html`<span class="error-text">${u.message}</span>`}
              </span>
            </li>`)}
        </ul>`}
    <//>
  `;
}

const listFiles = (files) => (files.length <= 2 ? files.join(' and ') : `${files.slice(0, -1).join(', ')} and ${files.at(-1)}`);

/** What a push did, in plain words: brought in newer commits, pushed, or why this computer is still behind. */
function SyncOutcome({ sync, problem, host, onRetry, retrying }) {
  if (problem) {
    const retry = !['conflict', 'merges', 'detached'].includes(problem.code);
    return html`
      <div class="sync-outcome is-problem">
        <p class="error-text">${problem.message}</p>
        ${retry && html`<button type="button" class="button small" disabled=${retrying} onClick=${onRetry}>${retrying ? 'Trying…' : 'Try again'}</button>`}
        ${problem.detail && html`<details class="git-details"><summary>Details</summary><pre class="log">${problem.detail}</pre></details>`}
      </div>`;
  }
  if (!sync) return null;
  return html`
    <div class="sync-outcome">
      ${sync.pushed && sync.broughtIn > 0 && html`<p>${host} had ${plural(sync.broughtIn, 'newer commit')}; yours went on top${sync.local === 'updated' ? ', and this computer now has them too' : ''}.</p>`}
      ${!sync.pushed && sync.local === 'updated' && html`<p>Brought in ${plural(sync.broughtIn || 1, 'newer commit')} from ${host}. Nothing else to push.</p>`}
      ${!sync.pushed && sync.local === 'blocked' && html`<p class="muted">Nothing new to push.</p>`}
      ${sync.upToDate && html`<p class="muted">Already up to date with ${host}.</p>`}
      ${sync.local === 'blocked' && html`<p class="muted">This computer’s copy hasn’t caught up with ${host} yet${sync.blocked.length ? html`: <code>${listFiles(sync.blocked)}</code> ${sync.blocked.length === 1 ? 'has' : 'have'} uncommitted edits that ${host} also changed` : ''}. Nothing is lost.</p>`}
    </div>`;
}

export function PublishDialog({ onClose, onPublished, toast }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState(new Set());
  const [message, setMessage] = useState('');
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [pushing, setPushing] = useState(false);

  const loadPreview = () => api.publishPreview().then((p) => {
    setPreview(p);
    // Photos that share a name with another file would share one photo page: leave them out until resolved.
    // Name clashes would share one photo page; rejects and hidden photos aren't meant for the site.
    setExcluded((prev) => new Set([...prev, ...p.fresh.filter((f) => f.conflict || f.flag === 'reject' || f.hidden).map((f) => f.key)]));
  }).catch((e) => setError(e.message));

  useEffect(() => {
    loadPreview();
  }, []);

  const [pushOutcome, setPushOutcome] = useState(null);
  const pushNow = async () => {
    setPushing(true);
    setError('');
    try {
      const { sync, problem } = await api.push();
      if (sync?.pushed) toast(`Pushed to ${sync.host}`);
      setPushOutcome({ sync, problem });
      setResult((r) => (r ? { ...r, pushed: Boolean(sync?.pushed) || r.pushed, sync: sync || r.sync, problem } : r));
      await loadPreview();
    } catch (e) {
      setError(e.message);
    } finally {
      setPushing(false);
    }
  };

  const byAlbum = useMemo(() => {
    const map = new Map();
    for (const p of preview?.fresh || []) {
      if (!map.has(p.album)) map.set(p.album, []);
      map.get(p.album).push(p);
    }
    return [...map.entries()];
  }, [preview]);

  if (!preview && !error) return html`<${Modal} title="Publish" onClose=${onClose}><p class="muted">Checking git…</p><//>`;
  if (error && !preview) return html`<${Modal} title="Publish" onClose=${onClose}><p class="error-text">${error}</p><//>`;

  const included = preview.fresh.filter((p) => !excluded.has(p.key));
  const albums = [...new Set(included.map((p) => p.album))];
  const nothing = included.length === 0 && preview.modified.length === 0 && preview.dataFiles.length === 0 && preview.deleted.length === 0;
  const clashes = preview.fresh.filter((p) => p.conflict);
  const unpushed = preview.git.upstream ? preview.git.ahead : 0;
  const host = preview.git.host || 'the remote';
  const behind = preview.remoteChecked !== false ? preview.git.behind || 0 : 0;
  const untagged = included.filter((p) => p.keywords.length === 0).length;
  const noLocation = included.filter((p) => p.lat == null).length;
  const suggested = [
    included.length && `add ${plural(included.length, 'photo')}${albums.length ? ` to album ${albums.join(', ')}` : ''}`,
    preview.modified.length && `update metadata for ${plural(preview.modified.length, 'photo')}`,
  ].filter(Boolean).join(' and ') || 'update gallery metadata';

  const toggle = (keys, on) => setExcluded((prev) => {
    const next = new Set(prev);
    for (const k of keys) (on ? next.delete(k) : next.add(k));
    return next;
  });

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.publish({ keys: included.map((p) => p.key), message: message.trim() || `photos: ${suggested}`, push: push && Boolean(preview.git.upstream) });
      setResult(res);
      onPublished?.(res);
      toast(res.problem ? `Committed ${res.sha}, but it wasn’t pushed` : `Published ${res.sha}${res.pushed ? ' and pushed' : ''}`, res.problem ? 'error' : 'info');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return html`
      <${Modal} title="Published" onClose=${onClose} footer=${html`<span class="spacer" /><button type="button" class="button primary" onClick=${onClose}>Done</button>`}>
        <p>Committed <code>${result.sha}</code> (${plural(result.files, 'file')})${result.pushed ? html` and pushed to ${host}. The site will rebuild.` : result.problem ? '. The site hasn’t been updated yet.' : '.'}</p>
        <${SyncOutcome} sync=${result.sync} problem=${result.problem} host=${host} onRetry=${pushNow} retrying=${pushing} />
        ${error && html`<pre class="log error-text">${error}</pre>`}
        <details class="git-details"><summary>Commit details</summary><pre class="log">${result.log}</pre></details>
      <//>`;
  }

  return html`
    <${Modal}
      title="Publish to the site"
      onClose=${onClose}
      wide
      footer=${html`
        <label class="check">
          <input type="checkbox" checked=${push && Boolean(preview.git.upstream)} disabled=${!preview.git.upstream} onChange=${(e) => setPush(e.currentTarget.checked)} />
          ${preview.git.upstream ? html`Push to ${host} (updates the site)` : 'No upstream branch — commit only'}
        </label>
        <span class="spacer" />
        <button type="button" class="button" onClick=${onClose}>Cancel</button>
        <button type="button" class="button primary" disabled=${busy || nothing} onClick=${submit}>${busy ? 'Publishing…' : preview.objectStorage ? 'Publish to storage and commit' : push && preview.git.upstream ? 'Commit and push' : 'Commit'}</button>`}
    >
      ${preview.objectStorage && !nothing && html`<p class="hint">Publishing uploads selected and updated photos to object storage even when Git push is off. Removing a photo from the catalogue leaves its object in the bucket.</p>`}
      ${nothing && html`<p class="muted">Nothing to publish</p>`}
      ${unpushed > 0 && html`
        <div class="card">
          <p>${plural(unpushed, 'commit')} on <code>${preview.git.branch}</code> ${unpushed === 1 ? 'hasn’t' : 'haven’t'} been pushed, so the live site doesn’t have ${unpushed === 1 ? 'it' : 'them'} yet.</p>
          <button type="button" class="button small" disabled=${pushing} onClick=${pushNow}>${pushing ? 'Pushing…' : `Push to ${host}`}</button>
          ${pushOutcome && html`<${SyncOutcome} ...${pushOutcome} host=${host} onRetry=${pushNow} retrying=${pushing} />`}
        </div>`}
      ${!unpushed && pushOutcome && html`<${SyncOutcome} ...${pushOutcome} host=${host} onRetry=${pushNow} retrying=${pushing} />`}
      ${behind > 0 && !nothing && push && preview.git.upstream && html`<p class="hint"><${Icon} name="refresh" size=${14} /> ${host} has ${plural(behind, 'newer commit')}. Yours go on top of ${behind === 1 ? 'it' : 'them'}.</p>`}
      ${clashes.length > 0 && html`<p class="hint"><${Icon} name="warn" size=${14} /> ${plural(clashes.length, 'photo')} with the same name left out</p>`}
      ${byAlbum.length > 0 && html`
        <h3>New photos</h3>
        ${byAlbum.map(([album, list]) => {
          const on = list.filter((p) => !excluded.has(p.key)).length;
          return html`
            <div class="publish-album" key=${album}>
              <label class="check">
                <input type="checkbox" checked=${on === list.length} indeterminate=${on > 0 && on < list.length} onChange=${(e) => toggle(list.filter((p) => !e.currentTarget.checked || !p.conflict).map((p) => p.key), e.currentTarget.checked)}  />
                <strong>${albumLabel(album)}</strong> <span class="muted">${on} of ${list.length}</span>
              </label>
              <div class="publish-thumbs">
                ${list.map((p) => html`
                  <button type="button" key=${p.key} class=${excluded.has(p.key) ? 'off' : ''} onClick=${() => toggle([p.key], excluded.has(p.key))} title=${`${p.name}${p.keywords.length ? ` — ${p.keywords.join(', ')}` : ' — no tags'}`}>
                    <img src=${p.thumb} alt="" loading="lazy" />
                  </button>`)}
              </div>
            </div>`;
        })}
        ${(untagged > 0 || noLocation > 0) && html`<p class="hint"><${Icon} name="warn" size=${14} /> ${[untagged && `${plural(untagged, 'photo')} without tags`, noLocation && `${plural(noLocation, 'photo')} without a location`].filter(Boolean).join(', ')}</p>`}
      `}
      ${preview.modified.length > 0 && html`<p>Metadata changes for ${plural(preview.modified.length, 'published photo')}.</p>`}
      ${preview.deleted.length > 0 && html`<p>${plural(preview.deleted.length, 'deleted file')} will be removed from the site.</p>`}
      <label class="field">
        <span>Commit message</span>
        <input value=${message} placeholder=${`photos: ${suggested}`} onInput=${(e) => setMessage(e.currentTarget.value)} />
      </label>
      ${error && html`<pre class="log error-text">${error}</pre>`}
    <//>
  `;
}

export function Lightbox({ photo, onClose, onStep }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        onStep(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        onStep(-1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, onStep]);
  if (!photo) return null;
  return html`
    <div class="lightbox" onClick=${onClose}>
      <img src=${photo.full} alt=${photo.description || photo.name} key=${photo.key} />
      <div class="lightbox-caption">${photo.name}${photo.keywords.length ? ` · ${photo.keywords.join(', ')}` : ''}</div>
    </div>
  `;
}

const SHORTCUTS = [
  ['← → ↑ ↓', 'Move through photos (Shift to extend selection)'],
  ['Click / ⌘-click / Shift-click', 'Select one / toggle / range'],
  ['⌘A', 'Select all visible photos'],
  ['Esc', 'Clear selection'],
  ['Space', 'View large'],
  ['T', 'Add tags'],
  ['C', 'Edit caption'],
  ['L', 'Search location'],
  ['1–9', 'Accept a numbered suggestion'],
  ['P / X / U', 'Pick / reject / clear the flag'],
  ['R', 'Full-screen review (0–5 sets stars there)'],
  ['⌘⇧C / ⌘⇧V', 'Copy tags, caption and location / paste onto the selection'],
  ['/', 'Search the library'],
  ['⌘Z', 'Undo the last change'],
  ['?', 'Show this help'],
];

export function ShortcutsHelp({ onClose }) {
  return html`
    <${Modal} title="Keyboard shortcuts" onClose=${onClose}>
      <dl class="shortcuts">
        ${SHORTCUTS.map(([k, v]) => html`<dt><kbd>${k}</kbd></dt><dd>${v}</dd>`)}
      </dl>
    <//>
  `;
}

export function Confirm({ title, body, confirmLabel = 'Confirm', danger, onConfirm, onClose }) {
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  return html`
    <${Modal}
      title=${title}
      onClose=${onClose}
      footer=${html`
        <span class="spacer" />
        <button type="button" class="button" onClick=${onClose}>Cancel</button>
        <button type="button" ref=${ref} class="button ${danger ? 'danger' : 'primary'}" onClick=${() => { onConfirm(); onClose(); }}>${confirmLabel}</button>`}
    >
      <p>${body}</p>
    <//>
  `;
}
