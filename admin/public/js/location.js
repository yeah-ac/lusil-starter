import { useEffect, useRef, useState } from 'preact/hooks';
import * as L from 'leaflet';
import { html, Icon, durationLabel, storageGet, storageSet } from './lib.js';

L.Icon.Default.imagePath = '/vendor/images/';

// Tiles and place search come from the project config (lusil.config.mjs).
let mapConfig = {
  map: { tiles: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap', maxZoom: 19 },
  geocoder: { search: 'https://nominatim.openstreetmap.org/search' },
};
export function setMapConfig(config) {
  if (config) mapConfig = { ...mapConfig, ...config };
}

const COORD_PATTERN = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/;

export function rememberLocation(location) {
  storageSet('lastLocation', location);
}

/**
 * Map + place search for one or many photos.
 * `points` are the selected photos' current locations; `nearby` are
 * locations borrowed from photos taken around the same time.
 */
export function LocationEditor({ points, onSet, onClear, nearby = [], mixed = false, focusRef }) {
  const mapEl = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const last = storageGet('lastLocation', null);

  const set = (lat, lng, label) => {
    onSet(lat, lng);
    rememberLocation({ lat, lng, label: label || '' });
  };

  useEffect(() => {
    map.current = L.map(mapEl.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: true });
    L.tileLayer(mapConfig.map.tiles, {
      maxZoom: mapConfig.map.maxZoom || 19,
      attribution: mapConfig.map.attribution,
    }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    map.current.on('click', (e) => set(e.latlng.lat, e.latlng.lng));
    map.current.setView([54, -2], 5);
    const observer = new ResizeObserver(() => map.current?.invalidateSize());
    observer.observe(mapEl.current);
    return () => {
      observer.disconnect();
      map.current.remove();
      map.current = null;
    };
  }, []);

  const pointsKey = JSON.stringify(points);
  useEffect(() => {
    if (!map.current) return;
    layer.current.clearLayers();
    const located = points.filter((p) => p.lat != null);
    for (const p of located) {
      const marker = L.marker([p.lat, p.lng], { draggable: points.length === 1 }).addTo(layer.current);
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng();
        set(lat, lng);
      });
    }
    if (located.length === 1) {
      const zoom = Math.max(map.current.getZoom(), 13);
      map.current.setView([located[0].lat, located[0].lng], zoom, { animate: false });
    } else if (located.length > 1) {
      map.current.fitBounds(L.latLngBounds(located.map((p) => [p.lat, p.lng])), { padding: [24, 24], maxZoom: 14, animate: false });
    } else if (last) {
      map.current.setView([last.lat, last.lng], 11, { animate: false });
    }
  }, [pointsKey]);

  const search = async (event) => {
    event?.preventDefault();
    const q = query.trim();
    if (!q) return;
    const coords = q.match(COORD_PATTERN);
    if (coords) {
      set(Number(coords[1]), Number(coords[2]));
      setQuery('');
      setResults(null);
      return;
    }
    if (!mapConfig.geocoder?.search) {
      setError('Place search is off');
      return;
    }
    setSearching(true);
    setError('');
    try {
      const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', addressdetails: '0' });
      const response = await fetch(`${mapConfig.geocoder.search}?${params}`, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Search failed (${response.status})`);
      setResults(await response.json());
    } catch (e) {
      setError(e.message);
    } finally {
      setSearching(false);
    }
  };

  const located = points.filter((p) => p.lat != null);
  const single = points.length === 1 ? points[0] : null;

  return html`
    <div class="location">
      <form class="location-search" onSubmit=${search}>
        <${Icon} name="search" />
        <input
          ref=${focusRef}
          value=${query}
          onInput=${(e) => setQuery(e.currentTarget.value)}
          onKeyDown=${(e) => { if (e.key === 'Escape') { setResults(null); e.currentTarget.blur(); e.stopPropagation(); } }}
          placeholder="Search places"
          aria-label="Search for a place"
        />
        ${searching ? html`<span class="spinner" />` : null}
      </form>
      ${error && html`<p class="error-text">${error}</p>`}
      ${results && html`
        <ul class="place-results">
          ${results.length === 0 && html`<li class="muted">No places found.</li>`}
          ${results.map((r) => html`
            <li key=${r.place_id}>
              <button type="button" onClick=${() => {
                const label = r.display_name.split(',').slice(0, 2).join(',');
                set(Number(r.lat), Number(r.lon), label);
                map.current?.setView([Number(r.lat), Number(r.lon)], 14);
                setResults(null);
                setQuery('');
              }}>${r.display_name}</button>
            </li>`)}
        </ul>`}
      <div class="map" ref=${mapEl} />
      <div class="location-meta">
        ${single && single.lat != null
          ? html`<span class="mono">${single.lat.toFixed(5)}, ${single.lng.toFixed(5)}</span>`
          : points.length > 1
            ? html`<span>${located.length} of ${points.length} have a location${mixed ? ' (different places)' : ''}</span>`
            : html`<span class="muted">No location</span>`}
        ${located.length > 0 && html`<button type="button" class="link danger" onClick=${onClear}>Clear</button>`}
      </div>
      ${(nearby.length > 0 || last) && html`
        <div class="location-quick">
          ${nearby.map((n) => html`
            <button type="button" class="quick" key=${n.key} onClick=${() => set(n.lat, n.lng, `near ${n.name}`)} title=${n.name}>
              <img src=${n.thumb} alt="" loading="lazy" />
              <span>${durationLabel(n.minutes)} ${n.minutes ? (n.after ? 'later' : 'earlier') : ''}</span>
            </button>`)}
          ${last && html`
            <button type="button" class="quick quick-text" onClick=${() => set(last.lat, last.lng, last.label)} title="${last.lat.toFixed(4)}, ${last.lng.toFixed(4)}">
              <${Icon} name="pin" size=${14} /> ${last.label || 'Last used'}
            </button>`}
        </div>`}
    </div>
  `;
}
