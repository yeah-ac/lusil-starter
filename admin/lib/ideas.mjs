import { VOCABULARY, formatTag, learnConvention, matchExisting, normalise, tagIndex } from './vocabulary.mjs';

/**
 * Image-only tag ideas: CLIP scores the photo against the general vocabulary
 * plus the user's own tags (so landmarks and places they use compete too),
 * nothing about other photos or dates is involved. Each idea is then mapped
 * onto the user's existing tag where one means the same thing, or written in
 * their naming style when it's new.
 */
/**
 * A concept is an idea when it scores far above this photo's own average over
 * the whole vocabulary (z ≥ 3), at most 4 per photo. Measured on this library:
 * ~45–55% of ideas that land on an existing tag match what was tagged, and the
 * new-tag ideas read sensibly (cathedral, ruins, beach hut, wildflowers) —
 * good as ideas to pick from, not to bulk-apply.
 */
export const IDEA_PARAMS = { top: 4, minZ: 3 };

/**
 * @param tags   the user's existing tags
 * @param people person tags to leave out (faces handle people)
 * @returns { candidates: [{ prompts, tag, isNew, from }], convention }
 */
export function buildCandidates(tags, people = []) {
  const skip = new Set(people.map(normalise));
  const mine = tags.filter((t) => !skip.has(normalise(t)));
  const convention = learnConvention(mine);
  const index = tagIndex(mine);
  const candidates = [];
  const covered = new Set();
  for (const entry of VOCABULARY) {
    if (skip.has(normalise(entry.name))) continue;
    const hit = matchExisting(entry, index);
    const tag = hit ? hit.tag : formatTag(entry, convention);
    if (hit) covered.add(normalise(hit.tag));
    candidates.push({ prompts: [entry.name, ...entry.synonyms].slice(0, 3), tag, isNew: !hit, from: entry.name, generic: entry.generic });
  }
  // The user's own tags that the vocabulary doesn't cover (places, landmarks, their own words).
  for (const tag of mine) {
    if (covered.has(normalise(tag))) continue;
    candidates.push({ prompts: [tag], tag, isNew: false, from: tag, generic: false });
  }
  return { candidates, convention };
}

export const promptsFor = (candidate) => candidate.prompts.map((p) => `a photo of ${p}`);

/** Gives each candidate one normalised text vector (mean of its prompts). */
export async function embedCandidates(candidates, embedTexts) {
  const texts = [...new Set(candidates.flatMap(promptsFor))];
  const vectors = await embedTexts(texts);
  for (const c of candidates) {
    const vs = promptsFor(c).map((t) => vectors.get(t)).filter(Boolean);
    const sum = new Float32Array(vs[0].length);
    for (const v of vs) for (let i = 0; i < v.length; i++) sum[i] += v[i];
    let n = 0;
    for (const x of sum) n += x * x;
    n = Math.sqrt(n) || 1;
    c.vector = Float32Array.from(sum, (x) => x / n);
  }
  return candidates;
}

/** Top ideas for one image vector: [{ tag, score, isNew, from }] (score = z) */
export function ideasFor(imageVector, candidates, params = IDEA_PARAMS) {
  const scores = candidates.map((c) => {
    let d = 0;
    for (let i = 0; i < imageVector.length; i++) d += imageVector[i] * c.vector[i];
    return d;
  });
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length) || 1;
  const ranked = candidates.map((c, i) => ({ c, z: (scores[i] - mean) / sd })).filter((x) => !x.c.generic).sort((a, b) => b.z - a.z);
  // Several ideas can map onto the same tag (ocean, sea, seaside → "sea"): keep the best.
  const seen = new Set();
  const out = [];
  for (const { c, z } of ranked) {
    if (z < params.minZ || out.length >= params.top) break;
    const key = c.tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tag: c.tag, score: Math.round(z * 10) / 10, isNew: c.isNew, from: normalise(c.from) === normalise(c.tag) ? null : c.from });
  }
  return out;
}
