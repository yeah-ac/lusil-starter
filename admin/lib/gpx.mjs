/**
 * Geotagging from a GPS track: GPX files from any phone app, watch or GPS
 * logger. Photo times are matched to track times; a camera-clock offset
 * (wrong clock, or a clock left on home time while abroad) can be given or
 * found automatically.
 */

/** Track points [{ t (ms), lat, lng }] sorted by time, from trkpt / rtept / wpt elements. */
export function parseGpx(text) {
  const points = [];
  const re = /<(trkpt|rtept|wpt)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(text))) {
    const lat = /lat\s*=\s*["']([-\d.]+)["']/.exec(m[2]);
    const lon = /lon\s*=\s*["']([-\d.]+)["']/.exec(m[2]);
    const time = /<time>([^<]+)<\/time>/.exec(m[3]);
    if (!lat || !lon || !time) continue;
    const t = Date.parse(time[1].trim());
    if (Number.isFinite(t)) points.push({ t, lat: Number(lat[1]), lng: Number(lon[1]) });
  }
  points.sort((a, b) => a.t - b.t);
  return points;
}

function locate(points, t, maxGapMs) {
  let lo = 0;
  let hi = points.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const after = points[lo];
  const before = lo > 0 ? points[lo - 1] : null;
  if (after && after.t === t) return { lat: after.lat, lng: after.lng, gap: 0 };
  if (before && after && after.t > t && after.t - before.t <= maxGapMs * 2) {
    const f = (t - before.t) / (after.t - before.t);
    return { lat: before.lat + (after.lat - before.lat) * f, lng: before.lng + (after.lng - before.lng) * f, gap: Math.min(t - before.t, after.t - t) };
  }
  const nearest = [before, after].filter(Boolean).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  if (nearest && Math.abs(nearest.t - t) <= maxGapMs) return { lat: nearest.lat, lng: nearest.lng, gap: Math.abs(nearest.t - t) };
  return null;
}

/**
 * @param photos [{ key, createdAt (ISO) }]
 * @returns [{ key, lat, lng, gapSeconds }]
 */
export function matchTrack(photos, points, { offsetMinutes = 0, maxGapMinutes = 10 } = {}) {
  const out = [];
  for (const p of photos) {
    if (!p.createdAt) continue;
    const t = new Date(p.createdAt).getTime() - offsetMinutes * 60000;
    const hit = locate(points, t, maxGapMinutes * 60000);
    if (hit) out.push({ key: p.key, lat: +hit.lat.toFixed(6), lng: +hit.lng.toFixed(6), gapSeconds: Math.round(hit.gap / 1000) });
  }
  return out;
}

/** Tries offsets from −14 h to +14 h in 15 min steps; best offsets first. */
export function guessOffsets(photos, points) {
  const scores = [];
  for (let minutes = -14 * 60; minutes <= 14 * 60; minutes += 15) {
    const hits = matchTrack(photos, points, { offsetMinutes: minutes, maxGapMinutes: 2 }).length;
    if (hits) scores.push({ minutes, hits });
  }
  return scores.sort((a, b) => b.hits - a.hits || Math.abs(a.minutes) - Math.abs(b.minutes)).slice(0, 3);
}
