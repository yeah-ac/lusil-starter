const HEADERS = { 'Content-Type': 'application/json', 'X-Gallery-Admin': '1' };

async function request(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `${response.status} ${response.statusText}`);
  return data;
}

export const api = {
  state: () => request('GET', '/api/state'),
  edit: (keys, op) => request('POST', '/api/photos/edit', { keys, op }),
  dismiss: (keys, tags) => request('POST', '/api/photos/dismiss', { keys, tags }),
  undo: (undo) => request('POST', '/api/undo', { undo }),
  discard: (keys, allowPublished = false) => request('POST', '/api/photos/discard', { keys, allowPublished }),
  process: (payload) => request('POST', '/api/photos/process', payload),
  dismissQueueItem: (rel) => request('POST', '/api/queue/dismiss', { rel }),
  renameTag: (from, to) => request('POST', '/api/tags/rename', { from, to }),
  deleteTag: (tag) => request('POST', '/api/tags/delete', { tag }),
  setPerson: (tag, person) => request('POST', '/api/tags/person', { tag, person }),
  labelFace: (key, box, action, person) => request('POST', '/api/faces/label', { key, box, action, person }),
  suggest: (keys) => request('POST', '/api/ai/suggest', { keys }),
  startAi: () => request('POST', '/api/ai/start', {}),
  runJob: (action) => request('POST', '/api/ai/job', { action }),
  refresh: () => request('POST', '/api/refresh', {}),
  publishPreview: () => request('GET', '/api/publish/preview'),
  storage: () => request('GET', '/api/storage'),
  publish: (payload) => request('POST', '/api/publish', payload),
  push: () => request('POST', '/api/push', {}),
  flag: (keys, flag) => request('POST', '/api/photos/flag', { keys, flag }),
  rating: (keys, rating) => request('POST', '/api/photos/rating', { keys, rating }),
  paste: (keys, payload) => request('POST', '/api/photos/paste', { keys, ...payload }),
  albumInfo: (id, info) => request('POST', '/api/albums/info', { id, ...info }),
  presets: (presets) => request('POST', '/api/presets', { presets }),
  setSiteTheme: (theme) => request('POST', '/api/site/theme', { theme }),
  people: () => request('GET', '/api/people'),
  labelFaces: (faces, action, person) => request('POST', '/api/faces/label-many', { faces, action, person }),
  personCover: (person, face) => request('POST', '/api/people/cover', { person, face }),
  cancelAi: () => request('POST', '/api/ai/cancel', {}),
  cancelClip: () => request('POST', '/api/clip/cancel', {}),
  bursts: () => request('GET', '/api/bursts'),
  gpxMatch: (payload) => request('POST', '/api/gpx/match', payload),
  gpxApply: (matches) => request('POST', '/api/gpx/apply', { matches }),
  saveSettings: (section, value) => request('POST', '/api/settings', { section, value }),
  privacyAudit: () => request('GET', '/api/privacy/audit'),
  privacyApply: (keys) => request('POST', '/api/privacy/apply', { keys }),
  downloadAssets: (ids) => request('POST', '/api/assets/download', { ids }),
  runBackup: () => request('POST', '/api/backup/run', {}),
  writeXmp: (payload) => request('POST', '/api/xmp/write', payload),
  startPhone: () => request('POST', '/api/phone/start', {}),
  stopPhone: () => request('POST', '/api/phone/stop', {}),
  startClip: () => request('POST', '/api/clip/start', {}),
  indexClip: () => request('POST', '/api/clip/index', {}),
  clipSearch: (q) => request('GET', `/api/clip/search?${new URLSearchParams({ q })}`),
};

/** Uploads one file with progress. Resolves with the server's import result. */
export function uploadFile(file, album, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const params = new URLSearchParams({ album, name: file.name });
    xhr.open('POST', `/api/import?${params}`);
    xhr.setRequestHeader('X-Gallery-Admin', '1');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed — is the admin server still running?'));
    xhr.send(file);
  });
}

export function connectEvents(handlers) {
  const source = new EventSource('/api/events');
  for (const [event, handler] of Object.entries(handlers)) {
    source.addEventListener(event, (e) => handler(JSON.parse(e.data)));
  }
  source.onerror = () => handlers.disconnected?.();
  source.onopen = () => handlers.connected?.();
  return source;
}
