import { randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import QRCode from 'qrcode';

const DURATION = 60 * 60 * 1000;

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) if (net.family === 'IPv4' && !net.internal) return net.address;
  }
  return null;
}

const escapeHtml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const PAGE = (albums, next) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Add photos</title><meta name="robots" content="noindex">
<style>
:root{color-scheme:light dark;--a:#2f6fde}body{font:16px/1.4 -apple-system,system-ui,sans-serif;margin:0;padding:20px;max-width:520px;margin:auto}
h1{font-size:22px}select,button,label.pick{font:inherit;width:100%;box-sizing:border-box;padding:14px;border-radius:12px;border:1px solid #8884;margin:6px 0;background:Canvas;color:CanvasText}
label.pick{display:block;text-align:center;background:var(--a);color:#fff;border:0;font-weight:600}
ul{list-style:none;padding:0}li{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid #8883;font-size:14px}
progress{width:90px}.ok{color:#2f8a4e}.err{color:#c4372b}.muted{opacity:.7;font-size:14px}
</style></head><body>
<h1>Add photos</h1>
<label for="album" class="muted">Album</label>
<select id="album"><option value="${next}">New album (${next})</option>${albums.map((a) => `<option value="${a.id}">${a.title ? `${escapeHtml(a.title)} (${a.id})` : `Album ${a.id}`} · ${a.count}</option>`).join('')}</select>
<label class="pick">Choose photos<input id="files" type="file" accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif" multiple hidden></label>
<p class="muted">JPEG, PNG and HEIC. Your computer converts HEIC photos.</p>
<ul id="list"></ul>
<script>
const token = location.pathname.split('/')[1];
const list = document.getElementById('list');
document.getElementById('files').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  const album = document.getElementById('album').value;
  const rows = files.map((f) => { const li = document.createElement('li'); li.innerHTML = '<span></span><progress max="1" value="0"></progress>'; li.firstChild.textContent = f.name; list.prepend(li); return li; });
  for (let i = 0; i < files.length; i++) {
    const li = rows[i];
    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/' + token + '/upload?' + new URLSearchParams({ album, name: files[i].name }));
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) li.lastChild.value = ev.loaded / ev.total; };
      xhr.onload = () => { let r = {}; try { r = JSON.parse(xhr.responseText); } catch {} const s = document.createElement('span'); s.className = r.status === 'imported' ? 'ok' : 'err'; s.textContent = r.status === 'imported' ? 'Added' : (r.message || r.error || 'Failed'); li.lastChild.replaceWith(s); resolve(); };
      xhr.onerror = () => { li.lastChild.replaceWith(Object.assign(document.createElement('span'), { className: 'err', textContent: 'Failed' })); resolve(); };
      xhr.send(files[i]);
    });
  }
  e.target.value = '';
});
</script></body></html>`;

/**
 * Upload from a phone on the same Wi-Fi: a second, LAN-reachable listener
 * that only accepts photo uploads, protected by a random token in the URL
 * (shown as a QR code). It switches itself off after an hour.
 */
export class PhoneUpload extends EventEmitter {
  constructor({ pipeline, store, settings }) {
    super();
    this.pipeline = pipeline;
    this.store = store;
    this.settings = settings;
    this.server = null;
    this.token = null;
    this.expires = null;
    this.uploads = 0;
  }

  status() {
    return { running: Boolean(this.server), url: this.url || null, qr: this.qr || null, expiresAt: this.expires, uploads: this.uploads };
  }

  check(candidate) {
    const a = Buffer.from(String(candidate || ''));
    const b = Buffer.from(this.token || '');
    return a.length === b.length && b.length > 0 && timingSafeEqual(a, b);
  }

  async start() {
    if (this.server) return this.status();
    const address = lanAddress();
    if (!address) throw new Error('No network connection found. Connect this computer to Wi-Fi first.');
    const port = Number(this.settings.get('phone')?.port) || 4323;
    this.token = randomBytes(16).toString('hex');
    this.server = createServer((req, res) => this.handle(req, res).catch((error) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '0.0.0.0', resolve);
    });
    this.url = `http://${address}:${port}/${this.token}`;
    this.qr = await QRCode.toString(this.url, { type: 'svg', margin: 1 });
    this.expires = new Date(Date.now() + DURATION).toISOString();
    this.timer = setTimeout(() => this.stop(), DURATION);
    this.emit('status', this.status());
    return this.status();
  }

  stop() {
    clearTimeout(this.timer);
    this.server?.close();
    this.server = null;
    this.token = null;
    this.url = null;
    this.qr = null;
    this.expires = null;
    this.emit('status', this.status());
  }

  async handle(req, res) {
    const url = new URL(req.url || '/', 'http://phone');
    const [, token, action] = url.pathname.split('/');
    if (!this.check(token)) {
      res.writeHead(404).end('Not found');
      return;
    }
    if (req.method === 'GET' && !action) {
      const albums = this.store.albums().slice(0, 30);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE(albums, this.store.nextAlbum()));
      return;
    }
    if (req.method === 'POST' && action === 'upload') {
      const result = await this.pipeline.importStream(req, { album: url.searchParams.get('album') || this.store.nextAlbum(), name: url.searchParams.get('name') || 'phone.jpg' });
      if (result.status === 'imported') this.uploads += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      this.emit('status', this.status());
      return;
    }
    res.writeHead(404).end('Not found');
  }
}
