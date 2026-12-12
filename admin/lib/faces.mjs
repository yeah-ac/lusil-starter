/**
 * Face → person matching. Pure functions so the admin and the evaluation
 * script run exactly the same code.
 *
 * Profiles come from, in order of trust:
 *   1. faces you named in the admin (face-labels.json)
 *   2. photos with exactly one usable face and exactly one person tag
 *   3. photos where the number of usable faces equals the number of person
 *      tags (2–4): faces are assigned to those people using 1 + 2
 * Each face is matched to at most one person, each person at most once per
 * photo, using the mean distance to that person's 3 nearest samples, and only
 * when the best person beats the runner-up by a clear margin.
 *
 * Measured on this library (whole album held out): roughly 80% precision
 * versus 11% for the old auto-tag rule. Faces smaller than 5% of the frame are
 * ignored — they are mostly background strangers.
 */
export const FACE_PARAMS = { minSize: 0.05, kMean: 3, threshold: 0.65, margin: 0.1, high: 0.5 };

export const faceSize = (face) => Math.max(face.box.w, face.box.h);

function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

export function iou(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Attaches stored labels to detected faces by box overlap. */
export function labelFaces(faces, labels = []) {
  return faces.map((face) => {
    let best = null;
    for (const label of labels) {
      const overlap = iou(face.box, label.box);
      if (overlap >= 0.4 && (!best || overlap > best.overlap)) best = { label, overlap };
    }
    return { ...face, label: best?.label || null };
  });
}

/** Mean distance to each person's k nearest samples, best first. */
export function rankPeople(descriptor, profiles, { kMean = FACE_PARAMS.kMean, exclude } = {}) {
  const byPerson = new Map();
  for (const sample of profiles) {
    if (exclude?.has(sample.person)) continue;
    if (!byPerson.has(sample.person)) byPerson.set(sample.person, []);
    byPerson.get(sample.person).push(dist(descriptor, sample.d));
  }
  return [...byPerson.entries()]
    .map(([person, ds]) => {
      ds.sort((a, b) => a - b);
      const k = Math.min(kMean, ds.length);
      let sum = 0;
      for (let i = 0; i < k; i++) sum += ds[i];
      return { person, d: sum / k };
    })
    .sort((a, b) => a.d - b.d);
}

/**
 * One-to-one assignment of faces to people.
 * @param faces    [{ descriptor, not?: Set<person> }]
 * @param taken    people already confirmed in this photo
 * @param restrict only consider these people (used for bootstrapping)
 * @returns Map faceIndex -> { person, d, gap }
 */
export function assignFaces(faces, profiles, { params = FACE_PARAMS, taken = new Set(), restrict, margin = params.margin } = {}) {
  const candidates = [];
  faces.forEach((face, index) => {
    let ranked = rankPeople(face.descriptor, profiles, { kMean: params.kMean, exclude: face.not });
    if (restrict) ranked = ranked.filter((r) => restrict.has(r.person));
    const [best, second] = ranked;
    if (!best || best.d >= params.threshold) return;
    const gap = (second?.d ?? Infinity) - best.d;
    if (gap < margin) return;
    candidates.push({ index, person: best.person, d: best.d, gap });
  });
  candidates.sort((a, b) => a.d - b.d);
  const used = new Set(taken);
  const out = new Map();
  for (const c of candidates) {
    if (used.has(c.person)) continue;
    used.add(c.person);
    out.set(c.index, c);
  }
  return out;
}

/**
 * @param items [{ key, people: string[], faces: [{ box, descriptor, label? }] }]
 *              people are lower-case person tags; faces already passed through labelFaces
 * @param skip  key to leave out (for evaluation)
 */
export function buildProfiles(items, { params = FACE_PARAMS, skip } = {}) {
  const profiles = [];
  const usable = (face) => faceSize(face) >= params.minSize && !face.label;
  for (const item of items) {
    if (item.key === skip) continue;
    for (const face of item.faces) {
      if (face.label?.person) profiles.push({ person: face.label.person, d: face.descriptor, key: item.key });
    }
  }
  for (const item of items) {
    if (item.key === skip) continue;
    const confirmed = new Set(item.faces.filter((f) => f.label?.person).map((f) => f.label.person));
    const open = item.faces.filter(usable);
    const people = item.people.filter((p) => !confirmed.has(p));
    if (open.length === 1 && people.length === 1) profiles.push({ person: people[0], d: open[0].descriptor, key: item.key });
  }
  const base = [...profiles];
  for (const item of items) {
    if (item.key === skip) continue;
    const confirmed = new Set(item.faces.filter((f) => f.label?.person).map((f) => f.label.person));
    const open = item.faces.filter(usable);
    const people = item.people.filter((p) => !confirmed.has(p));
    if (people.length < 2 || open.length !== people.length || open.length > 4) continue;
    const assigned = assignFaces(open, base, { params, restrict: new Set(people), margin: 0 });
    for (const [index, a] of assigned) profiles.push({ person: a.person, d: open[index].descriptor, key: item.key });
  }
  return profiles;
}

/**
 * Faces for one photo with what we think they are.
 * @returns [{ box, size, state: 'named'|'suggested'|'unknown'|'ignored'|'small', person, d, confidence }]
 */
export function describeFaces(item, profiles, params = FACE_PARAMS) {
  const taken = new Set(item.faces.filter((f) => f.label?.person).map((f) => f.label.person));
  const open = [];
  const openIndex = [];
  item.faces.forEach((face, i) => {
    if (!face.label && faceSize(face) >= params.minSize) {
      open.push({ descriptor: face.descriptor });
      openIndex.push(i);
    } else if (face.label?.not && faceSize(face) >= params.minSize) {
      open.push({ descriptor: face.descriptor, not: new Set(face.label.not) });
      openIndex.push(i);
    }
  });
  const assigned = assignFaces(open, profiles, { params, taken });
  const byFace = new Map([...assigned].map(([i, a]) => [openIndex[i], a]));
  return item.faces.map((face, i) => {
    const size = faceSize(face);
    const base = { box: face.box, size: +size.toFixed(3) };
    if (face.label?.person) return { ...base, state: 'named', person: face.label.person };
    if (face.label?.ignore) return { ...base, state: 'ignored' };
    const match = byFace.get(i);
    if (match) {
      return {
        ...base,
        state: 'suggested',
        person: match.person,
        d: +match.d.toFixed(3),
        confidence: match.d < params.high && match.gap >= 0.1 ? 'high' : 'low',
      };
    }
    return { ...base, state: size >= params.minSize ? 'unknown' : 'small' };
  });
}

/**
 * Groups faces nobody has named yet, so a whole group can be named at once.
 * Greedy centroid clustering; faces closer than `threshold` to a group's
 * centre join it.
 * @param faces [{ key, box, descriptor }]
 */
export function clusterFaces(faces, { threshold = 0.5, minSize = 2 } = {}) {
  const clusters = [];
  for (const face of faces) {
    let best = null;
    for (const c of clusters) {
      const d = dist(face.descriptor, c.centre);
      if (d < threshold && (!best || d < best.d)) best = { c, d };
    }
    if (best) {
      const c = best.c;
      c.faces.push(face);
      const n = c.faces.length;
      for (let i = 0; i < c.centre.length; i++) c.centre[i] += (face.descriptor[i] - c.centre[i]) / n;
    } else {
      clusters.push({ centre: [...face.descriptor], faces: [face] });
    }
  }
  return clusters
    .filter((c) => c.faces.length >= minSize)
    .sort((a, b) => b.faces.length - a.faces.length)
    .map((c, i) => ({ id: `group-${i + 1}`, faces: c.faces.map(({ key, box }) => ({ key, box })) }));
}
