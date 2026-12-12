import { useMemo, useState } from 'preact/hooks';
import { html, Icon, plural } from './lib.js';
import { api } from './api.js';
import { TagInput } from './tag-input.js';
import { Group, Row } from './views-more.js';

function PresetsEditor({ presets = [], tags, actions }) {
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState([]);
  const save = (list, label) => api.presets(list).then((r) => actions.remember(label, r.undo)).catch((e) => actions.toast(e.message, 'error'));
  return html`
    <div class="card">
      <h3>Tag presets</h3>
      ${presets.length > 0 && html`<ul class="problem-list">${presets.map((p) => html`<li key=${p.name}><strong>${p.name}</strong><span class="muted">${p.tags.join(', ')}</span><button type="button" class="link danger" onClick=${() => save(presets.filter((x) => x.name !== p.name), `Deleted preset “${p.name}”`)}>Delete</button></li>`)}</ul>`}
      <div class="zone-form">
        <input value=${name} placeholder="Preset name" onInput=${(e) => setName(e.currentTarget.value)} aria-label="Preset name" />
        <div class="grow"><${TagInput} tags=${chosen} allTags=${tags} placeholder="Tags" onAdd=${(t) => setChosen([...new Set([...chosen, t])])} onRemove=${(t) => setChosen(chosen.filter((x) => x !== t))} /></div>
        <button type="button" class="button small" disabled=${!name.trim() || !chosen.length} onClick=${() => { save([...presets.filter((x) => x.name !== name.trim()), { name: name.trim(), tags: chosen }], `Saved preset “${name.trim()}”`); setName(''); setChosen([]); }}>Save preset</button>
      </div>
    </div>`;
}

export function TagsView({ tags, presets, actions, onShowTag }) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState('');
  const [sort, setSort] = useState('count');

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = tags.filter((t) => !q || t.name.toLowerCase().includes(q));
    return filtered.sort((a, b) => (sort === 'count' ? b.count - a.count : 0) || a.name.localeCompare(b.name));
  }, [tags, query, sort]);

  const rename = (tag) => {
    const to = draft.trim();
    setEditing(null);
    if (!to || to === tag.name) return;
    const target = tags.find((t) => t.name.toLowerCase() === to.toLowerCase() && t.name !== tag.name);
    const run = () => actions.renameTag(tag.name, to);
    if (target) {
      actions.confirm({
        title: `Merge “${tag.name}” into “${target.name}”?`,
        body: `${plural(tag.count, 'photo')} move from “${tag.name}” to “${target.name}”.`,
        confirmLabel: 'Merge tags',
        onConfirm: run,
      });
    } else run();
  };

  return html`
    <div class="pane-scroll">
      <div class="view-head">
        <h2>Tags</h2>
        <p class="muted">${plural(tags.length, 'tag')}</p>
        <div class="view-tools">
          <input class="search-input" placeholder="Filter tags…" value=${query} onInput=${(e) => setQuery(e.currentTarget.value)} />
          <select value=${sort} onChange=${(e) => setSort(e.currentTarget.value)}>
            <option value="count">Most used</option>
            <option value="name">A–Z</option>
          </select>
        </div>
      </div>
      <${PresetsEditor} presets=${presets} tags=${tags} actions=${actions} />
      <table class="tag-table">
        <thead><tr><th>Tag</th><th class="num">Photos</th><th>Person</th><th /></tr></thead>
        <tbody>
          ${list.map((tag) => html`
            <tr key=${tag.name}>
              <td>
                ${editing === tag.name
                  ? html`<input
                      class="inline-input"
                      value=${draft}
                      ref=${(el) => el && el !== document.activeElement && el.focus()}
                      onInput=${(e) => setDraft(e.currentTarget.value)}
                      onKeyDown=${(e) => {
                        if (e.key === 'Enter') rename(tag);
                        if (e.key === 'Escape') { setEditing(null); e.stopPropagation(); }
                      }}
                      onBlur=${() => rename(tag)}
                    />`
                  : html`<button type="button" class="link tag-name" onClick=${() => onShowTag(tag.name)}>${tag.person ? html`<${Icon} name="person" size=${13} /> ` : ''}${tag.name}</button>`}
              </td>
              <td class="num">${tag.count}</td>
              <td><input type="checkbox" checked=${tag.person} onChange=${(e) => actions.setPerson(tag.name, e.currentTarget.checked)} aria-label=${`${tag.name} is a person`} /></td>
              <td class="row-tools">
                <button type="button" class="link" onClick=${() => { setEditing(tag.name); setDraft(tag.name); }}>Rename</button>
                <button type="button" class="link danger" onClick=${() => actions.confirm({
                  title: `Delete “${tag.name}”?`,
                  body: tag.count ? `Removed from ${plural(tag.count, 'photo')}.` : 'Not used on any photo.',
                  confirmLabel: 'Delete tag',
                  danger: true,
                  onConfirm: () => actions.deleteTag(tag.name),
                })}>Delete</button>
              </td>
            </tr>`)}
        </tbody>
      </table>
    </div>
  `;
}

export function ProblemsView({ problems, photosByKey, queue, actions }) {
  const { conflicts, unprocessed, missingMetadata } = problems;
  const errors = queue.errors || [];
  const pending = [...unprocessed, ...missingMetadata];
  const empty = !conflicts.length && !pending.length && !errors.length;
  return html`
    <div class="pane-scroll">
      <div class="view-head"><h2>Needs attention</h2></div>
      ${empty && html`<div class="empty small"><p class="muted">Nothing to fix</p></div>`}

      ${errors.length > 0 && html`
        <${Group} title=${`Couldn’t process · ${errors.length}`}>
          ${errors.map((e) => html`<${Row} key=${e.rel} title=${e.rel} value=${html`<span class="error-text">${e.message}</span>`}>
            <button type="button" class="button small" onClick=${() => api.process({ rels: [e.rel] })}>Retry</button>
            <button type="button" class="button small" onClick=${() => api.dismissQueueItem(e.rel)}>Dismiss</button>
          <//>`)}
        <//>`}

      ${conflicts.length > 0 && html`
        <${Group} title=${`Same name · ${conflicts.length}`}>
          ${conflicts.map((c) => html`
            <div class="conflict" key=${c.id}>
              ${c.keys.map((key) => {
                const p = photosByKey.get(key);
                const other = c.keys.filter((k) => k !== key);
                return p && html`
                  <figure key=${key}>
                    <img src=${p.thumb} alt="" loading="lazy" onDblClick=${() => actions.openLightbox(key)} />
                    <figcaption>
                      <strong>${p.name}</strong>
                      <span class="muted">${p.width}×${p.height}${p.camera ? ` · ${p.camera}` : ''}</span>
                    </figcaption>
                    <button type="button" class="button small" onClick=${() => {
                      const published = other.some((k) => photosByKey.get(k)?.status !== 'new');
                      actions.discard(other, { confirm: published, allowPublished: published });
                    }}>Keep this</button>
                  </figure>`;
              })}
            </div>`)}
        <//>`}

      ${pending.length > 0 && html`
        <${Group} title=${`Not processed · ${pending.length}`}>
          <${Row} title=${plural(pending.length, 'original')} value=${pending.slice(0, 3).join(', ') + (pending.length > 3 ? '…' : '')}>
            <button type="button" class="button small primary" onClick=${() => api.process({ rels: pending })}>Process all</button>
          <//>
        <//>`}
    </div>
  `;
}
