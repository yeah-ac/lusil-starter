/**
 * The "Lusil Studio" app in Astro's dev toolbar (dev server only; see astro.mjs).
 * Links the page you're on to the same thing in Studio, and previews site themes
 * with the dev-only ?theme= parameter. The theme itself is chosen in Studio.
 */
import { defineToolbarApp } from 'astro/toolbar';

const STYLE = `
  :host { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
  .body { display: grid; gap: 16px; min-width: 280px; max-width: 360px; }
  h2 { margin: 0 0 2px; font-size: 15px; font-weight: 600; color: #fff; }
  h3 { margin: 0 0 8px; font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.65); }
  p { margin: 0; font-size: 13px; line-height: 1.45; color: rgba(255,255,255,0.75); }
  .status { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: rgba(255,255,255,0.7); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: #e5a24d; }
  .dot.on { background: #4ad18b; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  a.button { display: inline-flex; align-items: center; padding: 6px 11px; border-radius: 6px; font-size: 13px; text-decoration: none; color: #fff; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.14); }
  a.button:hover { background: rgba(255,255,255,0.18); }
  a.button.primary { background: #6d5cf5; border-color: #6d5cf5; }
  a.button.primary:hover { background: #7f70f7; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13px; color: #fff; padding: 4px 0; }
  .tag { font-size: 11.5px; color: rgba(255,255,255,0.6); }
  .tag.chosen { color: #4ad18b; }
  li a { font-size: 12.5px; color: #b9b0ff; text-decoration: none; }
  li a:hover { text-decoration: underline; }
  code { font-size: 12px; color: #fff; }
`;

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** What this page is, in Studio's terms. */
function pageContext(url) {
  const key = document.querySelector('[data-studio-key]')?.dataset.studioKey;
  if (key) {
    const album = key.split('/')[1];
    const query = `?photo=${encodeURIComponent(key).replace(/%2F/g, '/')}&large`;
    return { label: 'Edit this photo in Studio', href: `${url}${album ? `/albums/${encodeURIComponent(album)}` : ''}${query}` };
  }
  const tag = location.pathname.match(/^\/tags\/([^/]+)\/?$/)?.[1];
  if (tag) return { label: 'Open this tag in Studio', href: `${url}/tags/${tag}` };
  if (location.pathname.startsWith('/map')) return { label: 'Open the map in Studio', href: `${url}/map` };
  return { label: 'Open Studio', href: `${url}/` };
}

function previewHref(id) {
  const next = new URL(location.href);
  if (id) next.searchParams.set('theme', id);
  else next.searchParams.delete('theme');
  return next.pathname + next.search + next.hash;
}

export default defineToolbarApp({
  init(canvas, app, server) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    const win = document.createElement('astro-dev-toolbar-window');
    canvas.append(style, win);

    const render = (info) => {
      const { url, running, themes = [], chosen } = info || {};
      const context = url ? pageContext(url) : null;
      const previewing = new URL(location.href).searchParams.get('theme');
      const shown = previewing || chosen;
      const chosenName = themes.find((t) => t.id === chosen)?.name || chosen || 'default';
      // Links open in one named tab, so Studio isn't opened again on every click.
      const link = (href, label, cls = 'button') => `<a class="${cls}" href="${escape(href)}" target="lusil-studio" rel="noreferrer">${escape(label)}</a>`;

      win.innerHTML = `
        <div class="body">
          <div>
            <h2>Lusil Studio</h2>
            <div class="status"><span class="dot ${running ? 'on' : ''}"></span>${running
              ? `Running at <code>${escape(url?.replace('http://', ''))}</code>`
              : 'Not running. Start it with <code>npm run admin</code>.'}</div>
          </div>
          ${context ? `<div class="actions">${link(context.href, context.label, 'button primary')}${context.label !== 'Open Studio' ? link(`${url}/`, 'Open Studio') : ''}</div>` : ''}
          ${themes.length ? `
            <div>
              <h3>Site theme: ${escape(chosenName)}</h3>
              <ul>
                ${themes.map((t) => `
                  <li>
                    <span>${escape(t.name)} ${t.id === chosen ? '<span class="tag chosen">chosen</span>' : ''}${t.id === previewing && t.id !== chosen ? '<span class="tag">previewing</span>' : ''}</span>
                    ${t.id === shown ? '' : `<a href="${escape(previewHref(t.id === chosen ? null : t.id))}">${t.id === chosen ? 'Back to chosen' : 'Preview'}</a>`}
                  </li>`).join('')}
              </ul>
            </div>
            <div class="actions">${url ? link(`${url}/settings/site`, 'Choose the theme in Studio') : ''}</div>
            <p>Previews only change this tab. The live site uses the theme chosen in Studio once you publish.</p>` : ''}
        </div>`;
    };

    render(null);
    server.on('lusil-studio:info', render);
    app.onToggled(({ state }) => {
      if (state) server.send('lusil-studio:refresh', {});
    });
  },
});
