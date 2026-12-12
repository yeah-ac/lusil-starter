import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { html, Icon, rankTags } from './lib.js';

/**
 * Chip-style tag editor with autocomplete from the taxonomy.
 * Enter / Tab / comma adds, Backspace on an empty field removes the last chip.
 */
export function TagInput({ tags = [], allTags, onAdd, onRemove, placeholder = 'Add a tag…', inputRef, chips = true, people }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const localRef = useRef(null);
  const ref = inputRef || localRef;

  const options = useMemo(() => {
    const ranked = rankTags(allTags, text, tags).slice(0, 8);
    const typed = text.trim();
    const exists = allTags.some((t) => t.name.toLowerCase() === typed.toLowerCase());
    if (typed && !exists) ranked.push({ name: typed, count: 0, create: true });
    return ranked;
  }, [allTags, text, tags]);

  useEffect(() => setActive(0), [text]);

  const commit = (value) => {
    const tag = (value ?? '').trim();
    if (!tag) return;
    onAdd(tag);
    setText('');
    setActive(0);
  };

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, options.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Enter' || (event.key === 'Tab' && text.trim()) || event.key === ',') {
      if (!text.trim() && event.key !== 'Enter') return;
      event.preventDefault();
      const option = open && options[active] && text.trim() ? options[active] : null;
      commit(option ? option.name : text);
    } else if (event.key === 'Backspace' && !text && tags.length && chips && onRemove) {
      onRemove(tags[tags.length - 1]);
    } else if (event.key === 'Escape') {
      if (text) {
        setText('');
      } else {
        event.currentTarget.blur();
      }
      event.stopPropagation();
    }
  };

  const personSet = people || new Set(allTags.filter((t) => t.person).map((t) => t.name));

  return html`
    <div class="tag-input" onClick=${() => ref.current?.focus()}>
      ${chips && tags.map((tag) => html`
        <span class="chip ${personSet.has(tag) ? 'chip-person' : ''}" key=${tag}>
          ${personSet.has(tag) ? html`<${Icon} name="person" size=${12} />` : null}
          ${tag}
          ${onRemove && html`<button type="button" class="chip-x" title="Remove ${tag}" onClick=${(e) => { e.stopPropagation(); onRemove(tag); }}><${Icon} name="x" size=${12} /></button>`}
        </span>`)}
      <div class="tag-input-field">
        <input
          ref=${ref}
          value=${text}
          placeholder=${tags.length && chips ? '' : placeholder}
          onInput=${(e) => { setText(e.currentTarget.value); setOpen(true); }}
          onFocus=${() => setOpen(true)}
          onBlur=${() => setTimeout(() => setOpen(false), 120)}
          onKeyDown=${onKeyDown}
          aria-label=${placeholder}
          autocomplete="off"
          spellcheck=${false}
        />
        ${open && text.trim() && options.length > 0 && html`
          <ul class="autocomplete" role="listbox">
            ${options.map((option, i) => html`
              <li
                key=${option.name}
                role="option"
                aria-selected=${i === active}
                class=${i === active ? 'active' : ''}
                onMouseDown=${(e) => { e.preventDefault(); commit(option.name); }}
                onMouseEnter=${() => setActive(i)}
              >
                ${option.create
                  ? html`<span>Create “<strong>${option.name}</strong>”</span>`
                  : html`<span>${option.person ? html`<${Icon} name="person" size=${12} /> ` : ''}${option.name}</span><span class="muted">${option.count}</span>`}
              </li>`)}
          </ul>`}
      </div>
    </div>
  `;
}

/** One suggestion chip: click to add, × to dismiss. */
export function SuggestionChip({ item, kind, onAccept, onDismiss, onHover, shortcut, count }) {
  const REASONS = { time: 'same day', place: 'taken nearby', similar: 'similar photos', placename: 'place name from GPS (nearest large town)', clip: 'looks like this (CLIP)' };
  const meta = kind === 'face'
    ? (item.confidence === 'high' ? 'likely face match' : 'possible face match')
    : kind === 'idea'
      ? [item.isNew ? 'new tag' : 'existing tag', item.from && `from “${item.from}”`].filter(Boolean).join(' · ')
      : `${(item.reasons || []).map((r) => REASONS[r]).filter(Boolean).join(', ') || 'similar photos'} · ${Math.round(item.score * 100)}%`;
  return html`
    <span
      class="suggestion kind-${kind} ${item.confidence === 'low' ? 'low' : ''}"
      onMouseEnter=${() => onHover?.(item)}
      onMouseLeave=${() => onHover?.(null)}
    >
      <button type="button" class="suggestion-add" onClick=${onAccept} title="Add “${item.tag}” — ${meta}">
        ${kind === 'face' ? html`<${Icon} name="person" size=${12} />` : html`<${Icon} name="plus" size=${12} />`}
        ${item.tag}
        ${kind === 'idea' && item.isNew ? html`<span class="reason new">new</span>` : null}
        ${kind === 'content' && item.reasons?.length ? html`<span class="reason">${item.reasons.map((r) => ({ time: 'day', place: 'near', similar: 'look', placename: 'place', clip: 'clip' })[r]).join(' · ')}</span>` : null}
        ${count != null ? html`<span class="muted">×${count}</span>` : null}
        ${shortcut ? html`<kbd>${shortcut}</kbd>` : null}
      </button>
      ${onDismiss && html`<button type="button" class="suggestion-x" onClick=${onDismiss} title="Not “${item.tag}”"><${Icon} name="x" size=${11} /></button>`}
    </span>
  `;
}

/** Single-value name field with suggestions; the value is controlled so a separate Save button can submit it. */
export function NameInput({ value, onChange, options = [], placeholder = 'Name', onSubmit, autoFocus }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = value.trim().toLowerCase();
  const list = useMemo(() => options.filter((o) => !q || o.toLowerCase().includes(q)).sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q))).slice(0, 8), [options, q]);
  return html`
    <div class="name-input">
      <input
        class="control"
        value=${value}
        placeholder=${placeholder}
        ref=${(el) => autoFocus && el && !el.dataset.focused && (el.dataset.focused = '1', el.focus())}
        onInput=${(e) => { onChange(e.currentTarget.value); setOpen(true); setActive(0); }}
        onFocus=${() => setOpen(true)}
        onBlur=${() => setTimeout(() => setOpen(false), 120)}
        onKeyDown=${(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, list.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter') {
            e.preventDefault();
            const chosen = open && list[active] && q && list[active].toLowerCase() !== q ? list[active] : value;
            onChange(chosen);
            setOpen(false);
            if (chosen.trim()) onSubmit?.(chosen.trim());
          } else if (e.key === 'Escape') { setOpen(false); e.stopPropagation(); }
        }}
        autocomplete="off"
        spellcheck=${false}
        aria-label=${placeholder}
      />
      ${open && list.length > 0 && html`<ul class="autocomplete" role="listbox">${list.map((o, i) => html`<li key=${o} role="option" aria-selected=${i === active} class=${i === active ? 'active' : ''} onMouseDown=${(e) => { e.preventDefault(); onChange(o); setOpen(false); }}><span>${o}</span></li>`)}</ul>`}
    </div>
  `;
}
